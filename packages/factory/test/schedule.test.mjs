// @ts-nocheck
// F schedule (core/src/schedule.ts): the LaunchAgent plist, add/remove against a stubbed launchctl, and a tick's lock and skips.
// launchctl, gh and claude are stubs, HOME is a temp folder: no real LaunchAgent is ever written or loaded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { HERE } from '../factory.mjs';
import { io, read, record } from '../../core/src/log.ts';
import { saveProject } from '../../core/src/workspace.ts';
import { procStart, takeClaim } from '../../core/src/claim.ts';
import { addSchedule, listSchedules, parseEvery, plist, plistPath, removeSchedule, runSchedule, schedules, tickCommand } from '../../core/src/schedule.ts';
import { setup } from './setup.mjs';

setup();
io.gh = path.join(HERE, 'test', 'gh-stub.mjs'); // whoami: stub-user, never the real gh
io.launchctl = path.join(HERE, 'test', 'launchctl-stub.mjs');
const LOG = path.join(io.dir, 'launchctl.log'); process.env.STUB_LAUNCHCTL_LOG = LOG;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-home-')), clone = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-clone-'));
saveProject('acme/app', clone);
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const asAgent = (fn) => { process.env.CLAUDECODE = '1'; try { return fn(); } finally { delete process.env.CLAUDECODE; } };
const posix = { skip: process.platform === 'win32' && 'launchd, getuid and the shebang stubs are POSIX only' };
const mine = () => ({ pid: process.pid, since: procStart(process.pid) }); // a live holder: this process

test('the plist: argv to F schedule run, an env of HOME and PATH only, the interval, logs in the state dir', () => {
  const at = { node: '/opt/node/bin/node', factory: '/src/sf/packages/factory/factory.mjs', dir: '/state', home: '/Users/u', PATH: '/opt/node/bin:/usr/bin:/bin' };
  assert.equal(plist({ id: '0a1b2c3d', every: '1h' }, at), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.software-factory.factory.0a1b2c3d</string>
  <key>ProgramArguments</key>
  <array><string>/opt/node/bin/node</string><string>/src/sf/packages/factory/factory.mjs</string><string>schedule</string><string>run</string><string>0a1b2c3d</string><string>--dir</string><string>/state</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>HOME</key><string>/Users/u</string><key>PATH</key><string>/opt/node/bin:/usr/bin:/bin</string></dict>
  <key>StartInterval</key><integer>3600</integer>
  <key>StandardOutPath</key><string>/state/schedule-0a1b2c3d/launchd.log</string>
  <key>StandardErrorPath</key><string>/state/schedule-0a1b2c3d/launchd.log</string>
</dict>
</plist>
`);
  const daily = plist({ id: '0a1b2c3d', every: 'daily 09:05' }, { ...at, dir: '/a&b<c>' });
  assert.match(daily, /<key>StartCalendarInterval<\/key><dict><key>Hour<\/key><integer>9<\/integer><key>Minute<\/key><integer>5<\/integer><\/dict>/);
  assert.match(daily, /<string>\/a&amp;b&lt;c&gt;<\/string><\/array>/); // XML-escaped
  // No secret can reach it: the environment it is built in never does
  process.env.GH_TOKEN = 'ghp_secret'; process.env.ANTHROPIC_API_KEY = 'sk-secret'; process.env.FACTORY_CLAIM = 'tok';
  try { const p = plist({ id: '0a1b2c3d', every: '15m' }); assert.doesNotMatch(p, /ghp_secret|sk-secret|>tok<|GH_TOKEN|ANTHROPIC|FACTORY_CLAIM/); assert.deepEqual([...p.matchAll(/<dict><key>(\w+)<\/key><string>[^<]*<\/string><key>(\w+)<\/key>/g)].map((m) => [m[1], m[2]]), [['HOME', 'PATH']]); }
  finally { delete process.env.GH_TOKEN; delete process.env.ANTHROPIC_API_KEY; delete process.env.FACTORY_CLAIM; }
  if (fs.existsSync('/usr/bin/plutil')) { const f = path.join(io.dir, 'x.plist'); fs.writeFileSync(f, daily); execFileSync('/usr/bin/plutil', ['-lint', f]); } // valid on a Mac
});

test('--every: 5m to 24h, or daily HH:MM', () => {
  assert.deepEqual(parseEvery('15m'), { seconds: 900 });
  assert.deepEqual(parseEvery('24h'), { seconds: 86400 });
  assert.deepEqual(parseEvery('daily 23:59'), { hour: 23, minute: 59 });
  for (const bad of ['1m', '25h', '0h', 'daily 24:00', 'daily 9:5', 'hourly', '', '1h; rm -rf /']) assert.throws(() => parseEvery(bad), /--every must be/, bad);
});

test('add refuses on other OSes and names their scheduler', () => {
  assert.throws(() => addSchedule('acme/app', 'next', '1h', { platform: 'linux', home }), /macOS LaunchAgent, and this is linux\. Use cron \(crontab -e\) or a systemd timer/);
  assert.throws(() => addSchedule('acme/app', 'triage', '1h', { platform: 'win32', home }), /this is win32\. Use Task Scheduler/);
  assert.deepEqual([calls(), schedules()], [[], {}]);
});

test('adding or removing a schedule is refused inside an agent session (humanOnly)', posix, () => {
  assert.throws(() => asAgent(() => addSchedule('acme/app', 'next', '1h', { platform: 'darwin', home })), /adding a schedule must come from you, not from an agent session \(CLAUDECODE is set\)/);
  const s = addSchedule('acme/app', 'next', '1h', { platform: 'darwin', home });
  assert.throws(() => asAgent(() => removeSchedule(s.id, { reason: 'x', home })), /removing a schedule must come from you/);
  removeSchedule(s.id, { reason: 'cleanup', home });
  const cli = spawnSync(process.execPath, [path.join(HERE, 'factory.mjs'), 'schedule', 'add', 'acme/app', 'next', '--every', '1h'], { encoding: 'utf8', env: { ...process.env, FACTORY_DIR: io.dir, HOME: home, FACTORY_LAUNCHCTL: io.launchctl, CLAUDECODE: '1' } });
  assert.equal(cli.status, 1); assert.match(cli.stderr, /adding a schedule must come from you/);
  assert.deepEqual(schedules(), {});
});

test('add: writes and bootstraps the plist, stores it and audits it; a failed bootstrap leaves nothing', posix, () => {
  fs.rmSync(LOG, { force: true });
  assert.throws(() => addSchedule('acme/nope', 'next', '1h', { platform: 'darwin', home }), /acme\/nope is not attached/);
  assert.throws(() => addSchedule('acme/app', 'sweep', '1h', { platform: 'darwin', home }), /mode must be next\|triage/);
  const s = addSchedule('acme/app', 'next', 'daily 09:00', { platform: 'darwin', home, keepAwake: true });
  assert.match(s.id, /^[0-9a-f]{8}$/);
  assert.equal(s.plist, path.join(home, 'Library', 'LaunchAgents', `dev.software-factory.factory.${s.id}.plist`));
  assert.match(fs.readFileSync(s.plist, 'utf8'), new RegExp(`<string>schedule</string><string>run</string><string>${s.id}</string>`));
  assert.deepEqual(calls(), [['bootstrap', `gui/${process.getuid()}`, s.plist]]);
  assert.deepEqual(schedules()[s.id], { id: s.id, repo: 'acme/app', mode: 'next', every: 'daily 09:00', keepAwake: true, createdAt: s.createdAt, setBy: 'stub-user' });
  const ev = read().at(-1);
  assert.deepEqual([ev.run, ev.stage, ev.status, ev.key, ev.value, ev.setBy], ['acme/app', 'rules', 'set', `schedule.${s.id}`, 'next every daily 09:00, keep awake', 'stub-user']);
  assert.deepEqual(listSchedules(home).map((x) => [x.id, x.installed, x.last]), [[s.id, true, null]]);
  process.env.STUB_LAUNCHCTL_FAIL = 'bootstrap';
  try { assert.throws(() => addSchedule('acme/app', 'triage', '1h', { platform: 'darwin', home }), /launchctl bootstrap failed, nothing was added: bootstrap: Input\/output error/); }
  finally { delete process.env.STUB_LAUNCHCTL_FAIL; }
  assert.deepEqual(Object.keys(schedules()), [s.id]);
  assert.deepEqual(fs.readdirSync(path.join(home, 'Library', 'LaunchAgents')), [path.basename(s.plist)]);
  removeSchedule(s.id, { reason: 'next test', home });
});

test('under FACTORY_TEST, add and remove refuse the real launchctl and the real LaunchAgents', () => {
  assert.throws(() => addSchedule('acme/app', 'next', '1h', { platform: 'darwin', home: os.userInfo().homedir }), /refusing the real launchctl or LaunchAgents/);
  const was = io.launchctl; io.launchctl = '/bin/launchctl';
  try { assert.throws(() => addSchedule('acme/app', 'next', '1h', { platform: 'darwin', home }), /refusing the real launchctl/); } finally { io.launchctl = was; }
});

test('a tick: skipped while its last tick holds the lock, or while the project has a live run or another schedule mid-tick', posix, () => {
  const s = addSchedule('acme/app', 'next', '1h', { platform: 'darwin', home }), t = addSchedule('acme/app', 'triage', 'daily 08:00', { platform: 'darwin', home });
  const never = () => { throw new Error('nothing may be spawned on a skip'); };
  let held = takeClaim(`schedule:${s.id}`, 'schedule', mine());
  assert.deepEqual([runSchedule(s.id, { run: never }).result, runSchedule(s.id, { run: never }).why.split(' (')[0]], ['skipped', 'the previous tick is still running']);
  held.release();
  held = takeClaim(`schedule:${t.id}`, 'schedule', mine()); // another schedule's own lock alone: no deadlock when both fire at once
  assert.equal(runSchedule(s.id, { run: () => ({ status: 0 }) }).result, 'ok');
  held.release();
  held = takeClaim('schedule-project:acme/app', 'schedule', mine()); // what that schedule's tick holds while it runs: one per project
  assert.equal(runSchedule(s.id, { run: never }).why, "another schedule's tick is running on acme/app");
  held.release();
  record('acme/app#3', 'intake', 'started');
  held = takeClaim('acme/app#3', 'start', mine());
  const skip = runSchedule(s.id, { run: never });
  assert.deepEqual([skip.result, skip.why], ['skipped', 'acme/app#3 has a run in progress']);
  assert.deepEqual(listSchedules(home).find((x) => x.id === s.id).last.why, 'acme/app#3 has a run in progress'); // the last tick, for F schedule list
  held.release();
  // a claim whose process is gone no longer blocks: taken over as stale
  takeClaim(`schedule:${s.id}`, 'schedule', { pid: 999999, since: 'gone' });
  assert.equal(runSchedule(s.id, { run: () => ({ status: 1 }) }).result, 'failed'); // ran: a non-zero exit is a failed tick
  assert.deepEqual(runSchedule(s.id, { run: () => { throw new Error('boom'); } }), { ...JSON.parse(fs.readFileSync(path.join(io.dir, `schedule-${s.id}`, 'last.json'), 'utf8')), result: 'failed', why: 'boom' }); // an error is recorded too
  assert.throws(() => runSchedule('../../etc'), /no schedule/);
  for (const x of [s, t]) removeSchedule(x.id, { reason: 'next test', home });
});

test('a tick runs the skill headless in the clone with the pinned flags and the run budget, logging to the state dir; logs are bounded', posix, () => {
  const s = addSchedule('acme/app', 'triage', '30m', { platform: 'darwin', home });
  const dir = path.join(io.dir, `schedule-${s.id}`);
  for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(dir, `tick-2026-01-${String(i + 1).padStart(2, '0')}.log`), 'old');
  const PATH = process.env.PATH; process.env.PATH = `${path.join(HERE, 'test', 'bin')}${path.delimiter}${PATH}`; // the stub claude
  let last; try { last = runSchedule(s.id); } finally { process.env.PATH = PATH; }
  assert.equal(last.result, 'ok', JSON.stringify(last)); assert.equal(last.exit, 0);
  const log = fs.readFileSync(last.log, 'utf8'), init = JSON.parse(log.split('\n')[0]);
  assert.match(log, /prompt: \/software-factory triage acme\/app/);
  assert.equal(fs.realpathSync(init.cwd), fs.realpathSync(clone));
  assert.deepEqual(init.argv.slice(0, 13), ['-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'user', '--strict-mcp-config', '--permission-mode', 'auto', '--permission-prompts', 'none', '--max-budget-usd', '5']);
  assert.equal(path.dirname(last.log), dir);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('tick-')).length, 10);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'last.json'), 'utf8')).result, 'ok');
  assert.ok(!fs.existsSync(path.join(dir, 'claim.json'))); // the lock is released
  removeSchedule(s.id, { reason: 'next test', home });
});

test('--keep-awake wraps only the tick in caffeinate -i', () => {
  const spec = { cmd: 'claude', args: ['-p', '--x'] };
  assert.deepEqual(tickCommand({ keepAwake: true }, spec), ['/usr/bin/caffeinate', ['-i', 'claude', '-p', '--x']]);
  assert.deepEqual(tickCommand({}, spec), ['claude', ['-p', '--x']]);
});

test('remove: needs a reason, unloads, deletes and audits; refuses while launchd still has it loaded', posix, () => {
  const s = addSchedule('acme/app', 'next', '2h', { platform: 'darwin', home });
  assert.throws(() => removeSchedule(s.id, { home }), /needs --reason/);
  assert.throws(() => removeSchedule(s.id, { reason: '  ', home }), /needs --reason/);
  process.env.STUB_LAUNCHCTL_FAIL = 'bootout'; process.env.STUB_LAUNCHCTL_LOADED = '1';
  try { assert.throws(() => removeSchedule(s.id, { reason: 'x', home }), /bootout failed and dev\.software-factory\.factory\.[0-9a-f]{8} is still loaded/); }
  finally { delete process.env.STUB_LAUNCHCTL_LOADED; }
  assert.ok(fs.existsSync(s.plist) && schedules()[s.id]);
  fs.rmSync(LOG, { force: true });
  try { assert.deepEqual(removeSchedule(s.id, { reason: 'too noisy', home }), { removed: s.id, repo: 'acme/app' }); } // not loaded (e.g. after a reboot): removed all the same
  finally { delete process.env.STUB_LAUNCHCTL_FAIL; }
  assert.deepEqual(calls().map((c) => c.slice(0, 2)), [['bootout', `gui/${process.getuid()}/dev.software-factory.factory.${s.id}`], ['print', `gui/${process.getuid()}/dev.software-factory.factory.${s.id}`]]);
  assert.ok(!fs.existsSync(s.plist)); assert.equal(schedules()[s.id], undefined);
  const ev = read().at(-1);
  assert.deepEqual([ev.run, ev.stage, ev.status, ev.key, ev.reason, ev.setBy], ['acme/app', 'rules', 'unset', `schedule.${s.id}`, 'too noisy', 'stub-user']);
  assert.throws(() => removeSchedule(s.id, { reason: 'x', home }), /no schedule/);
});

test('the CLI: add, list, run (as launchd runs it) and remove, through the stubs', { skip: process.platform !== 'darwin' && 'add is macOS only (refusal tested above)' }, () => {
  const env = { ...process.env, FACTORY_DIR: io.dir, HOME: home, FACTORY_LAUNCHCTL: io.launchctl, FACTORY_GH: io.gh };
  const F = (...a) => JSON.parse(execFileSync(process.execPath, [path.join(HERE, 'factory.mjs'), 'schedule', ...a], { encoding: 'utf8', env }));
  const s = F('add', 'acme/app', 'next', '--every', 'daily', '07:30', '--keep-awake');
  assert.deepEqual([s.every, s.keepAwake], ['daily 07:30', true]);
  assert.deepEqual(F('list').map((x) => x.id), [s.id]);
  // the plist's own argv and env: PATH and HOME only, no FACTORY_DIR or FACTORY_TEST, the state dir from --dir
  const xml = fs.readFileSync(s.plist, 'utf8'), argv = [...xml.match(/<array>(.*)<\/array>/)[1].matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
  assert.deepEqual(argv.slice(2), ['schedule', 'run', s.id, '--dir', io.dir]);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-home-'));
  const tick = JSON.parse(execFileSync(argv[0], argv.slice(1), { encoding: 'utf8', env: { HOME: bare, PATH: [path.join(HERE, 'test', 'bin'), path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter) } }));
  assert.equal(tick.result, 'ok', JSON.stringify(tick)); // under caffeinate -i (--keep-awake)
  assert.match(fs.readFileSync(tick.log, 'utf8'), /prompt: \/software-factory next acme\/app/);
  assert.ok(!fs.existsSync(path.join(bare, '.claude')));
  assert.equal(F('list')[0].last.result, 'ok');
  const r = spawnSync(process.execPath, [path.join(HERE, 'factory.mjs'), 'schedule', 'remove', s.id], { encoding: 'utf8', env });
  assert.match(r.stderr, /needs --reason/);
  assert.equal(F('remove', s.id, '--reason', 'done').removed, s.id);
  assert.deepEqual(F('list'), []);
});
