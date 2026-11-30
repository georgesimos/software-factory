// H1: the harness launch contract, the session runner and /api/sessions, against test/bin's claude stub only.
// test/bin goes first on PATH and nothing else that could hold a real `claude`: a real one would start a paid run.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from './setup.mjs';
import { COST_CAP, TOKEN_CAP } from '../../core/src/constants.ts';
import { HERE } from '../factory.mjs';
import { archive, io, read, record, runDir } from '../../core/src/log.ts';
import { derive } from '../../core/src/derive.ts';
import { projects, saveProject, wtFile } from '../../core/src/workspace.ts';
import { command, opener } from '../../core/src/platform.ts';
import { harnesses } from '../../adapters/harnesses/index.ts';
import { MAX_BYTES, codexBinary, killTree, listSessions, resolveSpec, startSession, subscribe, getSession } from '../../adapters/sessions.ts';
import { artifact, budgetLeft, harnessReady, launchSession, openSession, page, resumable, resumeFor, serve, startRun, terminalSession, uiHandle } from '../../server/src/server.ts';
import { procStart, readClaim, statTicks, takeClaim, unclaim } from '../../core/src/claim.ts';

setup();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-shome-'));
// Windows spells it Path outside Git Bash; a second, upper-case key would leave the real one first for a case-blind lookup
const noPath = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
const stubEnv = { ...noPath, PATH: [path.join(HERE, 'test', 'bin'), path.dirname(process.execPath)].join(path.delimiter), HOME: home, USERPROFILE: home };
Object.assign(process.env, { PATH: stubEnv.PATH, HOME: home, USERPROFILE: home }); // detect() and login() spawn from this process's PATH
const claude = harnesses.find((h) => h.id === 'claude-code');
const HEADLESS_WIN = process.platform === 'win32' && 'headless claude refuses a .cmd shim on Windows (it needs a native claude.exe), and the stub is a node script';
const codex = harnesses.find((h) => h.id === 'codex');
const finished = (s) => new Promise((resolve) => { const ev = []; subscribe(s, (e) => { ev.push(e); if (e.type === 'exit') resolve(ev); }); });
const LOCAL = 'local_0123abcd-0123-4567-89ab-0123456789ab';

test('claude-code launch(): headless pins stream-json --verbose with the prompt on stdin; terminal is plain claude; sdk gets the same policy as options', () => {
  const h = claude.launch({ mode: 'headless', prompt: '/software-factory acme/app#3', budget: 4.5, write: true });
  assert.equal(h.cmd, 'claude');
  assert.equal(h.args[0], '-p');
  assert.equal(h.stdin, '/software-factory acme/app#3');
  assert.ok(!h.args.includes(h.stdin), 'the prompt is not an argument');
  assert.ok(h.args.join(' ').includes('--output-format stream-json --verbose'));
  assert.deepEqual([h.args[h.args.indexOf('--permission-mode') + 1], h.args[h.args.indexOf('--max-budget-usd') + 1]], ['auto', '4.5']);
  assert.deepEqual(claude.launch({ mode: 'headless', prompt: 'x', resume: 'abc' }).args.slice(0, 2), ['--resume', 'abc']);
  assert.deepEqual(claude.launch({ mode: 'terminal', resume: 'abc' }), { cmd: 'claude', args: ['--resume', 'abc'] });
  assert.throws(() => claude.launch({ mode: 'terminal', prompt: 'fix #3' }), /takes no prompt/, 'never a prompt in argv: a .cmd shim could not pass it');
  assert.throws(() => claude.launch({ mode: 'headless' }), /needs a prompt/);
  const sd = claude.launch({ mode: 'sdk', prompt: 'x', budget: 2 });
  assert.deepEqual([sd.module, sd.prompt, sd.options.permissionMode, sd.options.maxBudgetUsd, sd.options.strictMcpConfig], ['@anthropic-ai/claude-agent-sdk', 'x', 'default', 2, true], 'read-only: the CLI\'s manual mode');
  assert.deepEqual([claude.launch({ mode: 'sdk', prompt: 'x', write: true }).options.permissionMode, claude.launch({ mode: 'sdk', prompt: 'x', write: true }).options.allowedTools], ['auto', undefined]);
  assert.equal(sd.options.permissionPrompts, 'none', 'no prompt can stall an sdk run');
  assert.throws(() => claude.launch({ mode: 'sdk' }), /needs a prompt/);
  assert.throws(() => startSession(claude, { mode: 'terminal', budget: 3 }, { cwd: home }), /no budget cap/);
  assert.throws(() => claude.launch({ mode: 'nope', prompt: 'x' }), /no nope mode/);
  assert.ok(claude.headlessArgs().includes('json') && !claude.headlessArgs().includes('stream-json'), 'F headless-args is unchanged');
});

// The sdk options are checked against the installed SDK's types: an option it doesn't declare would be dropped silently.
test('the sdk launch options are ones the installed Agent SDK declares', (t) => {
  const root = path.join(HERE, '..', '..', 'node_modules', '.pnpm');
  const dir = fs.existsSync(root) && fs.readdirSync(root).find((d) => d.startsWith('@anthropic-ai+claude-agent-sdk@'));
  if (!dir) return t.skip('the Agent SDK is not installed here');
  const dts = fs.readFileSync(path.join(root, dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.d.ts'), 'utf8');
  const modes = /export declare type PermissionMode = ([^;]+);/.exec(dts)[1];
  for (const write of [false, true]) {
    const { options } = claude.launch({ mode: 'sdk', prompt: 'x', budget: 2, resume: 'abc', write });
    for (const k of Object.keys(options)) assert.match(dts, new RegExp(`\\n\\s+${k}\\?:`), `Options.${k}`);
    assert.ok(modes.includes(`'${options.permissionMode}'`), options.permissionMode);
  }
  assert.match(dts, /permissionPrompts\?: 'host' \| 'none';/);
});

test('Windows: a headless launch runs through npm\'s claude.cmd, because the prompt (space, #) goes on stdin', () => {
  const win = { platform: 'win32', env: { PATH: 'C:\\npm', PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, isFile: (p) => p.toLowerCase() === 'c:\\npm\\claude.cmd' };
  const h = claude.launch({ mode: 'headless', prompt: '/software-factory acme/app#3', budget: 4.5, write: true, resume: '0123abcd-0123-4567-89ab-0123456789ab' });
  const c = command(h.cmd, h.args, win);
  assert.equal(c.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.match(c.args[3], /^""C:\\npm\\claude\.cmd" --resume 0123abcd-\S+ -p --output-format stream-json --verbose /);
  assert.throws(() => command(h.cmd, ['-p', h.stdin, ...h.args.slice(1)], win), /cmd\.exe quoting/, 'as an argument it would be refused');
});

test('record() stamps the desktop session id from CLAUDE_CODE_HOST_SESSION_ID only, valid ones only; derive keeps it on the session', () => {
  const env = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  const forged = { hostSessionId: 'local_ffffffff-ffff-4fff-8fff-ffffffffffff' };
  try {
    env('CLAUDE_CODE_SESSION_ID', 'cli-1'); env('CLAUDE_CODE_HOST_SESSION_ID', LOCAL);
    assert.equal(record('acme/host#1', 'intake', 'started', forged).hostSessionId, LOCAL, 'the env wins; the payload\'s is dropped');
    env('CLAUDE_CODE_HOST_SESSION_ID', `${LOCAL}; open -a Calculator`);
    assert.equal(record('acme/host#2', 'intake', 'started').hostSessionId, undefined, 'not a local_<uuid>: not recorded');
    env('CLAUDE_CODE_HOST_SESSION_ID', undefined);
    assert.equal(record('acme/host#3', 'intake', 'started', forged).hostSessionId, undefined, 'a payload alone never sets it');
    env('CLAUDE_CODE_SESSION_ID', undefined); env('CLAUDE_CODE_HOST_SESSION_ID', LOCAL);
    assert.equal(record('acme/host#4', 'intake', 'started', forged).hostSessionId, undefined, 'not inside claude-code: an inherited id isn\'t this run\'s');
  } finally { env('CLAUDE_CODE_SESSION_ID', undefined); env('CLAUDE_CODE_HOST_SESSION_ID', undefined); }
  assert.deepEqual(derive(read())['acme/host#1'].sessions.map((x) => [x.id, x.hostId]), [['cli-1', LOCAL]]);
  assert.deepEqual(derive(read())['acme/host#2'].sessions.map((x) => [x.id, x.hostId]), [['cli-1', undefined]]);
});

test('openSession() (F open <id>, POST /api/sessions/open): the desktop app when there is a desktop id, else how to resume it where it ran', () => {
  const opened = [], launch = (url) => { opened.push(url); return url; }; // the OS opener, stubbed
  for (const bad of [undefined, 7, '--resume', 'a b', '../x', 'x'.repeat(101)]) assert.throws(() => openSession({ id: bad }, launch), /id must be a session id/, String(bad));
  assert.throws(() => openSession({ harness: 'nope', id: 'cli-1' }, launch), /no harness/);
  assert.deepEqual(openSession({ id: LOCAL }, launch), { opened: `claude://claude.ai/epitaxy/${LOCAL}` }, 'its own desktop id');
  const later = LOCAL.replace('0123abcd', 'fedcba98'), at = (id, host, run) => { process.env.CLAUDE_CODE_SESSION_ID = id; process.env.CLAUDE_CODE_HOST_SESSION_ID = host; try { record(run, 'intake', 'started'); } finally { delete process.env.CLAUDE_CODE_SESSION_ID; delete process.env.CLAUDE_CODE_HOST_SESSION_ID; } };
  at('cli-7', later, 'acme/open#2'); at('cli-7', LOCAL, 'acme/open#1'); // one CLI session, two runs: the newer write is #1's
  assert.deepEqual(openSession({ id: 'cli-7' }, launch), { opened: `claude://claude.ai/epitaxy/${LOCAL}` }, 'the desktop id last recorded with the CLI session\'s events');
  record('acme/host#5', 'intake', 'started', { harness: 'claude-code', sessionId: 'term-9', cwd: '/work/acme' }); // a plain terminal: no desktop id
  assert.deepEqual(openSession({ id: 'term-9' }, launch), { resume: { command: 'claude --resume term-9', cwd: '/work/acme' } });
  assert.deepEqual(openSession({ id: 'never-seen' }, launch), { resume: { command: 'claude --resume never-seen' } });
  assert.deepEqual(opened, [`claude://claude.ai/epitaxy/${LOCAL}`, `claude://claude.ai/epitaxy/${LOCAL}`], 'the opener only ever gets the claude:// link');
  const cl = takeClaim('acme/host#5', 'start'); // F start on that run: a resume would put a second harness on it
  assert.throws(() => openSession({ id: 'term-9' }, launch), /acme\/host#5 already has a running session \(start, not started yet\)/);
  cl.release();
  fs.writeFileSync(path.join(runDir('acme/host#5'), 'claim.json'), '{'); // unreadable: live, as takeClaim treats it
  assert.throws(() => openSession({ id: 'term-9' }, launch), /\(unreadable claim\)\. If nothing is starting it.*F unclaim acme\/host#5 --force/);
  fs.rmSync(path.join(runDir('acme/host#5'), 'claim.json'));
  const c7 = takeClaim('acme/open#1', 'session'); // opening the desktop chat that drove it adds no harness
  assert.deepEqual([openSession({ id: LOCAL }, launch), openSession({ id: 'cli-7' }, launch)], [{ opened: `claude://claude.ai/epitaxy/${LOCAL}` }, { opened: `claude://claude.ai/epitaxy/${LOCAL}` }]);
  c7.release();
  assert.equal(opened.length, 4, 'opened only the desktop links, never while a resume was refused');
});

test('a spawned harness never inherits the ids of the session F runs in: headless, terminal and sdk', { skip: HEADLESS_WIN }, async () => {
  const env = { ...stubEnv, CLAUDE_CODE_SESSION_ID: 'outer-1', CLAUDE_CODE_HOST_SESSION_ID: LOCAL };
  const ev = await finished(startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env }));
  assert.deepEqual(ev.find((e) => e.data?.subtype === 'init').data.parentIds, []);
  const pty = fakePty(), sdk = fakeSdk();
  const t = startSession(claude, { mode: 'terminal' }, { cwd: home, env, modules: { [PTY]: pty } });
  await new Promise((r) => setTimeout(r, 20)); const end = finished(t); t.stop(); await end;
  await finished(startSession(claude, { mode: 'sdk', prompt: 'x' }, { cwd: home, env, modules: { [SDK]: sdk } }));
  for (const e of [pty.rec.env, sdk.rec.q.options.env]) assert.deepEqual([e.CLAUDE_CODE_SESSION_ID, e.CLAUDE_CODE_HOST_SESSION_ID, e.PATH], [undefined, undefined, stubEnv.PATH]);
});

test('openDesktop(): only a desktop session id gets the link, and opener() takes that one claude: URL only', () => {
  assert.equal(claude.openDesktop(LOCAL), `claude://claude.ai/epitaxy/${LOCAL}`);
  for (const bad of ['local_x', '0123abcd-0123-4567-89ab-0123456789ab', `${LOCAL}/../x`, `${LOCAL}?q=1`, undefined]) assert.equal(claude.openDesktop(bad), null, String(bad));
  assert.deepEqual(opener(`claude://claude.ai/epitaxy/${LOCAL}`, 'darwin').args, [`claude://claude.ai/epitaxy/${LOCAL}`]);
  for (const bad of ['claude://claude.ai/settings', `claude://claude.ai/epitaxy/${LOCAL}x`, `claude://evil.test/epitaxy/${LOCAL}`]) assert.throws(() => opener(bad, 'darwin'), /refusing/, bad);
});

test('startSession() runs a headless launch and streams NDJSON events, text, stderr and the exit', { skip: HEADLESS_WIN }, async () => {
  const s = startSession(claude, { mode: 'headless', prompt: 'hello there' }, { cwd: home, env: stubEnv, label: 't' });
  const ev = await finished(s);
  assert.equal(ev.find((e) => e.data?.subtype === 'init').data.session_id, 'stub-session');
  assert.equal(ev.find((e) => e.data?.type === 'assistant').data.message.content[0].text, 'prompt: hello there');
  assert.ok(ev.some((e) => e.type === 'text' && e.data === 'not json'));
  assert.ok(ev.some((e) => e.type === 'stderr' && e.data === 'a warning'));
  assert.deepEqual(ev.at(-1), { ...ev.at(-1), type: 'exit', code: 0 });
  assert.deepEqual(ev.map((e) => e.n), ev.map((_, i) => i), 'events are numbered in order');
  const late = []; subscribe(s, (e) => late.push(e), 3); // a reconnect replays from Last-Event-ID + 1
  assert.deepEqual(late.map((e) => e.n), ev.slice(3).map((e) => e.n));
  const sub = []; subscribe({ events: [{ n: 7 }, { n: 8 }], state: 'exited', listeners: new Set() }, (e) => sub.push(e), 2);
  assert.deepEqual(sub, [{ type: 'dropped', from: 2, first: 7 }, { n: 7 }, { n: 8 }], 'a replay past the buffer says what was lost');
  const none = startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env: { ...stubEnv, PATH: fs.mkdtempSync(path.join(os.tmpdir(), 'factory-nobin-')) } });
  assert.match((await finished(none)).find((e) => e.type === 'error').message, /claude is not installed/);
});

test('a session killed by a signal ends: exit carries the signal, and stop() is safe before, during and after', { skip: HEADLESS_WIN }, async () => {
  const s = startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env: { ...stubEnv, STUB_HANG: '1' }, label: 'hang' });
  await new Promise((r) => { const off = subscribe(s, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  const end = finished(s);
  s.stop();
  const ev = await end;
  assert.deepEqual([ev.at(-1).type, ev.at(-1).code, s.state, s.exit], ['exit', 'SIGTERM', 'exited', 'SIGTERM']);
  s.stop(); // already exited: a no-op
  const refused = startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env: { ...stubEnv, PATH: '' } });
  refused.stop(); // before its ENOENT lands: without the pid guard this signals the test runner's own process group
  assert.match((await finished(refused)).find((e) => e.type === 'error').message, /not installed/);
});

test('Windows: stop() ends the whole tree with taskkill, since kill() would end only cmd.exe; never pid 0', () => {
  const root = process.env.SystemRoot; // pinned: real Windows has its own (often C:\\WINDOWS)
  const pin = (v) => { if (v === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = v; };
  try {
    pin('C:\\Windows');
    const calls = [], run = (...a) => { calls.push(a.slice(0, 2)); return { on: () => {} }; }, groups = [], kill = (pid, sig) => { groups.push([pid, sig]); };
    let killed = 0; const child = { pid: 4242, kill: () => { killed++; } };
    killTree(child, 'win32', run, kill);
    const TK = 'C:\\Windows\\System32\\taskkill.exe'; // by full path, never a taskkill.exe in the worktree (#97)
    assert.deepEqual([calls, killed], [[[TK, ['/pid', '4242', '/T', '/F']]], 0]);
    killTree(child, 'darwin', run, kill);
    assert.deepEqual(groups, [[-4242, 'SIGTERM']], 'POSIX: the whole process group');
    killTree(child, 'linux', run, () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
    killTree({ pid: 0, kill: () => { killed += 10; } }, 'darwin', run, kill); killTree({ pid: 0 }, 'win32', run, kill);
    assert.deepEqual([calls.length, groups.length, killed], [1, 1, 1], 'never pid 0; the child alone when its group is gone');
    const waited = []; // quit: spawnSync's shape (no .on), bounded so quit can't hang
    killTree(child, 'win32', (...a) => { waited.push(a); return { status: 0 }; }, kill, true);
    assert.deepEqual(waited, [[TK, ['/pid', '4242', '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }]]);
    pin('D:\\WINNT');
    killTree(child, 'win32', run, kill);
    assert.equal(calls.at(-1)[0], 'D:\\WINNT\\System32\\taskkill.exe', 'under %SystemRoot%');
  } finally { pin(root); }
});

test('the command is found on the PATH and PATHEXT the session gets, not this process\'s', () => {
  const env = { PATH: 'D:\\tools', PATHEXT: '.EXE' }, resolve = { platform: 'win32', isFile: (p) => p.toLowerCase() === 'd:\\tools\\claude.exe' };
  assert.equal(resolveSpec({ cmd: 'claude', args: ['-p'] }, env, resolve).file, 'D:\\tools\\claude.exe');
  assert.throws(() => resolveSpec({ cmd: 'claude', args: ['-p'] }, { PATH: 'C:\\other' }, resolve), { code: 'ENOENT', message: 'claude is not installed' }); // never the bare name, which Windows looks up in the current folder first
});

test('a session keeps at most MAX_BYTES of events and says what it dropped', { skip: HEADLESS_WIN }, async () => {
  const s = startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env: { ...stubEnv, STUB_BIG: '80' }, label: 'big' }); // ~5 MB
  await finished(s);
  assert.ok(s.events.reduce((n, e) => n + JSON.stringify(e).length, 0) <= MAX_BYTES);
  assert.ok(s.events[0].n > 0 && s.events.at(-1).type === 'exit');
  const sub = []; subscribe(s, (e) => sub.push(e), 0);
  assert.deepEqual(sub[0], { type: 'dropped', from: 0, first: s.events[0].n });
  assert.equal(s.harnessSession, 'stub-session', 'the harness session id outlives its dropped init event');
});

test('launchSession(): an attached repo and an issue number only; #25\'s refusals', async () => {
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-sclone-'));
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 3 }), /not attached/);
  saveProject('acme/app', clone);
  for (const [x, re] of [[{ repo: 'acme/app', issue: '3' }, /positive issue number/], [{ repo: 'acme/app', issue: 0 }, /positive issue number/], [{ repo: '../x', issue: 3 }, /owner\/repo/],
    [{ repo: 'acme/app', issue: 3, mode: 'nope' }, /modes are headless, terminal, sdk/], [{ repo: 'acme/app', issue: 3, harness: 'codex' }, /Codex can't drive a factory run/], [{ repo: 'acme/app', issue: 3, harness: 'nope' }, /cannot launch/]]) {
    assert.throws(() => launchSession(x), re, JSON.stringify(x));
  }
  record('acme/app#4', 'intake', 'started', {});
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 4 }), /already has an active run/);
  for (const [n, o] of [[80, 'escalated'], [81, 'rejected']]) {
    record(`acme/app#${n}`, 'approve', o, {});
    assert.throws(() => launchSession({ repo: 'acme/app', issue: n }), new RegExp(`is ${o}: it needs a human`));
  }
  assert.ok(archive(-1).archived >= 2, 'F archive moves the finished runs out of the log');
  for (const [n, o] of [[80, 'escalated'], [81, 'rejected']])
    assert.throws(() => launchSession({ repo: 'acme/app', issue: n }), new RegExp(`is ${o} \\(archived\\): it needs a human`), 'an archived run is still a human\'s call');
  record('acme/app#80', 'spec', 'started', {}); // a stray event after the archive: a live run again, with no outcome of its own
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 80 }), /is escalated \(archived\)/, 'a later event doesn\'t reopen it');
  record('acme/app#80', 'intake', 'started', {}); // a person ran /software-factory on it again
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 80 }), /already has an active run/, 'reopened: the ordinary rules apply');
  record('acme/app#5', 'intake', 'started', { imported: true });
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 5 }), /imported/);
  process.env.STUB_LOGGED_OUT = '1'; harnessReady.clear();
  try { assert.throws(() => launchSession({ repo: 'acme/app', issue: 3 }), /not signed in: claude auth login/); } finally { delete process.env.STUB_LOGGED_OUT; }
  const s = launchSession({ repo: 'acme/app', issue: 3 }, stubEnv);
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 3 }, stubEnv), /already has a running session/, 'a second POST before the run records anything');
  const ev = await finished(s);
  assert.equal(ev.find((e) => e.data?.type === 'assistant').data.message.content[0].text, 'prompt: /software-factory acme/app#3', 'the prompt is built by the server');
  assert.equal(fs.realpathSync(ev.find((e) => e.data?.subtype === 'init').data.cwd), fs.realpathSync(clone), 'runs in the attached clone');
});

test('POSIX: stop() ends claude\'s own children too (a dev server a Bash tool started)', { skip: process.platform === 'win32' }, async () => {
  const s = startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env: { ...stubEnv, STUB_CHILD: '1' }, label: 'tree' });
  const pid = await new Promise((r) => { const off = subscribe(s, (e) => { if (e.data?.type === 'grandchild') { off(); r(e.data.pid); } }); });
  const end = finished(s); s.stop(); await end;
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(alive(), false, `grandchild ${pid} survived`);
});

test('a missing folder is named, not reported as "claude is not installed"', async () => {
  const ev = await finished(startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: path.join(home, 'gone'), env: stubEnv }));
  assert.match(ev.find((e) => e.type === 'error').message, /the folder .*gone does not exist/);
});

test('resumeFor(): only a still-active run whose last event the stopped session wrote; budgetLeft() counts token headroom', () => {
  const last = { state: 'exited', exit: 'SIGTERM', harnessSession: 'abc-1', started: '2026-11-23T10:00:00.000Z', ended: '2026-11-23T10:05:00.000Z' };
  const run = (ts, outcome) => ({ outcome, events: [{ ts }] });
  assert.equal(resumeFor(run('2026-11-23T10:04:00.000Z'), last), 'abc-1');
  assert.equal(resumeFor(run('2026-11-23T10:05:03.000Z'), last), 'abc-1', 'its last lines land just after it ends');
  for (const [r, l, why] of [[run('2026-11-23T10:30:00.000Z'), last, 'someone else wrote it since (a terminal run)'], [run('2026-11-23T09:00:00.000Z'), last, 'it never wrote this run'],
    [run('2026-11-23T10:04:00.000Z', 'merged'), last, 'a finished run starts fresh'], [undefined, last, 'no run: start fresh'], [run('2026-11-23T10:04:00.000Z'), { ...last, exit: 0 }, 'it exited cleanly'],
    [run('2026-11-23T10:04:00.000Z'), { ...last, harnessSession: 'a b' }, 'not a plain id'], [run('2026-11-23T10:04:00.000Z'), { ...last, state: 'running' }, 'still running']]) assert.equal(resumeFor(r, l), undefined, why);
  assert.equal(budgetLeft(null), COST_CAP);
  assert.equal(budgetLeft({ usd: 0, tokens: 0 }), COST_CAP);
  assert.equal(budgetLeft({ usd: 0, tokens: TOKEN_CAP / 2 }), COST_CAP / 2, 'unpriced usage still spends the cap');
  assert.equal(budgetLeft({ usd: COST_CAP * 0.9, tokens: TOKEN_CAP / 2 }), COST_CAP - COST_CAP * 0.9);
});

test('the newest session of a run it may resume is kept (emptied) when finished sessions are pruned', { skip: HEADLESS_WIN }, async () => {
  const keep = startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env: { ...stubEnv, STUB_HANG: '1' }, label: 'acme/app#77' });
  await new Promise((r) => { const off = subscribe(keep, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  const end = finished(keep); keep.stop(); await end;
  for (let i = 0; i < 25; i++) await finished(startSession(claude, { mode: 'headless', prompt: 'x' }, { cwd: home, env: stubEnv, label: `filler-${i}` }));
  assert.ok(listSessions().filter((x) => x.label.startsWith('filler-')).length <= 20, 'the rest are pruned');
  assert.deepEqual([getSession(keep.id)?.harnessSession, getSession(keep.id)?.events.length], ['stub-session', 0]);
});

test('launchSession(): a run left active by a stopped session resumes that harness session; a running one is still refused', async () => {
  const s = launchSession({ repo: 'acme/app', issue: 10 }, { ...stubEnv, STUB_HANG: '1' });
  await new Promise((r) => { const off = subscribe(s, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  record('acme/app#10', 'intake', 'started', {}); // what the session writes as it works
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 10 }, stubEnv), /already has a running session/);
  const end = finished(s); s.stop(); await end;
  const state = () => JSON.parse(uiHandle({ method: 'GET', url: '/api/state', headers: { host: '127.0.0.1:1', 'x-factory-token': 't'.repeat(32) } }, { token: 't'.repeat(32), port: 1 }).body);
  assert.deepEqual(state().resumable, ['acme/app#10'], 'GET /api/state names the runs a start would resume');
  const again = await finished(launchSession({ repo: 'acme/app', issue: 10 }, stubEnv));
  assert.deepEqual(again.find((e) => e.data?.subtype === 'init').data.argv.slice(0, 2), ['--resume', 'stub-session']);
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 10 }, stubEnv), /active run/, 'it exited 0: the run is active for its own reasons');
});

test('startRun() (F start, POST /api/runs): launchSession\'s checks, then a detached headless run that logs to the run\'s folder', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, async () => {
  for (const [x, re] of [[undefined, /owner\/repo#N/], ['acme/app 7', /owner\/repo#N/], ['acme/app#7; rm -rf ~', /owner\/repo#N/], ['acme/nope#7', /not attached/], ['acme/app#0', /positive issue number/]])
    assert.throws(() => startRun(x, stubEnv, () => assert.fail('no spawn')), re, String(x));
  record('acme/app#40', 'approve', 'escalated', {});
  assert.throws(() => startRun('acme/app#40', stubEnv, () => assert.fail('no spawn')), /escalated: it needs a human/);
  const calls = [], fake = (file, args, opts) => { calls.push({ file, args, opts }); return { pid: process.pid, on() { return this; }, unref() {} }; }; // a live pid
  const r = startRun('acme/app#41', { ...stubEnv, CLAUDE_CODE_SESSION_ID: 'outer-1', CLAUDE_CODE_HOST_SESSION_ID: LOCAL }, fake);
  const [{ file, args, opts }] = calls;
  assert.equal(path.basename(file), 'claude');
  assert.deepEqual([args[0], args.includes('stream-json'), opts.detached, opts.windowsHide, fs.realpathSync(opts.cwd)], ['-p', true, true, true, fs.realpathSync(projects()['acme/app'].path)]);
  assert.ok(opts.stdio.every((fd) => typeof fd === 'number'), 'files, not pipes: nothing waits on F');
  assert.deepEqual([opts.env.CLAUDE_CODE_SESSION_ID, opts.env.CLAUDE_CODE_HOST_SESSION_ID], [undefined, undefined], 'childEnv: never the ids of the session F runs in');
  assert.deepEqual([opts.env.FACTORY_CLAIM, args.some((a) => a.includes(opts.env.FACTORY_CLAIM))], [readClaim('acme/app#41').token, false], 'its harness holds the claim: the token in env, never argv');
  assert.deepEqual([r.pid, path.dirname(r.log), fs.readFileSync(r.log.replace(/\.log$/, '.prompt'), 'utf8')], [process.pid, runDir('acme/app#41'), '/software-factory acme/app#41']);
  assert.throws(() => startRun('acme/app#41', stubEnv, fake), /already has a running session \(start, pid \d+\)/, 'not twice before its first event');
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 41 }, stubEnv), /already has a running session/);
  const tok = 't'.repeat(32), H = { host: '127.0.0.1:4646', origin: 'http://127.0.0.1:4646', 'content-type': 'application/json', 'x-factory-token': tok };
  const post = (body, h = H) => uiHandle({ method: 'POST', url: '/api/runs', headers: h, body: JSON.stringify(body) }, { token: tok, port: 4646 });
  assert.equal(post({ issue: 'acme/app#41' }, { ...H, 'x-factory-token': 'x'.repeat(32) }).status, 403);
  assert.equal(post({ issue: 'acme/app#41' }, { ...H, origin: 'http://evil.example' }).status, 403);
  assert.match(JSON.parse(post({ issue: 'acme/app#41' }).body).error, /already has a running session/);

  // For real: F start returns, and the detached stub claude it left behind reads its prompt and writes the log.
  const f = spawnSync(process.execPath, [path.join(HERE, 'factory.mjs'), 'start', 'acme/app#42'], { env: { ...stubEnv, FACTORY_DIR: io.dir }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(f.status, 0, f.stderr);
  const { pid, log } = JSON.parse(f.stdout);
  assert.ok(pid > 0);
  for (let i = 0; i < 100 && !/prompt: \/software-factory acme\/app#42/.test(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''); i++) await new Promise((res) => setTimeout(res, 100));
  assert.match(fs.readFileSync(log, 'utf8'), /prompt: \/software-factory acme\/app#42/);
});

test('#105: every F command that changes a run refuses one another live launcher holds; its own harness passes; the token stays out of the log and the page', () => {
  const id = 'eval/golden#4';
  const f = (args, extra = {}) => spawnSync(process.execPath, [path.join(HERE, 'factory.mjs'), ...args], { env: { ...stubEnv, FACTORY_DIR: io.dir, FACTORY_FIXTURES: path.join(HERE, 'evals', 'golden'), ...extra }, encoding: 'utf8' });
  const cl = takeClaim(id, 'start'); // an F start between its claim and its harness's first event
  for (const [args, tok] of [[['intake', id]], [['approval', id]], [['worktree', id]], [['merge', id]], [['pr', id]], [['ci', id]], [['escalate', id]], [['label', id, 'add', 'factory:in-progress']], [['comment', id]], [['split', id, '{}']], [['event', id, 'spec', 'passed', '{}']], [['intake', id], 'another-token'], [['intake', 'Eval/Golden#4']]]) {
    const r = f(args, tok ? { FACTORY_CLAIM: tok } : {});
    assert.match(r.stderr, /olden#4 already has a running session \(start, not started yet\)\. If nothing is starting it .*F unclaim .*olden#4 --force/, `${args.join(' ')} ${tok ?? ''}`);
    assert.notEqual(r.status, 0);
  }
  assert.match(f(['worktree']).stderr, /^factory: run must look like owner\/repo#N/, 'no run: the command\'s own usage error');
  const ok = f(['intake', id], { FACTORY_CLAIM: cl.claim.token });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).association, 'NONE', 'the holder\'s own harness');
  const events = fs.readFileSync(path.join(io.dir, 'events.jsonl'), 'utf8');
  assert.ok(events.includes(`"run":"${id}"`) && !events.includes(cl.claim.token), 'the token never reaches the log');
  assert.ok(!artifact(page()).includes(cl.claim.token), 'nor the published page');
  cl.release();
  claimAt(id, { pid: 999_999_9, launcher: 'start', token: 'gone' });
  assert.equal(f(['intake', id]).status, 0, 'a dead launcher\'s claim blocks nothing');
  fs.rmSync(path.join(runDir(id), 'claim.json'));
});

test('#109: a mixed-case run id, a #102 claim at its old path, and a terminal on a run a skill session is working', () => {
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-mclone-'));
  saveProject('Acme/Mixed', clone);
  const calls = [], r = startRun('Acme/Mixed#1', stubEnv, (file, args, opts) => { calls.push(opts); return { pid: process.pid, on() { return this; }, unref() {} }; });
  assert.equal(path.dirname(r.log), runDir('Acme/Mixed#1'));
  assert.ok(fs.statSync(runDir('Acme/Mixed#1')).isDirectory() && fs.existsSync(r.log), 'startRun makes its own folder: the claim\'s is the id lowercased');
  assert.deepEqual([readClaim('acme/mixed#1')?.token, readClaim('Acme/Mixed#1')?.token], [calls[0].env.FACTORY_CLAIM, calls[0].env.FACTORY_CLAIM], 'one claim, either spelling');
  unclaim('acme/mixed#1', true);
  const id = 'Acme/Legacy#1', old = path.join(runDir(id), 'claim.json'); // where #102 wrote it
  claimAt(id, { pid: process.pid, since: procStart(process.pid), launcher: 'start', token: 'old' });
  assert.throws(() => takeClaim(id, 'session'), /already has a running session \(start, pid \d+\)/, 'a live #102 claim still holds the run');
  // a case-sensitive file system (Linux) finds a #102 claim only under the spelling that wrote it
  if (fs.existsSync(path.join(runDir('acme/legacy#1'), 'claim.json'))) assert.throws(() => takeClaim('acme/legacy#1', 'session'), /already has a running session/);
  assert.equal(readClaim(id).token, 'old');
  assert.deepEqual(unclaim(id, true), { unclaimed: true, pid: process.pid, launcher: 'start' });
  assert.equal(fs.existsSync(old), false);
  claimAt(id, { pid: 999_999_9, launcher: 'start', token: 'dead' });
  const t = takeClaim(id, 'session'); // a dead one is taken over, as any stale claim
  assert.equal(fs.existsSync(old) && readClaim(id).token !== t.claim.token, false);
  t.release();
  record('Acme/Mixed#2', 'intake', 'started', {}); // a skill run typed in another claude: in the log, no claim
  assert.throws(() => terminalSession({ repo: 'Acme/Mixed', issue: 2 }, stubEnv, { [PTY]: fakePty() }), /Acme\/Mixed#2 already has an active run \(in-progress\): .*open the terminal on Acme\/Mixed instead/);
  assert.equal(readClaim('Acme/Mixed#2'), undefined, 'refused before taking the claim');
});

// An lstart string ms later than another, as ps prints it (UTC).
const lstartPlus = (x, ms) => { const d = new Date(Date.parse(x.replace(/^\w{3} +(\w{3}) +(\d+) (\S+) (\d{4})$/, '$2 $1 $4 $3 UTC')) + ms);
  return `${'SunMonTueWedThuFriSat'.slice(d.getUTCDay() * 3, d.getUTCDay() * 3 + 3)} ${d.toUTCString().slice(8, 11)} ${String(d.getUTCDate()).padStart(2)} ${d.toISOString().slice(11, 19)} ${d.getUTCFullYear()}`; };
test('statTicks(): the start time from /proc/<pid>/stat, past a command name with spaces and parentheses', () => {
  const rest = Array.from({ length: 18 }, (_, i) => String(i + 1)).join(' ');
  assert.equal(statTicks(`42 (a) b) c) S ${rest} 777 99 1`), 'ticks:777');
  assert.equal(statTicks('42 (x)'), undefined);
  if (process.platform === 'linux') assert.match(procStart(process.pid), /^ticks:\d+$/);
});
// A start time this process never had, in the kind this OS records (a claim mixing kinds is unsure, so live).
const REUSED = procStart(process.pid)?.startsWith('ticks:') ? 'ticks:1' : 'Mon Jan  1 00:00:00 2001';
const claimAt = (id, c) => { fs.mkdirSync(runDir(id), { recursive: true }); fs.writeFileSync(path.join(runDir(id), 'claim.json'), JSON.stringify({ at: new Date().toISOString(), ...c })); };
test('takeClaim(): one launcher per run across processes; a dead, reused or foreign pid doesn\'t hold it', { skip: process.platform === 'win32' && 'start times are POSIX (ps)' }, () => {
  const id = 'acme/claims#1', file = path.join(runDir(id), 'claim.json');
  const a = takeClaim(id, 'start');
  assert.throws(() => takeClaim(id, 'session'), /acme\/claims#1 already has a running session \(start, not started yet\)\. If nothing is starting it \(check for a running claude on acme\/claims#1 first\): F unclaim acme\/claims#1 --force/, 'pid 0: between its claim and its spawn');
  a.update({ pid: process.pid, since: procStart(process.pid) });
  assert.throws(() => takeClaim(id, 'session'), /\(start, pid \d+\)/);
  a.release();
  assert.equal(fs.existsSync(file), false);
  for (const [c, why] of [[{ pid: process.pid, since: REUSED, launcher: 'start' }, 'a reused pid: its start time differs'],
    [{ pid: process.pid, since: procStart(process.pid)?.startsWith('ticks:') ? 'ticks:1' : lstartPlus(procStart(process.pid), 60_000), launcher: 'start' }, 'another start time'],
    [{ pid: 999_999_9, since: 'x', launcher: 'start' }, 'no such pid']]) {
    claimAt(id, c);
    const b = takeClaim(id, 'session', { pid: process.pid });
    assert.equal(readClaim(id).token, b.claim.token, why);
    b.release();
  }
  const me = procStart(process.pid);
  const linux = me?.startsWith('ticks:'); // Linux: start ticks, compared exactly; elsewhere lstart, within 5 s
  for (const [c, why] of [...(linux ? [] : [[{ pid: process.pid, since: lstartPlus(me, 1_000), launcher: 'start' }, 'a second off: lstart drifts after an NTP step']]),
    [{ pid: process.pid, launcher: 'start' }, 'no start time: unsure means live'], [{ pid: process.pid, since: 'garbled', launcher: 'start' }, 'an unreadable start time'],
    ...(process.getuid?.() === 0 ? [] : [[{ pid: 1, since: 'garbled', launcher: 'start' }, 'EPERM: the pid exists']])]) {
    claimAt(id, c);
    assert.throws(() => takeClaim(id, 'session'), /already has a running session \(start, pid \d+\)\. If that process is gone: F unclaim acme\/claims#1 \(it deletes .*claim\.json\)/, why);
  }
  assert.throws(() => unclaim(id), /claim is live \(pid \d+\): stop that process first, or \(check for a running claude on acme\/claims#1 first\) F unclaim acme\/claims#1 --force/);
  const held = readClaim(id);
  assert.deepEqual(unclaim(id, true), { unclaimed: true, pid: held.pid, launcher: 'start' }, '--force: the user knows it is gone');
  assert.equal(readClaim(id), undefined);
  assert.deepEqual(unclaim(id), { unclaimed: false, why: 'no claim' });
  claimAt(id, { pid: 999_999_9, launcher: 'start' });
  assert.deepEqual(unclaim(id), { unclaimed: true, pid: 999_999_9, launcher: 'start' }, 'its pid is gone: no --force needed');
  const f = (...a) => spawnSync(process.execPath, [path.join(HERE, 'factory.mjs'), 'unclaim', ...a], { env: { ...stubEnv, FACTORY_DIR: io.dir }, encoding: 'utf8' });
  claimAt(id, { pid: process.pid, since: me, launcher: 'session' });
  assert.match(f(id).stderr, /claim is live/);
  assert.equal(JSON.parse(f(id, '--force').stdout).unclaimed, true);
  for (const [bad, re] of [[[], /usage: unclaim/], [[id, '--yes'], /usage: unclaim/], [['acme/claims'], /owner\/repo#N/], [['../x#1'], /owner\/repo/]]) assert.match(f(...bad).stderr, re, bad.join(' '));
  const dot = 'o/.github#3'; // any run id F start takes: the same parser
  claimAt(dot, { pid: 999_999_9, launcher: 'start' });
  assert.equal(JSON.parse(f(dot).stdout).unclaimed, true);
  claimAt(dot, { pid: 0, launcher: 'start' });
  assert.match(f(dot).stderr, /not started yet.*F unclaim o\/\.github#3 --force/);
  assert.equal(JSON.parse(f(dot, '--force').stdout).unclaimed, true);
  // Never stale by age: an hour-old claim with no pid yet, an unreadable one and an empty one hold until F unclaim --force.
  for (const [body, re] of [[JSON.stringify({ pid: 0, launcher: 'start', at: new Date(Date.now() - 3_600_000).toISOString() }), /not started yet\)\. If nothing is starting it \(check for a running claude on acme\/claims#1 first\): F unclaim acme\/claims#1 --force/],
    ['{', /\(unreadable claim\)\. If nothing is starting it \(check for a running claude on acme\/claims#1 first\): F unclaim acme\/claims#1 --force/], ['', /unreadable claim/]]) {
    fs.writeFileSync(file, body);
    fs.utimesSync(file, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    assert.throws(() => takeClaim(id, 'session'), re, JSON.stringify(body));
    assert.throws(() => unclaim(id), /F unclaim acme\/claims#1 --force/);
    assert.equal(unclaim(id, true).unclaimed, true);
  }
  const w = takeClaim(id, 'start'); w.update({ log: 'x' });
  assert.deepEqual([readClaim(id).log, fs.readdirSync(runDir(id)).filter((x) => x.endsWith('.tmp'))], ['x', []], 'written aside and renamed in: never half a file');
  w.release();
  const c = takeClaim(id, 'start'); claimAt(id, { pid: 0, launcher: 'other', token: 'x' });
  c.release();
  assert.equal(readClaim(id).launcher, 'other', 'release() never drops a claim another launcher took over');
  unclaim(id, true);
  // A, not started yet, is cleared with --force; B takes the run and starts. A's late update() must not overwrite B's claim.
  const A = takeClaim(id, 'start');
  unclaim(id, true);
  const B = takeClaim(id, 'session');
  B.update({ pid: process.pid, since: me });
  assert.throws(() => A.update({ pid: 999_999_9, since: 'x' }), /claim was cleared and taken by session \(F unclaim\) before this harness started/);
  A.release();
  assert.deepEqual([readClaim(id).token, readClaim(id).pid], [B.claim.token, process.pid], "B's claim is intact");
  B.release();
  assert.equal(readClaim(id), undefined);
  assert.throws(() => A.update({ pid: 1 }), /claim was cleared \(F unclaim\)/, 'cleared and not retaken: still not ours');
  assert.equal(fs.existsSync(file), false);
  fs.symlinkSync(path.join(runDir(id), 'gone'), file); // a dangling link: takeClaim refuses and names --force, which clears it
  assert.throws(() => takeClaim(id, 'session'), /unreadable claim.*--force/);
  assert.throws(() => unclaim(id), /unreadable/);
  assert.equal(unclaim(id, true).unclaimed, true);
  assert.throws(() => fs.lstatSync(file), /ENOENT/);
});

test('a claim held in another process refuses launchSession(), startRun() and a terminal, finished run or not; a stale one is dropped; a failed spawn leaves nothing', () => {
  const id = 'acme/app#61', other = { pid: process.pid, since: procStart(process.pid), launcher: 'start' }; // live, and not a session here
  claimAt(id, other);
  const modules = { [PTY]: fakePty() };
  for (const go of [() => launchSession({ repo: 'acme/app', issue: 61 }, stubEnv), () => startRun(id, stubEnv, () => assert.fail('no spawn')), () => terminalSession({ repo: 'acme/app', issue: 61 }, stubEnv, modules)])
    assert.throws(go, /acme\/app#61 already has a running session \(start/);
  assert.equal(listSessions().some((x) => x.label === id), false);
  record(id, 'approve', 'closed', {});
  assert.throws(() => startRun(id, stubEnv, () => assert.fail('no spawn')), /\(start, pid/, 'closed, but its process is still finishing');
  claimAt(id, { pid: process.pid, launcher: 'start' });
  assert.throws(() => startRun(id, stubEnv, () => assert.fail('no spawn')), /\(start, pid/, 'no start time (Windows): live while the pid is, finished run or not');
  if (process.platform === 'win32') return; // start times are POSIX (ps): Windows checks a claim by pid alone, so a reused one still holds
  claimAt(id, { ...other, since: REUSED }); // that pid, reused since: stale
  const killed = [], ghost = () => ({ pid: 999_999_9, on() { return this; }, unref() {}, kill() { killed.push(this.pid); } }); // no start time to read
  assert.throws(() => startRun(id, stubEnv, ghost), process.platform === 'win32' ? /x^/ : /could not read the start time of pid 9999999/);
  if (process.platform !== 'win32') assert.deepEqual([killed, readClaim(id)], [[999_999_9], undefined], 'killed, and the claim let go');
  claimAt(id, { ...other, since: REUSED }); // that pid, reused since
  const dead = (file, args, opts) => { opts.stdio.forEach((fd) => assert.equal(typeof fd, 'number')); return { pid: undefined, on() { return this; }, unref() {} }; };
  assert.throws(() => startRun(id, stubEnv, dead), /claude did not start/, 'past the claim: the closed run\'s claim was dropped');
  assert.equal(readClaim(id), undefined, 'no claim left behind');
  assert.deepEqual(fs.readdirSync(runDir(id)).filter((f) => f.startsWith('headless-')), [], 'no empty log or prompt');
  assert.throws(() => startRun(id, stubEnv, () => { throw new Error('EAGAIN'); }), /EAGAIN/);
  assert.equal(readClaim(id), undefined);
});

test('a session started here claims under its harness\'s pid, so a harness the app leaves behind still holds the run', { skip: process.platform === 'win32' && 'start times are POSIX (ps)' }, async () => {
  const s = launchSession({ repo: 'acme/app', issue: 64 }, { ...stubEnv, STUB_HANG: '1' });
  await new Promise((r) => { const off = subscribe(s, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  const c = readClaim('acme/app#64');
  assert.ok(c.pid > 0 && c.pid !== process.pid && c.since === procStart(c.pid), JSON.stringify(c));
  let end = finished(s); s.stop(); await end;
  assert.equal(readClaim('acme/app#64'), undefined, 'let go when it exits');
  const t = terminalSession({ repo: 'acme/app', issue: 65 }, stubEnv, { [PTY]: fakePty(undefined, process.ppid) });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([readClaim('acme/app#65').launcher, readClaim('acme/app#65').pid], ['terminal', process.ppid], 'the pty\'s pid');
  end = finished(t); t.stop(); await end;
});

test('a start resumes from the newest F start log that wrote the run\'s last event, not just the newest log', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, () => {
  const id = 'acme/app#66', dir = runDir(id), now = Date.now(), stamp = (t) => new Date(t).toISOString().replace(/[:.]/g, '-');
  fs.mkdirSync(dir, { recursive: true });
  const log = (t0, t1, sid) => { const f = path.join(dir, `headless-${stamp(t0)}.log`); fs.writeFileSync(f, sid ? JSON.stringify({ type: 'system', subtype: 'init', session_id: sid }) + '\n' : 'no init\n'); fs.utimesSync(f, new Date(t1), new Date(t1)); };
  log(now - 600_000, now + 1_000, 'old-sess'); // ran when the run's last event was written
  log(now + 60_000, now + 120_000, 'new-sess'); // a later resume that died before writing anything
  log(now + 200_000, now + 300_000); // no session id at all
  record(id, 'intake', 'started', {});
  const calls = [];
  startRun(id, stubEnv, (file, args) => { calls.push(args); return { pid: process.pid, on() { return this; }, unref() {} }; });
  assert.deepEqual(calls[0].slice(0, 2), ['--resume', 'old-sess']);
});

test('#105: an F start\'s clean exit is its log\'s last JSON line, past stderr and a long result; a killed one is resumable()', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, () => {
  const now = Date.now(), stamp = (t) => new Date(t).toISOString().replace(/[:.]/g, '-');
  const log = (id, lines, payload = {}) => {
    fs.mkdirSync(runDir(id), { recursive: true });
    const f = path.join(runDir(id), `headless-${stamp(now - 600_000)}.log`);
    fs.writeFileSync(f, [JSON.stringify({ type: 'system', subtype: 'init', session_id: `s-${id.slice(-2)}` }), ...lines].join('\n') + '\n');
    fs.utimesSync(f, new Date(now + 1_000), new Date(now + 1_000));
    record(id, 'intake', 'started', payload);
  };
  const go = (id) => { const calls = []; startRun(id, stubEnv, (file, args) => { calls.push(args); return { pid: process.pid, on() { return this; }, unref() {} }; }); return calls[0]; };
  log('acme/app#67', [JSON.stringify({ type: 'result', subtype: 'success', result: 'x'.repeat(200_000) }), 'warn: stderr after the result', '0', 'null', '{"level":"warn"}']);
  log('acme/app#68', [JSON.stringify({ type: 'assistant' }), 'Killed: 9']);
  log('acme/app#70', [JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true })], { costUsd: COST_CAP + 1 }); // stopped at its cap
  log('acme/app#71', ['y'.repeat(1_100_000)]); // no event in the tail: unsure
  assert.deepEqual(['acme/app#70', 'acme/app#71'].map((id) => resumable().includes(id)), [false, false], 'never offered: over budget; unknown exit');
  assert.throws(() => go('acme/app#70'), /run budget exceeded/);
  assert.throws(() => go('acme/app#71'), /already has an active run/, 'unsure means no auto-resume');
  assert.deepEqual([resumable().includes('acme/app#67'), resumable().includes('acme/app#68')], [false, true], 'the dashboard offers the killed F start');
  assert.throws(() => go('acme/app#67'), /already has an active run/, 'a clean finish: a 200 KB result, then stderr, 0, null and a JSON log line: not resumed');
  assert.deepEqual(go('acme/app#68').slice(0, 2), ['--resume', 's-68']);
  assert.equal(resumable().includes('acme/app#68'), false, 'held by the new start\'s live claim');
});

test('#113: a clean exit after the session that wrote the run still refuses, past a later one that died before its first event', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, async () => {
  const id = 'acme/app#72', run = (env) => startSession(claude, { mode: 'headless', prompt: '/software-factory acme/app#72' }, { cwd: home, env, label: id });
  const a = run({ ...stubEnv, STUB_HANG: '1' }); // A: writes the run's last event, then is killed
  await new Promise((r) => { const off = subscribe(a, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  record(id, 'intake', 'started', {});
  let end = finished(a); a.stop(); await end;
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((await finished(run(stubEnv))).at(-1).code, 0, 'B: finishes cleanly, writing nothing');
  const c = run({ ...stubEnv, STUB_HANG: '1' }); // C: dies before its first event
  end = finished(c); c.stop(); await end;
  assert.equal(resumable().includes(id), false);
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 72 }, stubEnv), /already has an active run/, 'B finished after A: not A again');
});

test('#105: an in-app resume that died before its first event doesn\'t hide the session that wrote it', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, async () => {
  const id = 'acme/app#69', first = launchSession({ repo: 'acme/app', issue: 69 }, { ...stubEnv, STUB_HANG: '1' });
  await new Promise((r) => { const off = subscribe(first, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  record(id, 'intake', 'started', {});
  let end = finished(first); first.stop(); await end;
  await new Promise((r) => setTimeout(r, 10));
  const second = launchSession({ repo: 'acme/app', issue: 69 }, { ...stubEnv, STUB_HANG: '1' }); // a resume, stopped before it writes anything
  end = finished(second); second.stop(); await end;
  assert.ok(resumable().includes(id));
  const third = await finished(launchSession({ repo: 'acme/app', issue: 69 }, stubEnv));
  assert.deepEqual(third.find((e) => e.data?.subtype === 'init').data.argv.slice(0, 2), ['--resume', 'stub-session']);
});

const logged = async (log, re) => { for (let i = 0; i < 100 && !re.test(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''); i++) await new Promise((res) => setTimeout(res, 100)); };
test('F start, killed: the next start resumes its harness session from its log, after a terminal or a failed start too; a clean exit is not resumed', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, async () => {
  const id = 'acme/app#62', r = startRun(id, { ...stubEnv, STUB_HANG: '1' });
  const alive = (pid = r.pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    await logged(r.log, /"session_id":"stub-session"/);
    assert.equal(readClaim(id).pid, r.pid);
    record(id, 'intake', 'started', {}); // what the run writes as it works
    assert.throws(() => startRun(id, stubEnv, () => assert.fail('no spawn')), /\(start, pid \d+\)/, 'still running');
  } finally { process.kill(-r.pid, 'SIGKILL'); }
  for (let i = 0; i < 100 && alive(); i++) await new Promise((res) => setTimeout(res, 20));
  const t = terminalSession({ repo: 'acme/app', issue: 62 }, stubEnv, { [PTY]: fakePty() }); // a look after the crash takes the claim over
  const end = finished(t); t.stop(); await end;
  assert.throws(() => startRun(id, stubEnv, () => { throw new Error('EAGAIN'); }), /EAGAIN/);
  const calls = [];
  startRun(id, stubEnv, (file, args) => { calls.push(args); return { pid: process.pid, on() { return this; }, unref() {} }; });
  assert.deepEqual(calls[0].slice(0, 2), ['--resume', 'stub-session']);
  assert.equal(readClaim(id).pid, process.pid, 'the new run holds the claim');

  const done = startRun('acme/app#63', stubEnv); // runs to its success result
  await logged(done.log, /"subtype":"success"/);
  for (let i = 0; i < 100 && alive(done.pid); i++) await new Promise((res) => setTimeout(res, 20)); // else its claim is still live
  record('acme/app#63', 'intake', 'started', {});
  assert.throws(() => startRun('acme/app#63', stubEnv, () => assert.fail('no spawn')), /already has an active run/, 'it finished cleanly: active for its own reasons');
});

test('/api/sessions: POST starts one behind the token and Origin checks; GET lists; events come back as a stream', async () => {
  const tok = 's'.repeat(32), ctx = { token: tok, port: 4545 }, H = { host: '127.0.0.1:4545', origin: 'http://127.0.0.1:4545', 'content-type': 'application/json', 'x-factory-token': tok };
  const req = (method, url, body, h = {}) => uiHandle({ method, url, headers: { ...H, ...h }, body: body && JSON.stringify(body) }, ctx);
  assert.equal(req('POST', '/api/sessions', { repo: 'acme/app', issue: 6 }, { 'x-factory-token': 'x'.repeat(32) }).status, 403);
  assert.equal(req('POST', '/api/sessions', { repo: 'acme/app', issue: 6 }, { origin: 'https://evil.test' }).status, 403);
  assert.equal(req('POST', '/api/sessions', { repo: 'acme/app', issue: 'x' }).status, 400);
  const ok = req('POST', '/api/sessions', { repo: 'acme/app', issue: 6 });
  assert.equal(ok.status, 200);
  const id = JSON.parse(ok.body).session;
  await finished(getSession(id));
  assert.ok(JSON.parse(req('GET', '/api/sessions').body).sessions.some((x) => x.id === id && x.label === 'acme/app#6' && x.state === 'exited'));
  const st = req('GET', `/api/sessions/${id}/events`, undefined, { 'last-event-id': '1' });
  assert.deepEqual([st.status, st.type, st.stream.id, st.from], [200, 'text/event-stream', id, 2]);
  for (const bad of ['', 'x', '-1', '1e3']) assert.equal(req('GET', `/api/sessions/${id}/events`, undefined, { 'last-event-id': bad }).from, 0, `Last-Event-ID ${JSON.stringify(bad)} replays from 0`);
  assert.match(JSON.parse(req('POST', '/api/sessions/stop', { id }).body).error, /no running session/, 'an exited session');
  assert.equal(req('POST', '/api/sessions/stop', { id }, { 'x-factory-token': 'z'.repeat(32) }).status, 403);
  assert.equal(req('GET', `/api/sessions/${id}/events`, undefined, { 'x-factory-token': 'y'.repeat(32) }).status, 403);
  assert.equal(req('GET', '/api/sessions/00000000-0000-0000-0000-000000000000/events').status, 404);
  assert.deepEqual(JSON.parse(req('POST', '/api/sessions/open', { id: 'not-a-desktop-id' }).body), { resume: { command: 'claude --resume not-a-desktop-id' } }, 'no desktop id: how to resume it');
  assert.match(JSON.parse(req('POST', '/api/sessions/open', { id: '--resume x' }).body).error, /id must be a session id/);
});

test('F ui streams a live session over HTTP as server-sent events, to the end', async () => {
  const { server, url } = await serve(0);
  try {
    const u = new URL(url), t = u.searchParams.get('t'), H = { 'x-factory-token': t, origin: u.origin, 'content-type': 'application/json' };
    const { session } = await (await fetch(`${u.origin}/api/sessions`, { method: 'POST', headers: H, body: JSON.stringify({ repo: 'acme/app', issue: 7 }) })).json();
    const signal = AbortSignal.timeout(10_000); // a stream that never ends fails here instead of hanging the run
    const es = await fetch(`${u.origin}/api/sessions/${session}/events`, { headers: { 'x-factory-token': t }, signal }); // live: the run has just started
    assert.equal(es.headers.get('content-type'), 'text/event-stream');
    const blocks = (await es.text()).split('\n\n').filter(Boolean);
    assert.deepEqual(blocks.map((b) => JSON.parse(b.split('data: ')[1]).type).at(-1), 'exit');
    assert.match(blocks[0], /^id: 0\ndata: /);
  } finally { server.closeAllConnections(); server.close(); }
});

test('serve().close(), the desktop app\'s quit: stops the sessions it started (detached, so they would outlive it), then the server', async () => {
  const { url, close } = await serve(0);
  const u = new URL(url), H = { 'x-factory-token': u.searchParams.get('t'), origin: u.origin, 'content-type': 'application/json' };
  process.env.STUB_HANG = '1'; // the stub claude runs until killed
  let id;
  try { ({ session: id } = await (await fetch(`${u.origin}/api/sessions`, { method: 'POST', headers: H, body: JSON.stringify({ repo: 'acme/app', issue: 89 }) })).json()); } // not #91: the #113 log test reads #91, and this killed session would cover its last event on a fast run
  finally { delete process.env.STUB_HANG; }
  assert.equal(getSession(id).state, 'running');
  const s = getSession(id), stop = s.stop, how = [];
  s.stop = (wait) => { how.push(wait); stop(wait); };
  close();
  assert.deepEqual(how, [true], 'quit waits for the kill (taskkill on Windows)');
  assert.ok((await finished(getSession(id))).length, 'the session ends');
  assert.notEqual(getSession(id).state, 'running');
  assert.equal(await fetch(`${u.origin}/`).then(() => 'up', () => 'down'), 'down');
});

// Stand-ins for node-pty and the Agent SDK: the host passes these in, so no real module or binary is touched.
const PTY = 'node-pty', SDK = '@anthropic-ai/claude-agent-sdk'; // host modules are keyed by package name
function fakePty(spawnError, pid) {
  const rec = {};
  return { rec, spawn(file, args, opts) {
    if (spawnError) throw new Error(spawnError);
    Object.assign(rec, { file, args, cwd: opts.cwd, env: opts.env });
    let data, onExit, gone = false;
    const exit = (e) => { if (!gone) { gone = true; onExit(e); } }; // a child ends once, as a real one does
    setTimeout(() => data('ready\r\n'), 5);
    return { pid, onData: (f) => { data = f; }, onExit: (f) => { onExit = f; }, write: (x) => { (rec.writes ||= []).push(x); data(`echo:${x}`); if (x === 'exit\r') exit({ exitCode: 0 }); }, resize: (c, r) => { rec.size = [c, r]; }, kill: () => exit({ exitCode: null }),
      _agent: { _useConpty: true, _useConptyDll: false, _pty: 1, _inSocket: {}, _outSocket: {}, _ptyNative: { kill: () => exit({ exitCode: null }) }, _conoutSocketWorker: { dispose() {} } } }; // on win32 closePty's close ends the child
  } };
}
test('terminalSession(): a person\'s own harness in the desktop app\'s pane, in the attached clone or the run\'s worktree', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, async () => {
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-tclone-')), wt = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-twt-'));
  saveProject('acme/term', clone);
  fs.mkdirSync(path.dirname(wtFile('acme/term#92')), { recursive: true }); fs.writeFileSync(wtFile('acme/term#92'), JSON.stringify({ path: wt }));
  const tok = 't'.repeat(32), H = { host: '127.0.0.1:4646', origin: 'http://127.0.0.1:4646', 'content-type': 'application/json', 'x-factory-token': tok };
  const post = (body) => uiHandle({ method: 'POST', url: '/api/sessions/terminal', headers: H, body: JSON.stringify(body) }, { token: tok, port: 4646 });
  assert.match(JSON.parse(post({ repo: 'acme/term' }).body).error, /needs the desktop app, which supplies node-pty/, 'F ui alone has no pty');
  const pty = fakePty(), modules = { [PTY]: pty };
  for (const [x, re] of [[{ repo: 'acme/nope' }, /not attached/], [{ repo: '../x' }, /owner\/repo/], [{ repo: 'acme/term', issue: 0 }, /positive issue/],
    [{ repo: 'acme/term', resume: '--dangerously-skip-permissions' }, /harness session id/], [{ repo: 'acme/term', resume: '--dangerously-skip-permissions x' }, /harness session id/],
    [{ repo: 'acme/term', resume: 'not-ours-1' }, /a session this app started/], [{ repo: 'acme/term', harness: 'nope' }, /no terminal mode/]])
    assert.throws(() => terminalSession(x, stubEnv, modules), re, JSON.stringify(x));
  const own = terminalSession({ repo: 'acme/term', issue: 92 }, stubEnv, modules);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([own.mode, own.label, pty.rec.file, pty.rec.args, fs.realpathSync(pty.rec.cwd)], ['terminal', 'acme/term#92', 'claude', [], fs.realpathSync(wt)], 'the run\'s worktree');
  let end = finished(own); own.stop(); assert.equal((await end).at(-1).code, 'stopped');

  // The factory's run, stopped in the clone: a terminal resumes it there (claude finds sessions per folder), and once that
  // terminal exits the run is still the factory's to resume.
  const run = launchSession({ repo: 'acme/term', issue: 92 }, { ...stubEnv, STUB_HANG: '1' });
  await new Promise((r) => { const off = subscribe(run, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  record('acme/term#92', 'intake', 'started', {});
  assert.throws(() => terminalSession({ repo: 'acme/term', issue: 92, resume: 'stub-session' }, stubEnv, modules), /acme\/term#92 already has a running session in this app \(headless, started [^)]+\): stop it in Sessions first \(POST \/api\/sessions\/stop \{"id":"[\w-]+"\}\)/, 'never two claudes on one harness session; #107: it says how to clear it');
  assert.throws(() => terminalSession({ repo: 'acme/term', issue: 92 }, stubEnv, modules), /acme\/term#92 already has a running session in this app \(headless, started [^)]+\): stop it in Sessions first \(POST \/api\/sessions\/stop \{"id":"[\w-]+"\}\)/, 'a new terminal names the in-app holder, not a claim');
  assert.throws(() => launchSession({ repo: 'acme/term', issue: 92 }, stubEnv), /acme\/term#92 already has a running session in this app \(headless, started [^)]+\): stop it in Sessions first \(POST \/api\/sessions\/stop \{"id":"[\w-]+"\}\)/);
  end = finished(run); run.stop(); await end;
  assert.ok(resumable().includes('acme/term#92'));
  const s = terminalSession({ repo: 'acme/term', resume: 'stub-session' }, stubEnv, modules); // no issue in the body: the label is the session's
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([s.label, pty.rec.args, fs.realpathSync(pty.rec.cwd)], ['acme/term#92', ['--resume', 'stub-session'], fs.realpathSync(clone)]);
  assert.throws(() => terminalSession({ repo: 'acme/term', resume: 'stub-session' }, stubEnv, modules), /acme\/term#92 already has a running session in this app \(terminal, started [^)]+\): stop it in Sessions first \(POST \/api\/sessions\/stop \{"id":"[\w-]+"\}\)/);
  assert.throws(() => launchSession({ repo: 'acme/term', issue: 92 }, stubEnv), /already has a running session in this app \(terminal, started [^)]+\): stop it in Sessions first \(POST \/api\/sessions\/stop \{"id":"[\w-]+"\}\)/, 'not while a person has it open');
  end = finished(s); s.stop(); assert.equal((await end).at(-1).code, 'stopped');
  assert.ok(resumable().includes('acme/term#92'), 'the terminal session doesn\'t replace the run\'s last session');
  const again = await finished(launchSession({ repo: 'acme/term', issue: 92 }, stubEnv));
  assert.deepEqual(again.find((e) => e.data?.subtype === 'init').data.argv.slice(0, 2), ['--resume', 'stub-session']);
});

const fakeSdk = (fail, result = { type: 'result', subtype: 'success' }) => ({ rec: {}, async *query(q) { this.rec.q = q; yield { type: 'system', subtype: 'init', session_id: 'sdk-1' }; if (fail) throw new Error('boom'); if (result) yield result; } });

test('terminal mode: a pseudo-terminal from the host, with input and resize through /api/sessions/input', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, async () => {
  const pty = fakePty();
  const s = startSession(claude, { mode: 'terminal', resume: 'abc' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([pty.rec.file, pty.rec.args, pty.rec.cwd], ['claude', ['--resume', 'abc'], home]);
  const tok = 't'.repeat(32), H = { host: '127.0.0.1:4646', origin: 'http://127.0.0.1:4646', 'content-type': 'application/json', 'x-factory-token': tok };
  const input = (body) => uiHandle({ method: 'POST', url: '/api/sessions/input', headers: H, body: JSON.stringify(body) }, { token: tok, port: 4646 });
  assert.equal(input({ id: s.id, cols: 100, rows: 30 }).status, 200);
  assert.deepEqual(pty.rec.size, [100, 30]);
  for (const bad of [{ id: s.id, data: 7 }, { id: s.id, data: 'x'.repeat(32769) }, { id: s.id, cols: 0, rows: 5 }, { id: 'nope', data: 'x' }]) assert.equal(input(bad).status, 400, JSON.stringify(bad));
  const writes = []; const w = s.write; s.write = (x) => writes.push(x);
  assert.equal(input({ id: s.id, data: 'ls\r', cols: 0, rows: 5 }).status, 400);
  assert.deepEqual([writes, pty.rec.size], [[], [100, 30]], 'a bad size applies none of the request');
  s.write = w;
  const done = finished(s);
  assert.equal(input({ id: s.id, data: 'exit\r' }).status, 200);
  const ev = await done;
  assert.deepEqual(ev.filter((e) => e.type === 'output').map((e) => e.data), ['ready\r\n', 'echo:exit\r']);
  assert.deepEqual(ev.at(-1).code, 0);
  assert.equal(input({ id: s.id, data: 'x' }).status, 400, 'an exited session takes no input');
});

test('sdk mode: query() from the host, one event per message; a failure or a missing module ends with an error event', async () => {
  const sdk = fakeSdk();
  const ev = await finished(startSession(claude, { mode: 'sdk', prompt: 'hi', budget: 3 }, { cwd: home, modules: { [SDK]: sdk } }));
  assert.deepEqual(ev.map((e) => e.data?.type ?? e.type), ['system', 'result', 'exit']);
  assert.deepEqual([sdk.rec.q.prompt, sdk.rec.q.options.cwd, sdk.rec.q.options.maxBudgetUsd, sdk.rec.q.options.abortController instanceof AbortController], ['hi', home, 3, true]);
  const bad = await finished(startSession(claude, { mode: 'sdk', prompt: 'hi' }, { cwd: home, modules: { [SDK]: fakeSdk(true) } }));
  assert.deepEqual(bad.slice(-2).map((e) => [e.type, e.message ?? e.code]), [['error', 'boom'], ['exit', null]]);
  const nomod = { id: 'x', modes: ['sdk'], launch: () => ({ module: '@nope/none', prompt: 'p', options: {} }) };
  assert.match((await finished(startSession(nomod, { mode: 'sdk' }, { cwd: home }))).find((e) => e.type === 'error').message, /sdk mode needs @nope\/none, which is not installed/);
});

test('terminal on Windows: npm\'s claude.cmd goes to node-pty as one cmd.exe line, not quoted twice', async () => {
  const pty = fakePty(), win = { platform: 'win32', env: { PATH: 'C:\\npm', PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, isFile: (p) => p.toLowerCase() === 'c:\\npm\\claude.cmd' };
  const s = startSession(claude, { mode: 'terminal', resume: 'abc' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty }, resolve: win });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([pty.rec.file, pty.rec.args], ['C:\\Windows\\system32\\cmd.exe', '/d /s /c ""C:\\npm\\claude.cmd" --resume abc"']);
  assert.equal(pty.rec.env.NoDefaultCurrentDirectoryInExePath, '1'); // the shim's bare `node` is never taken from the worktree
  assert.equal(pty.rec.env.PATH, stubEnv.PATH); // merged over the host's env, not instead of it
  s.stop(); await finished(s);
});

// A stand-in for node-pty 1.1.0's ConPTY terminal. kill() is node-pty's own, which kills the pids in the console's process
// list (and the shell's old pid after 5 s); closePty uses the agent's native close and output worker instead.
// ready: false is a terminal whose output pipe hasn't connected yet; rec.term.ready() connects it, running what was deferred.
const conpty = (pid, exitAfter, agent = {}, { ready = true } = {}) => {
  const rec = { pidKills: 0, closes: [], disposes: 0 };
  return { rec, spawn() {
    let onExit, gone = false;
    const exit = (e) => { if (!gone) { gone = true; onExit(e); } };
    if (exitAfter) setTimeout(() => exit({ exitCode: 0 }), exitAfter);
    const _agent = agent && { _useConpty: true, _useConptyDll: false, _pty: 3, _inSocket: {}, _outSocket: {}, _ptyNative: { kill: (id, dll) => { rec.closes.push([id, dll]); if (term._isReady) exit({ exitCode: null }); } }, _conoutSocketWorker: { dispose: () => { rec.disposes++; } }, ...agent };
    const term = rec.term = { pid, _agent, _isReady: ready, _deferreds: [], _close() {}, onData() {}, onExit: (f) => { onExit = f; }, write() {}, resize() {}, kill: () => { rec.pidKills++; },
      _deferNoArgs(fn) { if (this._isReady) fn.call(this); else this._deferreds.push({ run: () => fn.call(this) }); },
      ready() { this._isReady = true; this._deferreds.forEach((d) => d.run()); this._deferreds = []; } };
    return term;
  } };
};
const winResolve = { platform: 'win32', env: { PATH: 'C:\\npm', PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, isFile: (p) => p.toLowerCase() === 'c:\\npm\\claude.cmd' };

test('terminal on Windows: a pty whose harness exits by itself is closed (ConPTY keeps its pipes and worker until then), never through a pid kill', async () => {
  const linux = { platform: 'linux', env: stubEnv, isFile: () => true }; // both resolved, so the host's platform never matters
  for (const [resolve, closes] of [[winResolve, [[3, false]]], [linux, []]]) { // elsewhere node-pty closes it, and a late kill could signal a reused pid
    const pty = conpty(7, 5), s = startSession(claude, { mode: 'terminal' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty }, resolve });
    assert.equal((await finished(s)).at(-1).code, 0);
    assert.deepEqual([pty.rec.closes, pty.rec.disposes, pty.rec.pidKills], [closes, closes.length, 0], resolve.platform);
  }
});

test('terminal on Windows: a stop kills the tree, then closes the pty without node-pty\'s pid kill', async () => {
  const pty = conpty(0), s = startSession(claude, { mode: 'terminal' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty }, resolve: winResolve }); // pid 0: no tree to kill here
  await new Promise((r) => setTimeout(r, 20));
  s.stop();
  assert.deepEqual([pty.rec.closes, pty.rec.disposes, pty.rec.pidKills], [[[3, false]], 1, 0]);
});

test('terminal on Windows: a stop before the pty is ready closes it once ready, as node-pty does, and ends stopped', async () => {
  const pty = conpty(0, 0, {}, { ready: false }), s = startSession(claude, { mode: 'terminal' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty }, resolve: winResolve });
  await new Promise((r) => setTimeout(r, 20));
  s.stop();
  assert.deepEqual([pty.rec.closes, pty.rec.disposes], [[], 0], 'nothing closed before ready: the output worker must connect first');
  pty.rec.term.ready();
  assert.equal((await finished(s)).at(-1).code, 'stopped');
  assert.deepEqual([pty.rec.closes, pty.rec.disposes, pty.rec.pidKills], [[[3, false]], 1, 0]);
});

test('terminal on Windows: a stop before a pty that never gets ready still ends stopped, never through a pid kill', async () => {
  const pty = conpty(0, 0, {}, { ready: false }), s = startSession(claude, { mode: 'terminal' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty }, resolve: winResolve });
  await new Promise((r) => setTimeout(r, 20));
  s.stop();
  assert.equal((await finished(s)).at(-1).code, 'stopped');
  assert.deepEqual([pty.rec.closes, pty.rec.disposes, pty.rec.pidKills], [[], 0, 0]);
});

test('terminal on Windows: a pty of another shape (winpty, the conpty dll, another node-pty) is left open, never pid-killed', async () => {
  for (const agent of [null, { _useConpty: false }, { _useConptyDll: true }, { _ptyNative: {} }, { _conoutSocketWorker: undefined }]) {
    const pty = conpty(7, 5, agent), s = startSession(claude, { mode: 'terminal' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty }, resolve: winResolve });
    assert.equal((await finished(s)).at(-1).code, 0);
    assert.deepEqual([pty.rec.closes, pty.rec.disposes, pty.rec.pidKills], [[], 0, 0], JSON.stringify(agent));
  }
});

test('terminal on Windows: a harness that exits by itself through the stand-in pty ends once, with its own code', async () => {
  const pty = fakePty(undefined, 7), s = startSession(claude, { mode: 'terminal' }, { cwd: home, env: stubEnv, modules: { [PTY]: pty }, resolve: winResolve });
  await new Promise((r) => setTimeout(r, 20));
  s.write('exit\r');
  const events = await finished(s);
  assert.deepEqual(events.filter((e) => e.type === 'exit').map((e) => e.code), [0]);
});

test('a stop while node-pty or the SDK loads is kept: nothing starts', async () => {
  const pty = fakePty(), sdk = fakeSdk();
  const t = startSession(claude, { mode: 'terminal' }, { cwd: home, modules: { [PTY]: pty } }); t.stop();
  const q = startSession(claude, { mode: 'sdk', prompt: 'hi' }, { cwd: home, modules: { [SDK]: sdk } }); q.stop();
  assert.deepEqual([(await finished(t)).at(-1).code, (await finished(q)).at(-1).code], ['stopped', 'stopped']);
  assert.deepEqual([pty.rec.file, sdk.rec.q], [undefined, undefined]);
});

test('sdk mode: the CLI the SDK spawns goes through our spawn, so its pid reaches onPid (the claim)', async () => {
  const pids = [], children = [];
  const sdk = { async *query(q) {
    sdk.opts = q.options;
    const child = q.options.spawnClaudeCodeProcess({ command: process.execPath, args: ['-e', 'process.stderr.write("warn"); setTimeout(() => {}, 200)'], env: process.env, signal: new AbortController().signal });
    children.push(child);
    yield { type: 'system', subtype: 'init', session_id: 'sdk-2' };
    await new Promise((r) => child.on('exit', r));
    yield { type: 'result', subtype: 'success' };
  } };
  const s = startSession(claude, { mode: 'sdk', prompt: 'x' }, { cwd: home, env: stubEnv, modules: { [SDK]: sdk }, onPid: (p) => pids.push(p) });
  assert.equal((await finished(s)).at(-1).code, 0);
  assert.deepEqual(pids, [children[0].pid]);
  assert.notEqual(pids[0], process.pid, 'the CLI, not this process');
  assert.equal(sdk.opts.mcpServersDelivery, 'initialize', "MCP servers' env and headers stay off the CLI's argv");
});

test('sdk mode: the host env reaches the SDK, and a failed result exits 1', async () => {
  const sdk = fakeSdk(), env = { ...stubEnv, FACTORY_MARK: 'x' };
  await finished(startSession(claude, { mode: 'sdk', prompt: 'hi' }, { cwd: home, env, modules: { [SDK]: sdk } }));
  assert.deepEqual(sdk.rec.q.options.env, env);
  for (const [result, code] of [[{ type: 'result', subtype: 'success' }, 0], [{ type: 'result', subtype: 'error_max_budget_usd' }, 1], [{ type: 'result', subtype: 'success', is_error: true }, 1], [null, 1]]) {
    assert.equal((await finished(startSession(claude, { mode: 'sdk', prompt: 'hi' }, { cwd: home, modules: { [SDK]: fakeSdk(false, result) } }))).at(-1).code, code, JSON.stringify(result));
  }
});

test('a stop mid-run ends as stopped, in a terminal and in the SDK; a missing binary in a pty is "not installed"', async () => {
  const pty = fakePty(), t = startSession(claude, { mode: 'terminal' }, { cwd: home, modules: { [PTY]: pty } });
  await new Promise((r) => setTimeout(r, 20));
  const tEnd = finished(t); t.stop();
  assert.equal((await tEnd).at(-1).code, 'stopped');
  t.write('late'); t.resize(1, 1);
  assert.deepEqual([pty.rec.writes, pty.rec.size], [undefined, undefined], 'a stopped pty takes no input');
  const waiting = { async *query(q) { yield { type: 'system', subtype: 'init' }; await new Promise((_, no) => q.options.abortController.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })))); } };
  const q = startSession(claude, { mode: 'sdk', prompt: 'hi' }, { cwd: home, modules: { [SDK]: waiting } });
  await new Promise((r) => { const off = subscribe(q, (e) => { if (e.data?.subtype === 'init') { off(); r(); } }); });
  const qEnd = finished(q); q.stop();
  assert.deepEqual((await qEnd).slice(-1).map((e) => [e.type, e.code]), [['exit', 'stopped']], 'no error event for our own abort');
  const nowhere = { PATH: fs.mkdtempSync(path.join(os.tmpdir(), 'factory-nopath-')) };
  const gone = await finished(startSession(claude, { mode: 'terminal' }, { cwd: home, env: nowhere, modules: { [PTY]: fakePty('posix_spawnp failed.') } }));
  assert.deepEqual(gone.slice(-2).map((e) => e.message ?? e.code), ['claude is not installed', null]);
  if (process.platform !== 'win32') { // the stub is a shell script, found on stubEnv's PATH
    const other = await finished(startSession(claude, { mode: 'terminal' }, { cwd: home, env: stubEnv, modules: { [PTY]: fakePty('posix_spawnp failed.') } }));
    assert.equal(other.find((e) => e.type === 'error').message, 'posix_spawnp failed.', 'claude is there: the pty error passes through');
  }
});

test('launchSession() never starts a terminal session for a factory run: it would have no budget cap', () => {
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 9, mode: 'terminal' }, stubEnv, { [PTY]: fakePty() }), /no budget cap/);
});

test('launchSession() refuses sdk mode up front while no host supplies the SDK (outside the desktop app)', () => {
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 9, mode: 'sdk' }, stubEnv), /needs the desktop app, which supplies @anthropic-ai\/claude-agent-sdk/);
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 9, mode: 'sdk' }, stubEnv, { 'node-pty': fakePty() }), /needs the desktop app/, 'node-pty alone is not the SDK');
});

test('launchSession() passes the host modules on: an sdk run in the attached clone with the run budget and write mode', async () => {
  const sdk = fakeSdk();
  await finished(launchSession({ repo: 'acme/app', issue: 8, mode: 'sdk' }, stubEnv, { [SDK]: sdk }));
  const { prompt, options } = sdk.rec.q;
  assert.deepEqual([prompt, options.cwd, options.maxBudgetUsd, options.permissionMode], ['/software-factory acme/app#8', projects()['acme/app'].path, COST_CAP, 'auto']);
});

// #59: Codex headless and terminal, against test/bin's codex stub. Codex runs steps and terminals, never a whole factory run.
// The sandbox, as an allow-list: exactly one -s, read-only or workspace-write, and nothing that widens or bypasses it.
// The one -c allowed restates -s for resume, which has no -s of its own.
const BYPASS = /dangerously|yolo|full-auto|danger-full-access|bypass|network_access|writable_roots/i;
const sandboxOf = (args) => {
  assert.equal(args.filter((a) => a === '-s' || a === '--sandbox').length, 1, args.join(' '));
  const mode = args[args.indexOf('-s') + 1];
  assert.ok(['read-only', 'workspace-write'].includes(mode), args.join(' '));
  assert.ok(!args.some((a) => a.startsWith('--config')), args.join(' '));
  args.forEach((a, i) => { if (a === '-c') assert.equal(args[i + 1], `sandbox_mode=${mode}`, args.join(' ')); });
  return mode;
};
// app-server and sdk: the same allow-list as config and thread options; approvals never asked, nothing else set.
const policyOf = (spec) => {
  const ok = (m) => { assert.ok(['read-only', 'workspace-write'].includes(m), JSON.stringify(spec)); return m; };
  if (spec.rpc) {
    const t = spec.rpc.thread;
    assert.deepEqual([spec.args, t.approvalPolicy, Object.keys(t).filter((k) => !['threadId', 'sandbox', 'approvalPolicy'].includes(k))], [['app-server', '-c', `sandbox_mode=${t.sandbox}`], 'never', []], JSON.stringify(spec));
    return ok(t.sandbox);
  }
  if (spec.thread) { assert.deepEqual([Object.keys(spec.thread).sort(), spec.thread.approvalPolicy], [['approvalPolicy', 'sandboxMode'], 'never'], JSON.stringify(spec)); return ok(spec.thread.sandboxMode); }
  return sandboxOf(spec.args);
};
test('codex launch(): exec --json with the prompt on stdin, the sandbox always read-only or (build) workspace-write, never widened or bypassed', () => {
  assert.deepEqual(codex.launch({ mode: 'headless', prompt: '/x acme/app#3', budget: 4.5 }), { cmd: 'codex', args: ['exec', '--json', '-s', 'read-only', '-'], stdin: '/x acme/app#3' });
  assert.deepEqual(codex.launch({ mode: 'headless', prompt: 'x', resume: '01a2-b3', write: true }).args, ['exec', '--json', '-s', 'workspace-write', 'resume', '-c', 'sandbox_mode=workspace-write', '01a2-b3', '-']);
  assert.deepEqual(codex.launch({ mode: 'terminal', resume: 'abc' }), { cmd: 'codex', args: ['resume', 'abc'] });
  assert.deepEqual(codex.launch({ mode: 'terminal' }), { cmd: 'codex', args: [] });
  for (const resume of ['-x', '--yolo', 'a b', '', 'x'.repeat(101)]) for (const mode of ['headless', 'terminal'])
    assert.throws(() => codex.launch({ mode, prompt: mode === 'headless' ? 'x' : undefined, resume }), /resume must be a codex session id/, `${mode} ${resume}`);
  assert.throws(() => codex.launch({ mode: 'terminal', prompt: 'fix #3' }), /takes no prompt/);
  assert.throws(() => codex.launch({ mode: 'headless' }), /needs a prompt/);
  for (const budget of [0, -1, 0.004, NaN]) assert.throws(() => codex.launch({ mode: 'headless', prompt: 'x', budget }), /no run budget left/, String(budget));
  assert.throws(() => codex.launch({ mode: 'nope', prompt: 'x' }), /no nope mode/);
  assert.deepEqual(codex.launch({ mode: 'app-server', prompt: 'p', resume: 'th-1' }), { cmd: 'codex', args: ['app-server', '-c', 'sandbox_mode=read-only'], rpc: { prompt: 'p', thread: { threadId: 'th-1', sandbox: 'read-only', approvalPolicy: 'never' } } });
  assert.deepEqual(Object.keys(codex.launch({ mode: 'sdk', prompt: 'p' })).sort(), ['module', 'offRun', 'prompt', 'resume', 'thread']);
  for (const mode of ['app-server', 'sdk']) {
    assert.throws(() => codex.launch({ mode }), /needs a prompt/);
    assert.throws(() => codex.launch({ mode, prompt: 'x', budget: 0 }), /no run budget left/);
    assert.throws(() => codex.launch({ mode, prompt: 'x', resume: '-x' }), /resume must be a codex session id/);
  }
  assert.deepEqual(codex.modes, ['headless', 'terminal', 'app-server', 'sdk']);
  for (const mode of codex.modes) for (const write of [false, true]) for (const resume of [undefined, 'abc-1']) {
    if (mode === 'sdk' && write) { assert.throws(() => codex.launch({ mode, prompt: 'x', resume, write }), /codex sdk mode is read-only: .*write as app-server or headless/); continue; }
    const spec = codex.launch({ mode, prompt: mode === 'terminal' ? undefined : 'x', resume, write });
    assert.doesNotMatch(JSON.stringify(spec), BYPASS, `${mode} write=${write} resume=${resume}`);
    if (mode !== 'terminal') assert.equal(policyOf(spec), write ? 'workspace-write' : 'read-only', mode);
  }
  const as = codex.launch({ mode: 'app-server', prompt: 'x' }), sd = codex.launch({ mode: 'sdk', prompt: 'x' });
  for (const bad of [{ ...as, args: ['app-server', '-c', 'sandbox_mode=danger-full-access'] }, { ...as, rpc: { ...as.rpc, thread: { ...as.rpc.thread, sandbox: 'danger-full-access' } } },
    { ...as, rpc: { ...as.rpc, thread: { ...as.rpc.thread, approvalPolicy: 'on-request' } } }, { ...as, rpc: { ...as.rpc, thread: { ...as.rpc.thread, config: { 'sandbox_workspace_write.network_access': true } } } },
    { ...sd, thread: { ...sd.thread, networkAccessEnabled: true } }, { ...sd, thread: { ...sd.thread, sandboxMode: 'danger-full-access' } }, { ...sd, thread: { ...sd.thread, approvalPolicy: 'untrusted' } }])
    assert.throws(() => policyOf(bad), undefined, JSON.stringify(bad)); // the check itself catches each
  for (const bad of [['-s', 'danger-full-access'], ['--dangerously-bypass-approvals-and-sandbox'], ['--yolo'], ['--full-auto'], ['-c', 'sandbox_workspace_write.network_access=true'], ['resume', '-c', 'sandbox_mode=workspace-write', 'x'], ['-c', 'sandbox_permissions=["disk-full-read-access"]'], ['--config', 'sandbox_mode=read-only']]) // the check itself catches each
    assert.throws(() => { const args = ['exec', '--json', '-s', 'read-only', ...bad, '-']; assert.doesNotMatch(args.join(' '), BYPASS); sandboxOf(args); }, undefined, bad.join(' '));
});

test('codex headless session: the stub\'s JSONL events stream, its thread id is the harness session, the pid reaches onPid, a failed turn exits 1', async () => {
  const pids = [], s = startSession(codex, { mode: 'headless', prompt: 'hello there' }, { cwd: home, env: stubEnv, label: 't', onPid: (p) => pids.push(p) });
  const ev = await finished(s);
  assert.equal(ev.find((e) => e.data?.type === 'item.completed').data.item.text, 'prompt: hello there');
  assert.ok(ev.some((e) => e.type === 'stderr' && /ERROR a log line/.test(e.data)));
  assert.deepEqual([s.harnessSession, ev.at(-1).code, pids.length, pids[0] > 0], ['stub-thread', 0, 1, true]);
  assert.deepEqual(ev.find((e) => e.data?.type === 'thread.started').data.parentIds, [], 'childEnv: never the outer session ids');
  const bad = startSession(codex, { mode: 'headless', prompt: 'x' }, { cwd: home, env: { ...stubEnv, STUB_FAIL: '1' }, label: 't' });
  assert.equal((await finished(bad)).at(-1).code, 1);
});

test('Codex never drives a factory run: F start, POST /api/runs and POST /api/sessions refuse it, spawn nothing and leave no claim; a codex terminal claims under its pty\'s pid', async () => {
  const id = 'acme/app#97', why = /Codex can't drive a factory run .*F skills set <owner\/repo> <step> .*"harness":"codex".*POST \/api\/sessions\/terminal/;
  assert.throws(() => startRun(id, stubEnv, () => assert.fail('no spawn'), 'codex'), why);
  assert.throws(() => launchSession({ repo: 'acme/app', issue: 97, harness: 'codex' }, stubEnv), why);
  const tok = 't'.repeat(32), H = { host: '127.0.0.1:4646', origin: 'http://127.0.0.1:4646', 'content-type': 'application/json', 'x-factory-token': tok };
  for (const url of ['/api/runs', '/api/sessions']) {
    const r = uiHandle({ method: 'POST', url, headers: H, body: JSON.stringify(url === '/api/runs' ? { issue: id, harness: 'codex' } : { repo: 'acme/app', issue: 97, harness: 'codex' }) }, { token: tok, port: 4646 });
    assert.match(JSON.parse(r.body).error, why, url);
  }
  const f = spawnSync(process.execPath, [path.join(HERE, 'factory.mjs'), 'start', id, 'codex'], { env: { ...stubEnv, FACTORY_DIR: io.dir }, encoding: 'utf8', timeout: 60_000 });
  assert.notEqual(f.status, 0); assert.match(f.stderr, /usage: start <owner\/repo#N>/);
  assert.equal(readClaim(id), undefined, 'no claim');
  assert.deepEqual(fs.existsSync(runDir(id)) ? fs.readdirSync(runDir(id)) : [], [], 'no log or prompt');
  const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)']); // a live pid not the runner's: on Windows stop() taskkills the pty's whole tree
  const t = terminalSession({ repo: 'acme/app', issue: 97, harness: 'codex' }, stubEnv, { [PTY]: fakePty(undefined, holder.pid) });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([readClaim(id).launcher, readClaim(id).pid], ['terminal', holder.pid], 'a person\'s codex terminal holds the run like a claude one');
  const end = finished(t); t.stop(); await end; holder.kill();
});

test('F start logs, read by their own harness: a clean codex turn isn\'t misread as killed; no event or no such harness is unknown; a malformed first session id is skipped (#113)', () => {
  const now = Date.now(), stamp = (t) => new Date(t).toISOString().replace(/[:.]/g, '-');
  const log = (id, lines, name = 'codex') => {
    fs.mkdirSync(runDir(id), { recursive: true });
    const f = path.join(runDir(id), `headless-${stamp(now - 600_000)}${name ? `.${name}` : ''}.log`);
    fs.writeFileSync(f, lines.join('\n') + '\n');
    fs.utimesSync(f, new Date(now + 1_000), new Date(now + 1_000));
    record(id, 'intake', 'started', {});
  };
  const go = (id) => { const calls = []; startRun(id, stubEnv, (file, args) => { calls.push(args); return { pid: process.pid, on() { return this; }, unref() {} }; }); return calls[0]; };
  const head = (a) => process.platform === 'win32' ? a.at(-1).split('" ')[1].split(' ').slice(0, 2) : a.slice(0, 2); // Windows: the harness args inside cmd.exe's /d /s /c line
  const started = JSON.stringify({ type: 'thread.started', thread_id: 'th-1' }), turn = JSON.stringify({ type: 'turn.started' }), init = (sid) => JSON.stringify({ type: 'system', subtype: 'init', session_id: sid });
  log('acme/app#90', [started, turn, JSON.stringify({ type: 'turn.completed', usage: {} }), '2026-11-24T00:00:00Z ERROR after the turn']);
  log('acme/app#91', [started, turn, JSON.stringify({ type: 'turn.failed', error: { message: 'x' } })]);
  log('acme/app#93', [started, 'y'.repeat(1_100_000)]);
  log('acme/app#95', [started, turn, JSON.stringify({ type: 'turn.completed', usage: {} })], 'nope');
  log('acme/app#98', [init('a.b'), init('x'.repeat(101)), init('cl-98'), JSON.stringify({ type: 'assistant' })], ''); // a legacy claude log, killed
  log('acme/app#99', [init('cl-99'), JSON.stringify({ type: 'assistant' })], 'claude-code');
  assert.deepEqual(['90', '91', '93', '95', '98', '99'].map((n) => resumable().includes(`acme/app#${n}`)), [false, false, false, false, true, true], 'only claude-code sessions are offered: that is what a POST resumes');
  for (const n of ['90', '93', '95']) assert.throws(() => go(`acme/app#${n}`), /already has an active run/, `${n}: clean, or unsure: no auto-resume`);
  assert.throws(() => go('acme/app#91'), /left active by a codex session: claude-code can't resume it/, 'never a codex thread id to claude');
  assert.deepEqual(head(go('acme/app#98')), ['--resume', 'cl-98'], 'a malformed id is skipped, not taken');
  assert.deepEqual(head(go('acme/app#99')), ['--resume', 'cl-99']);
  assert.ok(fs.readdirSync(runDir('acme/app#99')).filter((f) => /^headless-.*\.claude-code\.log$/.test(f)).length === 2, 'its own log says claude-code');
});

test('codex app-server session: JSON-RPC to the stub (initialize, initialized, thread/start with the sandbox, turn/start with the prompt); the server\'s pid reaches onPid; a request is never granted', { skip: process.platform === 'win32' && 'the stub runs under a cmd.exe shim there' }, async () => {
  const run = (opts, env = stubEnv, onPid) => startSession(codex, { mode: 'app-server', prompt: 'hello there', ...opts }, { cwd: home, env, label: 't', onPid });
  const pids = [], s = run({}, { ...stubEnv, CLAUDE_CODE_SESSION_ID: 'outer-1' }, (p) => pids.push(p));
  const ev = await finished(s), data = ev.map((e) => e.data).filter(Boolean);
  const p = data.find((m) => m.method === 'stub/params').params;
  assert.deepEqual([p.argv, p.initialized, p.method, p.params, p.parentIds], [['app-server', '-c', 'sandbox_mode=read-only'], true, 'thread/start', { cwd: home, sandbox: 'read-only', approvalPolicy: 'never' }, []]);
  assert.equal(data.find((m) => m.method === 'item/completed').params.item.text, 'prompt: hello there');
  assert.ok(!data.some((m) => /delta$/i.test(m.method ?? '')), 'streamed deltas are not kept as events');
  assert.ok(ev.some((e) => e.type === 'stderr' && /ERROR a log line/.test(e.data)));
  assert.deepEqual([s.harnessSession, ev.at(-1).code, pids.length], ['stub-thread', 0, 1]);
  for (let i = 0; i < 100; i++) { try { process.kill(pids[0], 0); } catch { break; } await new Promise((r) => setTimeout(r, 20)); }
  assert.throws(() => process.kill(pids[0], 0), /ESRCH/, 'the server is gone once its turn ends');

  const re = await finished(run({ resume: 'th-9', write: true }));
  const rp = re.map((e) => e.data).find((m) => m?.method === 'stub/params').params;
  assert.deepEqual([rp.argv, rp.method, rp.params], [['app-server', '-c', 'sandbox_mode=workspace-write'], 'thread/resume', { cwd: home, threadId: 'th-9', sandbox: 'workspace-write', approvalPolicy: 'never' }]);
  const ask = await finished(run({}, { ...stubEnv, STUB_ASK: '1' }));
  const reply = ask.map((e) => e.data).find((m) => m?.method === 'stub/reply').params;
  assert.deepEqual([reply.id, 'result' in reply, typeof reply.error?.message, ask.at(-1).code], [99, false, 'string', 1], 'an approval request gets an error, never a result, and the session is no success');
  const linger = [], l = run({}, { ...stubEnv, STUB_LINGER: '1' }, (p) => linger.push(p)), t0 = Date.now(); // a server that ignores the EOF
  assert.equal((await finished(l)).at(-1).code, 0, 'killed after its turn completed: still that turn\'s exit');
  assert.ok(Date.now() - t0 >= 4_500, 'the EOF first, the kill only after 5 s');
  assert.equal((await finished(run({}, { ...stubEnv, STUB_FAIL: '1' }))).at(-1).code, 1);
  const hang = run({}, { ...stubEnv, STUB_HANG: '1' });
  await new Promise((r) => { const off = subscribe(hang, (e) => { if (e.data?.method === 'item/completed') { off(); r(); } }); });
  const end = finished(hang); hang.stop(); assert.equal((await end).at(-1).code, 'stopped');
});

const fakeCodexSdk = (events) => { const rec = {}; return { rec, Codex: class {
  constructor(o) { rec.opts = o; }
  thread(how, id, o) { Object.assign(rec, { how, id, thread: o }); return { runStreamed: async (prompt, t) => { rec.prompt = prompt; rec.signal = t.signal; return { events: (async function* () { for (const e of events) { if (t.signal.aborted) throw new Error('aborted'); yield e; await new Promise((r) => setTimeout(r, 5)); } })() }; } }; }
  startThread(o) { return this.thread('start', undefined, o); }
  resumeThread(id, o) { return this.thread('resume', id, o); }
} }; };
test('codex sdk mode: never on a run (no pid for its claim); off a run, a thread with the sandbox, the thread id as harness session, 0 only for a completed turn', async () => {
  const sdk = fakeCodexSdk([{ type: 'thread.started', thread_id: 'th-1' }, { type: 'turn.started' }, { type: 'turn.completed', usage: {} }]);
  const go = (opts, mod = sdk, label = 'acme/app') => startSession(codex, { mode: 'sdk', prompt: 'hi', ...opts }, { cwd: home, env: { ...stubEnv, CLAUDE_CODE_SESSION_ID: 'outer-1' }, label, modules: { '@openai/codex-sdk': mod } });
  assert.throws(() => go({}, sdk, 'acme/app#3'), /codex sdk mode can't run on acme\/app#3: .*reports no pid.*run headless or in a terminal/);
  assert.equal(sdk.rec.opts, undefined, 'nothing loaded or spawned');
  const s = go({});
  const ev = await finished(s);
  assert.deepEqual([sdk.rec.how, sdk.rec.thread, sdk.rec.prompt, sdk.rec.opts.env.CLAUDE_CODE_SESSION_ID, sdk.rec.opts.codexPathOverride], ['start', { sandboxMode: 'read-only', approvalPolicy: 'never', workingDirectory: home }, 'hi', undefined, process.platform === 'win32' ? undefined : path.join(HERE, 'test', 'bin', 'codex')], 'the codex on the session\'s PATH, as an absolute path (on Windows the stub is an npm .cmd shim: the SDK finds its own)');
  assert.deepEqual([s.harnessSession, ev.filter((e) => e.type === 'event').length, ev.at(-1).code], ['th-1', 3, 0]);
  await finished(go({ resume: 'th-1' }));
  assert.deepEqual([sdk.rec.how, sdk.rec.id, sdk.rec.thread.sandboxMode], ['resume', 'th-1', 'read-only']);
  assert.throws(() => go({ write: true }), /read-only/, 'a stop could not end what a write session started');
  const bare = fakeCodexSdk([]), nobin = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-nobin-'));
  await finished(startSession(codex, { mode: 'sdk', prompt: 'hi' }, { cwd: home, env: { ...stubEnv, PATH: nobin }, label: 'x', modules: { '@openai/codex-sdk': bare } }));
  assert.ok(!('codexPathOverride' in bare.rec.opts), 'no codex on PATH: the SDK runs its bundled one, never a bare name');
  assert.equal((await finished(go({}, fakeCodexSdk([{ type: 'thread.started', thread_id: 'th-2' }, { type: 'turn.failed', error: { message: 'x' } }])))).at(-1).code, 1);
  const slow = go({}, fakeCodexSdk(Array.from({ length: 50 }, () => ({ type: 'item.updated' }))));
  const end = finished(slow); setTimeout(() => slow.stop(), 20); assert.equal((await end).at(-1).code, 'stopped');
  const none = startSession(codex, { mode: 'sdk', prompt: 'hi' }, { cwd: home, env: stubEnv, label: 'x' });
  assert.match((await finished(none)).find((e) => e.type === 'error').message, /sdk mode needs @openai\/codex-sdk, which is not installed here/);
});

test('codexBinary(): an absolute codex from the session\'s PATH, else none (the SDK\'s own); on Windows a native .exe only, never a .cmd shim', () => {
  assert.equal(codexBinary({ PATH: ['relative/bin', path.join(HERE, 'test', 'bin')].join(path.delimiter) }, { platform: 'darwin' }), path.join(HERE, 'test', 'bin', 'codex'));
  assert.equal(codexBinary({ PATH: 'test/bin' }, { platform: 'linux' }), undefined, 'a relative PATH entry never counts');
  const win = (files) => codexBinary({ PATH: 'C:\\bin', PATHEXT: '.EXE;.CMD' }, { platform: 'win32', isFile: (f) => files.includes(f) });
  assert.equal(win(['C:\\bin\\codex.exe']), 'C:\\bin\\codex.exe');
  assert.equal(win(['C:\\bin\\codex.cmd']), undefined, 'an npm shim: the SDK finds its own binary');
  assert.equal(win([]), undefined, 'not installed: no throw, the SDK finds its own');
});
