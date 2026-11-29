// F schedule: `next` or `triage` on a timer, as a macOS LaunchAgent that runs `F schedule run <id>`. The schedules live in the
// state dir (schedules.json), written only here. Adding or removing one is persistent config, so only a person does it
// (humanOnly), audited like a rule. The plist holds no secret: absolute node and factory.mjs paths, the state dir, and an
// env of PATH and HOME only. A tick takes its own lock, skips while any run of the project is live or
// another of its schedules is mid-tick, and runs the skill headless with the harness's pinned flags in the project's clone, waiting for it to finish.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { harnesses } from '../../adapters/harnesses/index.ts';
import { childEnv } from '../../adapters/sessions.ts';
import { claimedElsewhere, procStart, takeClaim, withClaim } from './claim.ts';
import { derive } from './derive.ts';
import { io, read, runDir, stateDir } from './log.ts';
import { humanOnly } from './projectset.ts';
import { ttyAsk } from './approve.ts';
import { runGets } from './route.ts';
import { audit, stamp, whoami } from './rules.ts';
import { projects } from './workspace.ts';

export interface Schedule { id: string; repo: string; mode: 'next' | 'triage'; every: string; keepAwake?: boolean; createdAt: string; setBy: string; via?: string }
type Spawn = typeof spawnSync;
export const MODES = ['next', 'triage'];
export const LABEL_PREFIX = 'dev.software-factory.factory.'; // the desktop app's reverse-DNS (dev.software-factory.desktop)
const ID = /^[0-9a-f]{8}$/, KEEP_LOGS = 10, LAUNCHD_LOG_MAX = 256 * 1024;
const FACTORY_MJS = path.join(import.meta.dirname, '..', '..', 'factory', 'factory.mjs');

const file = () => path.join(stateDir(), 'schedules.json');
// Missing is empty; unreadable throws: an empty store would orphan the LaunchAgents it lists.
export function schedules(): Record<string, Schedule> {
  let text: string;
  try { text = fs.readFileSync(file(), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
  try { const all = JSON.parse(text); if (all && typeof all === 'object' && !Array.isArray(all)) return all; } catch { /* below */ }
  throw new Error(`${file()} is unreadable: fix or remove it (F schedule remove <id> still unloads a LaunchAgent by id)`);
}
const save = (all: Record<string, Schedule>) => { // whole or not at all
  fs.mkdirSync(stateDir(), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2)); fs.renameSync(tmp, file());
};
const REPO = /^[\w.-]+\/[\w.-]+$/;
// Only an id the store holds, in F's own shape: it names a folder and a plist that remove deletes, and its mode and repo go
// into a headless prompt, so a hand-edited entry is refused.
function get(id: string) {
  const s = ID.test(id) ? schedules()[id] : undefined;
  if (!s || s.id !== id) throw new Error(`no schedule "${String(id).slice(0, 40)}": F schedule list shows them`);
  if (!MODES.includes(s.mode) || typeof s.repo !== 'string' || !REPO.test(s.repo)) throw new Error(`schedule ${id} is not one F wrote (mode or repo): remove it with F schedule remove ${id} --reason "…"`);
  return s;
}
export const label = (id: string) => LABEL_PREFIX + id;
export const agentsDir = (home = os.homedir()) => path.join(home, 'Library', 'LaunchAgents');
export const plistPath = (id: string, home?: string) => path.join(agentsDir(home), `${label(id)}.plist`);
const dirOf = (id: string) => runDir(`schedule:${id}`); // <state>/schedule-<id>: its lock (claim.json), last.json and tick logs

/** "15m" | "2h" (5 minutes to 24 hours) -> StartInterval seconds; "daily HH:MM" -> StartCalendarInterval. */
export function parseEvery(every: string): { seconds: number } | { hour: number; minute: number } {
  const n = /^(\d{1,4})(m|h)$/.exec(every), d = /^daily (\d{1,2}):(\d{2})$/.exec(every);
  if (n) {
    const seconds = Number(n[1]) * (n[2] === 'h' ? 3600 : 60);
    if (seconds >= 300 && seconds <= 86400) return { seconds };
  }
  if (d && Number(d[1]) < 24 && Number(d[2]) < 60) return { hour: Number(d[1]), minute: Number(d[2]) };
  throw new Error(`--every must be <n>m or <n>h (5m to 24h) or "daily HH:MM", got "${String(every).slice(0, 40)}"`);
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const str = (s: string) => `<string>${xml(s)}</string>`;
/** The LaunchAgent: argv and an env of PATH and HOME only, never a token. */
export function plist(s: Pick<Schedule, 'id' | 'every'>, { node = process.execPath, factory = FACTORY_MJS, dir: d = stateDir(), home = os.homedir(), PATH = process.env.PATH ?? '/usr/bin:/bin' } = {}) {
  const dir = path.resolve(d), when = parseEvery(s.every), log = path.join(dir, `schedule-${s.id}`, 'launchd.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(label(s.id))}
  <key>ProgramArguments</key>
  <array>${[node, factory, 'schedule', 'run', s.id, '--dir', dir].map(str).join('')}</array>
  <key>EnvironmentVariables</key>
  <dict><key>HOME</key>${str(home)}<key>PATH</key>${str(PATH)}</dict>
${'seconds' in when ? `  <key>StartInterval</key><integer>${when.seconds}</integer>` : `  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${when.hour}</integer><key>Minute</key><integer>${when.minute}</integer></dict>`}
  <key>StandardOutPath</key>${str(log)}
  <key>StandardErrorPath</key>${str(log)}
</dict>
</plist>
`;
}

const ELSEWHERE: Record<string, string> = { linux: 'cron (crontab -e) or a systemd timer', win32: 'Task Scheduler (schtasks)' };
// Under FACTORY_TEST a schedule never reaches the real launchd or ~/Library/LaunchAgents (os.userInfo() ignores HOME).
function testGuard(home: string) {
  if (!process.env.FACTORY_TEST) return;
  if (io.launchctl === '/bin/launchctl' || path.resolve(home) === path.resolve(os.userInfo().homedir)) throw new Error('FACTORY_TEST is set: refusing the real launchctl or LaunchAgents; set FACTORY_LAUNCHCTL and HOME to stubs');
}
const launchctl = (args: string[], run: Spawn) => { const r = run(io.launchctl, args, { encoding: 'utf8', timeout: 10_000 }); return { ok: r.status === 0, why: `${r.stderr || ''}${r.stdout || ''}`.trim().slice(0, 300) || String(r.error ?? `exit ${r.status}`) }; };
const domain = () => `gui/${process.getuid!()}`; // darwin only: add refuses elsewhere first

export function addSchedule(repo: string, mode: string, every: string, { keepAwake = false, platform = process.platform, home = os.homedir(), run = spawnSync as Spawn, ask = ttyAsk }: { keepAwake?: boolean; platform?: string; home?: string; run?: Spawn; ask?: (prompt: string) => string } = {}) {
  if (platform !== 'darwin') throw new Error(`F schedule add writes a macOS LaunchAgent, and this is ${platform}. Use ${ELSEWHERE[platform] ?? "the OS's scheduler"} to run, in the clone: claude -p "/software-factory ${MODES.includes(mode) ? mode : 'next'} <owner/repo>" with the flags from F headless-args`);
  humanOnly('adding a schedule');
  if (!REPO.test(repo)) throw new Error('usage: schedule add <owner/repo> next|triage --every <15m|1h|daily HH:MM> [--keep-awake]');
  if (!MODES.includes(mode)) throw new Error(`mode must be ${MODES.join('|')}, got "${String(mode).slice(0, 40)}"`);
  parseEvery(every);
  if (!projects()[repo]?.path) throw new Error(`${repo} is not attached: F sync ${repo} <path> first`);
  testGuard(home);
  const who = whoami('adding a schedule');
  // typed at your terminal, as F automerge on: it installs a job that runs unattended (a speed bump; humanOnly is the refusal)
  if (ask(`${repo}: run /software-factory ${mode} every ${every}${keepAwake ? ', keeping the Mac awake while it runs' : ''}?\n\nA LaunchAgent will start a headless claude in the clone on that timer, with nobody asked, until F schedule remove.\n\nType ${repo} to add it (anything else cancels): `).trim() !== repo)
    throw new Error('no schedule was added: what you typed did not match');
  const s: Schedule = { id: crypto.randomBytes(4).toString('hex'), repo, mode: mode as Schedule['mode'], every, ...(keepAwake && { keepAwake }), createdAt: new Date().toISOString(), ...stamp(who) };
  const p = plistPath(s.id, home);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.mkdirSync(dirOf(s.id), { recursive: true }); // launchd opens its log there
  fs.writeFileSync(p, plist(s, { home }), { mode: 0o644 });
  const b = launchctl(['bootstrap', domain(), p], run);
  if (!b.ok) { fs.rmSync(p, { force: true }); throw new Error(`launchctl bootstrap failed, nothing was added: ${b.why}`); }
  save({ ...schedules(), [s.id]: s });
  audit(repo, 'set', { key: `schedule.${s.id}`, value: shown(s), ...stamp(who) });
  return { ...s, plist: p };
}
const shown = (s: Schedule) => `${s.mode} every ${s.every}${s.keepAwake ? ', keep awake' : ''}`;

export function removeSchedule(id: string, { reason, home = os.homedir(), run = spawnSync as Spawn }: { reason?: string; home?: string; run?: Spawn } = {}) {
  humanOnly('removing a schedule');
  if (!ID.test(id)) throw new Error(`no schedule "${String(id).slice(0, 40)}": F schedule list shows them`);
  let all: Record<string, Schedule> = {}, broken = false;
  try { all = schedules(); } catch { broken = true; } // an unreadable store: still unload its agent by id, and leave the file as it is
  const s = all[id] as Schedule | undefined;
  if (!s && !fs.existsSync(plistPath(id, home))) throw new Error(`no schedule "${id}": F schedule list shows them`);
  if (!reason?.trim()) throw new Error(`removing a schedule needs --reason "…": it is audited like a rule change`);
  testGuard(home);
  const who = whoami('removing a schedule'), target = `${domain()}/${label(id)}`;
  const b = launchctl(['bootout', target], run);
  if (!b.ok && launchctl(['print', target], run).ok) throw new Error(`launchctl bootout failed and ${label(id)} is still loaded: ${b.why}`); // not loaded: nothing to unload
  fs.rmSync(plistPath(id, home), { force: true });
  if (s && !broken) { const { [id]: _gone, ...left } = all; save(left); }
  const repo = s && REPO.test(String(s.repo)) ? s.repo : 'default'; // an agent F has no entry for: audited for all projects
  audit(repo, 'unset', { key: `schedule.${id}`, reason: reason.trim(), ...stamp(who) });
  return { removed: id, repo };
}

const lastOf = (id: string) => { try { return JSON.parse(fs.readFileSync(path.join(dirOf(id), 'last.json'), 'utf8')); } catch { return null; } };
// The node and factory.mjs the plist names: when one is gone (a node or plugin update), launchd can't start a tick at all, so
// no last.json can say so; list does.
function gone(p: string) {
  let text: string; try { text = fs.readFileSync(p, 'utf8'); } catch { return undefined; }
  const argv = [...(/<array>(.*?)<\/array>/s.exec(text)?.[1] ?? '').matchAll(/<string>([^<]*)<\/string>/g)].slice(0, 2).map((m) => m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
  const missing = argv.filter((f) => !fs.existsSync(f));
  return missing.length ? `the agent can't start: ${missing.join(' and ')} no longer exist${missing.length > 1 ? '' : 's'}; remove the schedule and add it again` : undefined;
}
export const listSchedules = (home = os.homedir()) => Object.values(schedules()).filter((s) => ID.test(s.id)).map((s) => { const p = plistPath(s.id, home), broken = gone(p);
  return { ...s, installed: fs.existsSync(p), ...(broken && { broken }), last: lastOf(s.id) }; });

/** What one tick spawns: the harness's command, wrapped in caffeinate -i (no idle sleep) for that tick when asked. */
export const tickCommand = (s: Pick<Schedule, 'keepAwake'>, spec: { cmd: string; args: string[] }): [string, string[]] => s.keepAwake ? ['/usr/bin/caffeinate', ['-i', spec.cmd, ...spec.args]] : [spec.cmd, spec.args];

// Why the project is busy, or null: a live claim on any of its runs; and for next, any run still in progress with no claim
// (a skill run typed in a terminal holds none), as server.ts activeRun reads it. Imported runs are someone else's PRs, and
// needs-info or awaiting-approval wait on a person, so neither blocks. A crashed in-progress run does, until a person looks:
// last.json names it. Triage only takes intake on new items, so only a live claim stops it.
function busy(s: Schedule) {
  const pre = `${s.repo.toLowerCase()}#`, runs = Object.entries(derive(read())).filter(([id]) => id.toLowerCase().startsWith(pre));
  const live = runs.find(([id]) => claimedElsewhere(id, {}) !== undefined)?.[0];
  if (live) return `${live} has a run in progress`;
  const open = s.mode === 'next' ? runs.find(([, r]) => r.outcome === 'in-progress' && !r.imported)?.[0] : undefined;
  return open ? `${open} is still in progress (no launcher holds it: a run in a terminal, or one that stopped; finish or close it)` : null;
}

/** F schedule run <id>: one tick now, which is what launchd runs. Never throws for a skip: it records it and exits 0. */
/** One lock per project: a hash of the repo (case-insensitive, as GitHub is), so a-b/c and a/b-c never share one. */
export const projectLock = (repo: string) => `schedule-project:${crypto.createHash('sha256').update(repo.toLowerCase()).digest('hex').slice(0, 16)}`;
export const TICK_MS = 2 * 3600_000;
export function runSchedule(id: string, { run = spawnSync as Spawn, timeout = TICK_MS } = {}) {
  humanOnly('running a schedule tick'); // launchd's env is PATH and HOME only: an agent session can't start a headless one this way
  const s = get(id), dir = dirOf(id), at = new Date().toISOString();
  fs.mkdirSync(dir, { recursive: true });
  const done = (x: Record<string, unknown>) => { const last = { at, ended: new Date().toISOString(), ...x }; fs.writeFileSync(path.join(dir, 'last.json'), JSON.stringify(last)); return last; };
  bound(dir);
  let cl: ReturnType<typeof takeClaim>;
  try { cl = takeClaim(`schedule:${id}`, 'schedule', { pid: process.pid, since: procStart(process.pid) }); }
  catch (e) { return done({ result: 'skipped', why: `the previous tick is still running (${(e as Error).message.split('. ')[0]})` }); } // the running tick writes its own when it ends
  let pl: ReturnType<typeof takeClaim> | undefined; // one tick per project at a time, whichever schedule fired: exactly one wins
  try {
    try { pl = takeClaim(projectLock(s.repo), 'schedule', { pid: process.pid, since: procStart(process.pid) }); }
    catch { return done({ result: 'skipped', why: `another schedule's tick is running on ${s.repo}` }); }
    const why = busy(s);
    if (why) return done({ result: 'skipped', why });
    const cwd = projects()[s.repo]?.path;
    if (!cwd || !fs.existsSync(cwd)) return done({ result: 'failed', why: `${s.repo} is not attached: F sync ${s.repo} <path>` });
    const h = harnesses.find((x) => x.id === 'claude-code')!; // registered by the adapters index
    const spec = h.launch!({ mode: 'headless', prompt: `/software-factory ${s.mode} ${s.repo}`, budget: runGets(s.repo, null).caps.budgetUsd, write: true }); // triage too: F is a Bash call
    const [cmd, args] = tickCommand(s, spec as { cmd: string; args: string[] }), log = path.join(dir, `tick-${at.replace(/[:.]/g, '-')}.log`), out = fs.openSync(log, 'a');
    let r: ReturnType<Spawn>;
    // the session's own F calls use this state dir. shortcut: a timeout kills the direct child (claude, or caffeinate), not
    // what it started; give the tick its own process group if a killed tick ever leaves a claude behind.
    try { r = run(cmd, args, { cwd, env: { ...withClaim(childEnv(process.env)), FACTORY_DIR: path.resolve(io.dir) }, input: (spec as { stdin?: string }).stdin ?? '', stdio: ['pipe', out, out], timeout, killSignal: 'SIGTERM' }); } finally { fs.closeSync(out); }
    const late = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    return done({ result: r.status === 0 ? 'ok' : 'failed', exit: r.status ?? null, ...(r.error && { why: late ? `stopped after ${Math.round(timeout / 60_000)} minutes` : String((r.error as Error).message).slice(0, 200) }), log });
  } catch (e) { return done({ result: 'failed', why: String((e as Error).message).slice(0, 200) }); } // a broken config: recorded, not lost in launchd.log
  finally { pl?.release(); cl.release(); }
}
// Logs are bounded: the last KEEP_LOGS tick logs, and launchd's own log cut when it grows past LAUNCHD_LOG_MAX.
function bound(dir: string) {
  const ticks = fs.readdirSync(dir).filter((f) => /^tick-.*\.log$/.test(f)).sort();
  for (const f of ticks.slice(0, Math.max(0, ticks.length - KEEP_LOGS + 1))) fs.rmSync(path.join(dir, f), { force: true });
  const l = path.join(dir, 'launchd.log');
  try { if (fs.statSync(l).size > LAUNCHD_LOG_MAX) fs.truncateSync(l, 0); } catch { /* none yet */ }
}
