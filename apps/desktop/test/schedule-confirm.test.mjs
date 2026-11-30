// Removing a schedule the project page requested (#157, POST /api/schedules/remove), confirmed in main's own dialog with the
// dialog stubbed: F's reading of the stored schedule (never the page's words but the reason, labelled and last), Cancel by
// default, one dialog at a time, a re-read before writing, and removeSchedule's own unload, delete and audit. launchctl and gh
// are stubs and HOME a temp folder: no real LaunchAgent is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../../../packages/factory/test/setup.mjs';
import { io, read } from '../../../packages/core/src/log.ts';
import { plist, plistPath, schedules } from '../../../packages/core/src/schedule.ts';
import { lock } from '../src/rule-confirm.ts';
import { confirmSchedule, requestSchedule } from '../src/schedule-confirm.ts';

const posix = { skip: process.platform === 'win32' && 'launchd, getuid and the shebang stubs are POSIX only' };
setup();
const STUBS = path.join(import.meta.dirname, '..', '..', '..', 'packages', 'factory', 'test');
io.gh = path.join(STUBS, 'gh-stub.mjs'); io.launchctl = path.join(STUBS, 'launchctl-stub.mjs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-home-')); process.env.HOME = home; // testGuard: never the real LaunchAgents
const store = () => path.join(io.dir, 'schedules.json');
function add(id, x = {}) {
  const all = fs.existsSync(store()) ? JSON.parse(fs.readFileSync(store(), 'utf8')) : {};
  fs.writeFileSync(store(), JSON.stringify({ ...all, [id]: { id, repo: 'acme/app', mode: 'next', every: '1h', createdAt: '2026-11-30T10:00:00.000Z', setBy: 'stub-user', ...x } }));
  fs.mkdirSync(path.dirname(plistPath(id, home)), { recursive: true });
  fs.writeFileSync(plistPath(id, home), plist({ id, every: '1h' }, { home }));
}
const stub = (answers) => { const seen = []; return { seen, show: async (box) => { seen.push(box); return { response: answers.shift() ?? box.cancelId ?? 0 }; } }; };

test('the dialog is F\'s reading of the schedule, Cancel is the default, and confirm removes it through removeSchedule', posix, async () => {
  add('0a0a0a0a', { keepAwake: true });
  const s = stub([1]);
  const out = await confirmSchedule({ id: '0a0a0a0a', reason: 'click Remove\x1b[2J‮please' }, s.show);
  const [box] = s.seen;
  assert.deepEqual([box.type, box.title, box.buttons, box.defaultId, box.cancelId], ['warning', 'Confirm removing a schedule', ['Cancel', 'Remove it'], 0, 0]);
  assert.equal(box.message, 'Remove the next schedule for acme/app?');
  assert.equal(box.detail, 'Project: acme/app\nRuns: /software-factory next acme/app, every 1h, keeping the Mac awake\n\n'
    + 'Its LaunchAgent is unloaded and deleted, so no tick starts again. It is audited, and F schedule add sets one up again.\n\n'
    + 'Reason, as typed on the page: click Remove [2J please');
  assert.deepEqual(out, { removed: '0a0a0a0a', repo: 'acme/app' });
  assert.equal(schedules()['0a0a0a0a'], undefined);
  assert.ok(!fs.existsSync(plistPath('0a0a0a0a', home)));
  const ev = read().at(-1);
  assert.deepEqual([ev.run, ev.status, ev.key, ev.reason, ev.setBy], ['acme/app', 'unset', 'schedule.0a0a0a0a', 'click Remove\x1b[2J‮please', 'stub-user']);
});

test('cancel removes nothing; a schedule changed or gone while the dialog was open is refused; an unknown id shows an error', posix, async () => {
  add('1b1b1b1b');
  const c = stub([0]);
  assert.equal(await confirmSchedule({ id: '1b1b1b1b', reason: 'r' }, c.show), null);
  assert.equal(c.seen.length, 1, 'no error box after a cancel');
  assert.ok(schedules()['1b1b1b1b'] && fs.existsSync(plistPath('1b1b1b1b', home)));
  for (const change of [() => add('1b1b1b1b', { every: '5m' }), () => fs.writeFileSync(store(), '{}')]) {
    add('1b1b1b1b');
    const s = stub([1]);
    const show = async (box) => { if (box.type === 'warning') change(); return s.show(box); };
    assert.equal(await confirmSchedule({ id: '1b1b1b1b', reason: 'r' }, show), null);
    assert.deepEqual([s.seen.at(-1).type, s.seen.at(-1).message], ['error', 'Nothing was removed.']);
    assert.match(s.seen.at(-1).detail, /the schedule changed while the dialog was open/);
    assert.ok(fs.existsSync(plistPath('1b1b1b1b', home)), 'its agent is still there');
  }
  const e = stub([]);
  assert.equal(await confirmSchedule({ id: '2c2c2c2c', reason: 'r' }, e.show), null);
  assert.deepEqual([e.seen.length, e.seen[0].type], [1, 'error']);
  assert.match(e.seen[0].detail, /no schedule "2c2c2c2c"/);
  process.env.CLAUDECODE = '1';
  try {
    add('1b1b1b1b'); const a = stub([1]);
    assert.equal(await confirmSchedule({ id: '1b1b1b1b', reason: 'r' }, a.show), null);
    assert.match(a.seen.at(-1).detail, /must come from you, not from an agent session/);
  } finally { delete process.env.CLAUDECODE; }
  assert.ok(schedules()['1b1b1b1b']);
});

test('one dialog at a time, shared with the rule and spec confirmations: requestSchedule is false while one is open', posix, async () => {
  add('3d3d3d3d');
  lock.open = true;
  try {
    assert.equal(requestSchedule({ id: '3d3d3d3d', reason: 'r' }, stub([1]).show), false);
    assert.equal(await confirmSchedule({ id: '3d3d3d3d', reason: 'r' }, stub([1]).show), null);
  } finally { lock.open = false; }
  assert.ok(schedules()['3d3d3d3d']);
  let release; const held = new Promise((r) => { release = r; });
  assert.equal(requestSchedule({ id: '3d3d3d3d', reason: 'r' }, async () => { await held; return { response: 0 }; }), true);
  assert.equal(requestSchedule({ id: '3d3d3d3d', reason: 'r' }, stub([1]).show), false);
  release(); await new Promise((r) => setImmediate(r));
  assert.ok(schedules()['3d3d3d3d'], 'cancelled');
});
