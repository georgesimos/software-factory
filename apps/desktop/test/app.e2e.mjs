#!/usr/bin/env node
// Launches the built Electron app on `F demo` data: the window shows the board and a run's sessions from the in-process
// server, the page has no Node, nothing off-origin loads, opens or navigates, and closing the window stops the server.
// A temp FACTORY_DIR, a fake HOME and the factory's stub gh, git, claude and codex keep it off real repos and ~/.claude.
// Never clicks Resume: that would spawn a harness. Run: pnpm --filter @software-factory/desktop e2e [screenshot dir];
// DESKTOP_EXE=<packaged binary> runs it against a packaged build instead (CI does, on Linux under Xvfb).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron } from 'playwright-core';

const APP = path.join(import.meta.dirname, '..');
const FACTORY = path.join(APP, '..', '..', 'packages', 'factory');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-desktop-e2e-'));
const SHOTS = path.resolve(process.argv[2] || path.join(root, 'shots'));
const HOME = path.join(root, 'home');
fs.mkdirSync(HOME); fs.mkdirSync(SHOTS, { recursive: true });
const env = { ...process.env, FACTORY_DIR: path.join(root, 'factory'), FACTORY_TEST: '1', HOME, USERPROFILE: HOME,
  PATH: [path.join(FACTORY, 'test', 'bin'), path.dirname(process.execPath), ...(process.platform === 'win32' ? [] : ['/usr/bin', '/bin'])].join(path.delimiter),
  FACTORY_GH: path.join(FACTORY, 'test', 'gh-stub.mjs'), FACTORY_GIT: path.join(FACTORY, 'test', 'git-stub.mjs') };
delete env.CLAUDE_CODE_SESSION_ID;
delete env.CLAUDECODE; // the app's own approvals refuse an agent session (humanOnly): this one is the user's
delete env.FACTORY_CLAIM;
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(process.execPath, [path.join(FACTORY, 'factory.mjs'), 'demo'], { env, stdio: 'ignore' });
const clone = path.join(HOME, 'shop'); // attached, for a terminal session (#58): the stub claude runs in it
fs.mkdirSync(clone);
const pj = path.join(env.FACTORY_DIR, 'projects.json');
fs.writeFileSync(pj, JSON.stringify({ ...(fs.existsSync(pj) ? JSON.parse(fs.readFileSync(pj, 'utf8')) : {}), 'acme/shop': { path: clone }, 'local/e2e': { path: clone, tracker: 'local' } }));
// A local item's spec waiting for approval, put through F's own record() (it hashes the spec): the inbox approves it below.
const LOCAL = 'local/e2e#1';
execFileSync(process.execPath, ['--input-type=module', '-e', `
  import fs from 'node:fs'; import path from 'node:path';
  const { record, runDir } = await import(${JSON.stringify(pathToFileURL(path.join(FACTORY, '..', 'core', 'src', 'log.ts')).href)});
  record(${JSON.stringify(LOCAL)}, 'intake', 'started', { title: 'Local copy' });
  fs.mkdirSync(runDir(${JSON.stringify(LOCAL)}), { recursive: true });
  fs.writeFileSync(path.join(runDir(${JSON.stringify(LOCAL)}), 'spec.md'), '# Goal\\n\\nFix the copy.\\n');
  record(${JSON.stringify(LOCAL)}, 'spec', 'awaiting-approval', { spec: 'Fix the copy.', reasons: ['author association "NONE" is not trusted'] });
`], { env, stdio: 'inherit' });

const EXE = process.env.DESKTOP_EXE; // a packaged build's binary (scripts/smoke.mjs prints where), else the dev build
// A fake microphone and camera: without a device (CI's Xvfb has none), getUserMedia fails NotFoundError before the app's
// permission handler is asked, and the media check below would test nothing.
const ARGS = [...(EXE ? [] : [APP]), '--use-fake-device-for-media-stream'];
const app = await _electron.launch({ ...(EXE && { executablePath: EXE }), args: ARGS, cwd: APP, env });
const errors = [];
let origin, leftPid = 0, seenFile;
try {
  const win = await app.firstWindow();
  win.on('pageerror', (e) => errors.push(e.message));
  const blocked = [];
  win.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) blocked.push(m.text()); });
  await win.setViewportSize({ width: 1280, height: 860 });
  const url = new URL(win.url());
  origin = url.origin;
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.search, /^\?t=[\w-]{32}$/, 'loaded with the loopback token');

  // Runs, then a run's sessions, both from the server in the main process.
  const t = url.searchParams.get('t');
  const state = await (await fetch(`${origin}/api/state`, { headers: { 'x-factory-token': t } })).json();
  const onboard = await (await fetch(`${origin}/api/onboard`, { method: 'POST', headers: { 'x-factory-token': t, origin, 'content-type': 'application/json' }, body: '{}' })).json();
  assert.deepEqual(onboard.hooks.connectors.map((c) => c.id), ['github-deployments'], 'ship.mjs and its connectors load in the Electron main');
  const run = state.runs.find((r) => r.sessions?.length && !r.archived);
  assert.ok(run, 'the demo data has a run with sessions');
  await win.getByRole('tab', { name: /All/ }).waitFor();
  assert.ok(await win.locator('.web-board').getByText(run.title, { exact: false }).first().isVisible(), 'the board lists the runs');
  await win.evaluate((id) => { location.hash = encodeURIComponent(id); }, run.id);
  const panel = win.getByRole('complementary');
  await panel.getByRole('heading', { name: 'Sessions' }).waitFor();
  await win.screenshot({ path: path.join(SHOTS, 'desktop-run.png') });
  assert.deepEqual(blocked, [], 'the app itself breaks no CSP rule');
  // A terminal session in a real pty (#58): the stub claude's prompt in xterm.js, a typed line echoed back, Stop.
  await win.getByRole('button', { name: 'Sessions' }).click();
  const live = win.getByRole('dialog', { name: 'Sessions' });
  await live.getByRole('combobox', { name: 'Repo' }).selectOption('acme/shop');
  await live.getByRole('button', { name: 'New terminal' }).click();
  const screenText = live.locator('.xterm-rows');
  // The banner's pid, once a terminal other than `not` shows it: the pane switches sessions after the start returns.
  const pidOn = async (not) => {
    for (let i = 0; i < 150; i++) {
      const m = ((await screenText.textContent()) ?? '').match(/stub\s+terminal\s+pid\s+(\d+)/); // xterm may draw spaces as U+00A0
      if (m && Number(m[1]) !== not) return Number(m[1]);
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no terminal banner');
  };
  const firstPid = await pidOn(0);
  await win.keyboard.type('hello');
  await win.keyboard.press('Enter');
  await screenText.getByText('you said: hello').waitFor();
  await win.screenshot({ path: path.join(SHOTS, 'desktop-terminal.png') });
  await live.getByRole('listitem').filter({ hasText: 'acme/shop' }).first().getByRole('button', { name: 'Stop' }).click();
  await live.getByText(/exited stopped/).first().waitFor();
  await live.getByRole('button', { name: 'New terminal' }).click(); // left running: quitting must stop it
  leftPid = await pidOn(firstPid);
  await live.getByRole('button', { name: 'Close' }).first().click(); // the sheet's own close: Escape would go to xterm
  await live.waitFor({ state: 'hidden' });

  // No Node in the page, nothing from another origin, no new windows, no navigation away.
  assert.deepEqual(await win.evaluate(() => [typeof window.process, typeof window.require, typeof window.module]), ['undefined', 'undefined', 'undefined']);
  // Run → Approve… belongs to main alone (local-first 5c): no preload, no IPC channel, no server route reaches it.
  // Electron's own channels are named one by one, so a new one fails here and gets looked at. _invokeHandlers is where
  // ipcMain.handle (and webContents.ipc.handle) keeps its channels: if Electron moves it, this fails rather than passing empty.
  const ELECTRON_OWN = ['error', 'IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN'];
  assert.deepEqual(await app.evaluate(({ Menu, ipcMain, BrowserWindow, session }, own) => {
    const run = Menu.getApplicationMenu().items.find((i) => i.label === 'Run');
    const w = BrowserWindow.getAllWindows()[0].webContents;
    const channels = (ipc) => ipc._invokeHandlers instanceof Map
      ? [...ipc.eventNames(), ...ipc._invokeHandlers.keys()].map(String).filter((n) => !own.includes(n)) : 'no _invokeHandlers Map';
    return [run?.submenu.items.map((i) => i.label), channels(ipcMain), channels(w.ipc), w.getLastWebPreferences().preload ?? null, session.defaultSession.getPreloads().length];
  }, ELECTRON_OWN), [['Approve…'], [], [], null, 0]);
  for (const method of ['GET', 'POST']) assert.equal((await fetch(`${origin}/api/approve`, { method, headers: { 'x-factory-token': t, origin, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })).status, 404);
  // A guarded rule write from the page (pipelines §5) reaches main's own dialog through guarded.request, one at a time.
  // The dialog is stubbed in main (no clicking a native box); Cancel writes nothing.
  await app.evaluate(({ dialog }) => {
    globalThis.e2eBoxes = []; globalThis.e2eShow = dialog.showMessageBox;
    dialog.showMessageBox = (...a) => new Promise((r) => { globalThis.e2eBoxes.push(a.at(-1).message); globalThis.e2eAnswer = r; });
  });
  const rule = async () => { const r = await fetch(`${origin}/api/onboard/rule`, { method: 'POST', headers: { 'x-factory-token': t, origin, 'content-type': 'application/json' }, body: JSON.stringify({ scope: 'acme/shop', key: 'steps.off', value: ['review.seo'], reason: 'e2e' }) }); return [r.status, await r.json()]; };
  const [asked, busy] = [await rule(), await rule()];
  assert.deepEqual([asked[0], asked[1].requested], [200, 'turning a pipeline step off']);
  assert.deepEqual([busy[0], busy[1].error], [400, 'a confirmation is already open in the desktop app: answer it, then ask again']);
  assert.deepEqual(await app.evaluate(() => { globalThis.e2eAnswer({ response: 0 }); return globalThis.e2eBoxes; }), ['Turn review steps off for acme/shop?']);
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = globalThis.e2eShow; });
  // The inbox (desktop): the waiting runs in a sheet; a GitHub Issues spec is refused before any dialog; a local one is shown in
  // main's box (stubbed: Approve), then the typed window, a real one, where the project must be typed; the record is decideSpec's.
  assert.equal(state.desktop, true);
  assert.ok(state.inbox.some((i) => i.run === LOCAL && i.approvable), 'the local spec is in the inbox, approvable');
  await win.getByRole('button', { name: /^Inbox \(\d+\)$/ }).click();
  const box = win.getByRole('dialog', { name: 'Inbox' });
  await box.locator(`[data-inbox-run="${LOCAL}"]`).getByRole('button', { name: 'Approve…' }).waitFor();
  await box.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((x) => x.finished))); // the sheet slid in
  await win.screenshot({ path: path.join(SHOTS, 'desktop-inbox.png') });
  await box.getByRole('button', { name: 'Close' }).first().click();
  const gh = state.inbox.find((i) => i.state === 'awaiting-approval' && !i.approvable);
  const spec = async (run, decision) => { const r = await fetch(`${origin}/api/inbox/spec`, { method: 'POST', headers: { 'x-factory-token': t, origin, 'content-type': 'application/json' }, body: JSON.stringify({ run, decision }) }); return [r.status, await r.json()]; };
  if (gh) assert.match((await spec(gh.run, 'approve'))[1].error, /comment on the issue/);
  await app.evaluate(({ dialog }) => { globalThis.e2eShow = dialog.showMessageBox; globalThis.e2eBoxes = []; dialog.showMessageBox = async (...a) => { globalThis.e2eBoxes.push(a.at(-1).title); return { response: 1 }; }; });
  const typed = app.waitForEvent('window');
  assert.deepEqual(await spec(LOCAL, 'approve'), [200, { requested: 'approve' }]);
  const tw = await typed;
  await tw.locator('#m').filter({ hasText: 'Type local/e2e to approve' }).waitFor();
  assert.deepEqual(await tw.evaluate(() => [typeof window.process, typeof window.require, location.protocol]), ['undefined', 'undefined', 'data:']);
  await tw.locator('#v').fill('local/e2e');
  const closed = tw.waitForEvent('close');
  await tw.locator('#ok').click();
  await closed;
  const decidedLocal = () => fs.readFileSync(path.join(env.FACTORY_DIR, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.run === LOCAL && e.status === 'decided');
  for (let i = 0; i < 50 && !decidedLocal().length; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(decidedLocal().map((e) => [e.stage, e.decision, e.channel]), [['spec', 'approve', 'desktop']]);
  assert.deepEqual(await app.evaluate(({ dialog }) => { dialog.showMessageBox = globalThis.e2eShow; return globalThis.e2eBoxes; }), ['Approve the spec']);
  if (process.platform === 'darwin') { // the watcher sees the decision: one fewer waiting run on the dock
    const badge = () => app.evaluate(({ app: a }) => a.getBadgeCount());
    for (let i = 0; i < 100 && await badge() !== state.inbox.length - 1; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await badge(), state.inbox.length - 1, 'the dock counts the waiting runs');
  }
  seenFile = path.join(await app.evaluate(({ app: a }) => a.getPath('userData')), `inbox-seen-${createHash('sha256').update(env.FACTORY_DIR).digest('hex').slice(0, 12)}.json`);
  assert.ok(fs.existsSync(seenFile), "the inbox's seen list, in the app's data dir");
  const skillsJson = path.join(env.FACTORY_DIR, 'skills.json');
  assert.ok(!(fs.existsSync(skillsJson) && fs.readFileSync(skillsJson, 'utf8').includes('steps.off')), 'Cancel wrote nothing');
  const other = origin.replace('127.0.0.1', 'localhost'); // the same server under another origin: only the request filter stops it
  assert.equal(await win.evaluate((u) => fetch(u, { mode: 'no-cors' }).then(() => 'loaded', () => 'blocked'), `${other}/`), 'blocked');
  assert.equal(await win.evaluate(() => window.open('http://example.invalid/')), null); // http: denied and not handed to the OS either
  assert.equal(app.windows().length, 1);
  const before = win.url();
  await win.evaluate(() => { location.href = 'http://example.invalid/'; });
  await win.waitForTimeout(500);
  assert.equal(win.url(), before, 'off-origin navigation is refused');
  // The CSP from the main: app.html's own scripts ran (the board is up), anything else is refused.
  assert.equal(await win.evaluate(() => new Promise((r) => { // an injected inline script: refused (Playwright's own evaluate is exempt)
    document.addEventListener('securitypolicyviolation', (e) => r(e.violatedDirective), { once: true });
    const x = document.createElement('script'); x.textContent = 'window.injected = 1'; document.body.append(x);
    setTimeout(() => r(window.injected ? 'ran' : 'silent'), 1000);
  })), 'script-src-elem');
  // The one permission it grants, for the Copy buttons. (Writes this string to the real clipboard.)
  await win.bringToFront();
  assert.equal(await win.evaluate(() => navigator.clipboard.writeText('software-factory e2e').then(() => 'ok', (e) => e.name)), 'ok');
  assert.equal(await win.evaluate(() => navigator.mediaDevices?.getUserMedia({ audio: true }).then(() => 'ok', (e) => e.name) ?? 'none'), 'NotAllowedError');
  // A second launch on the same profile hands over to this one and exits: one server per FACTORY_DIR.
  const second = spawn(app.process().spawnfile, ARGS, { cwd: APP, env, stdio: 'ignore' });
  const code = await Promise.race([new Promise((r) => second.on('exit', r)), new Promise((r) => setTimeout(() => r('still running'), 20_000))]);
  if (code === 'still running') second.kill();
  assert.equal(code, 0, 'the second instance quits');
  assert.equal(app.windows().length, 1);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
  if (seenFile) fs.rmSync(seenFile, { force: true }); // userData is the real app's (a fake HOME does not move it): leave nothing there
}
// Closing the window quit the app, and the server with it.
assert.equal(await fetch(`${origin}/`).then(() => 'up', () => 'down'), 'down');
// And the terminal left running went with it: that stub's own pid, given a moment to go.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
for (let i = 0; i < 50 && alive(leftPid); i++) await new Promise((r) => setTimeout(r, 100));
assert.ok(leftPid > 0 && !alive(leftPid), `the stub claude (pid ${leftPid}) outlives the app`);
console.log(`desktop e2e: ok (${SHOTS})`);
