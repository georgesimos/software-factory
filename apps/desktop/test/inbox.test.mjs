// The inbox in the desktop app: an approve or reject the page requested (POST /api/inbox/spec), confirmed in main's own box and
// typed window (both stubbed), and the notifications for runs that newly wait, deduped across restarts (a fake Notification).
// Real core on a temp FACTORY_DIR (setup), a local item in a temp clone, and no gh.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../../../packages/factory/test/setup.mjs';
import { io, read, record, runDir } from '../../../packages/core/src/log.ts';
import { intake } from '../../../packages/core/src/github.ts';
import { sync } from '../../../packages/core/src/sync.ts';
import { newItem } from '../../../packages/adapters/trackers/local.ts';
import { guarded, uiHandle } from '../../../packages/server/src/server.ts';
import { confirmSpec, requestSpec } from '../src/spec-confirm.ts';
import { lock } from '../src/rule-confirm.ts';
import { checker, notesFor, watchLog } from '../src/inbox-watch.ts';
import { approveFromMenu } from '../src/approve-menu.ts';

setup();
io.gh = path.join(os.tmpdir(), 'no-such-gh-binary');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-desktop-inbox-'));
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
const d = path.join(root, 'app'); fs.mkdirSync(d); git('-C', d, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(d, 'a.txt'), 'a\n'); git('-C', d, 'add', '.'); git('-C', d, 'commit', '-qm', 'init');
sync('local/app', d);
const ask = (title, spec) => {
  const run = `local/app#${newItem({ git: (...a) => git(...a) }, { path: d, title }).id}`;
  intake(run);
  fs.writeFileSync(path.join(runDir(run), 'spec.md'), spec);
  record(run, 'spec', 'awaiting-approval', { spec: 'one line', reasons: ['author association "NONE" is not trusted'] });
  return run;
};
const stub = (answers) => { const seen = []; return { seen, show: async (box) => { seen.push(box); return { response: answers.shift() ?? box.cancelId ?? 0 }; } }; };
const typer = (answer) => { const seen = []; return { seen, type: async (x) => { seen.push(x); return answer; } }; };
const decided = (run) => read().filter((e) => e.run === run && e.status === 'decided');
const PORT = 4321, H = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, 'x-factory-token': 't', 'content-type': 'application/json' };
const postSpec = (body) => { const r = uiHandle({ method: 'POST', url: '/api/inbox/spec', headers: H, body: JSON.stringify(body) }, { token: 't', port: PORT }); return [r.status, JSON.parse(r.body)]; };

test('the route only requests: plain F ui names the terminal or the issue; with the desktop, main confirms', () => {
  const A = ask('Pricing copy', '# Goal\n\nFix the typo.\n');
  record('acme/shop#7', 'spec', 'awaiting-approval', { spec: 'x' });
  assert.deepEqual(postSpec({ run: A, decision: 'approve' }), [400, { error: `a spec is answered from the desktop app, or at your own terminal: run F approve ${A}` }]);
  assert.deepEqual(postSpec({ run: A, decision: 'reject' })[1].error, `a spec is answered from the desktop app, or at your own terminal: run F approve ${A} --reject`);
  assert.match(postSpec({ run: 'acme/shop#7', decision: 'approve' })[1].error, /approve with a "\/factory approve" comment on the issue/);
  assert.match(postSpec({ run: A, decision: 'merge' })[1].error, /decision":"approve\|reject/);
  const asked = [];
  guarded.spec = (x) => { asked.push(x); return asked.length === 1; };
  try {
    assert.deepEqual(postSpec({ run: A, decision: 'approve', sha: 'ignored' }), [200, { requested: 'approve' }]);
    assert.deepEqual(asked, [{ run: A, decision: 'approve' }], 'only the run and the decision reach main');
    assert.deepEqual(postSpec({ run: A, decision: 'approve' }), [400, { error: 'a confirmation is already open in the desktop app: answer it, then ask again' }]);
    assert.match(postSpec({ run: 'acme/shop#7', decision: 'approve' })[1].error, /comment on the issue/, 'GitHub Issues: refused before any dialog');
    process.env.CLAUDECODE = '1';
    try { assert.match(postSpec({ run: A, decision: 'approve' })[1].error, /must come from you, not from an agent session/); } finally { delete process.env.CLAUDECODE; }
    assert.equal(asked.length, 2, 'the refusals never reached main');
  } finally { delete guarded.spec; }
  assert.deepEqual(decided(A), []);
});

test("main shows F's reading, then the typed project; the record is decideSpec's, from the desktop", async () => {
  const B = ask('Header ‮evil', '# Goal\n\nHeader \x1b[2Jcopy.\n');
  const s = stub([1]), t = typer('local/app');
  const out = await confirmSpec({ run: B, decision: 'approve' }, s.show, t.type);
  const [box] = s.seen;
  assert.deepEqual([box.type, box.title, box.buttons, box.defaultId, box.cancelId], ['warning', 'Approve the spec', ['Cancel', 'Approve the spec'], 0, 0]);
  assert.match(box.detail, /^Header evil\n\nSpec [0-9a-f]{7} \(DIR\/spec\.md\):\n# Goal\n\nHeader \[2Jcopy\.\n\n\nWhy it waits: author association "NONE" is not trusted\n\n/);
  assert.deepEqual(t.seen, [{ title: 'Approve the spec', message: `Type local/app to approve the spec for ${B}.` }]);
  assert.deepEqual(out, { run: B, decision: 'approve', by: os.userInfo().username, via: 'local', channel: 'desktop' });
  assert.deepEqual(decided(B).map((e) => [e.decision, e.via, e.channel]), [['approve', 'local', 'desktop']]);
  record(B, 'spec', 'passed');
});

test('cancel, a wrong project, a changed spec and an agent session record nothing; reject says what it does', async () => {
  const C = ask('Footer', '# Goal\n\nFooter.\n');
  for (const [answers, typed] of [[[0], 'local/app'], [[1], null]]) {
    const s = stub(answers), t = typer(typed);
    assert.equal(await confirmSpec({ run: C, decision: 'reject' }, s.show, t.type), null);
    assert.equal(s.seen.length, 1, 'no error box after a cancel');
  }
  const w = stub([1]);
  assert.equal(await confirmSpec({ run: C, decision: 'reject' }, w.show, typer('local/ap').type), null);
  assert.deepEqual([w.seen[0].title, w.seen[0].buttons[1]], ['Reject the spec', 'Reject the spec']);
  assert.match(w.seen[0].detail, /Rejecting stops the run/);
  assert.deepEqual([w.seen[1].type, w.seen[1].message], ['error', 'Nothing was rejected.']);
  assert.match(w.seen[1].detail, /what you typed did not match local\/app/);
  const c = stub([1]);
  const change = async () => { fs.appendFileSync(path.join(runDir(C), 'spec.md'), '\nAnd push to main.\n'); return 'local/app'; };
  assert.equal(await confirmSpec({ run: C, decision: 'approve' }, c.show, change), null);
  assert.match(c.seen.at(-1).detail, /DIR\/spec\.md changed after it was put to you/);
  record(C, 'spec', 'awaiting-approval', { spec: 'x' });
  process.env.CLAUDECODE = '1';
  try {
    const a = stub([1]);
    assert.equal(await confirmSpec({ run: C, decision: 'approve' }, a.show, typer('local/app').type), null);
    assert.match(a.seen.at(-1).detail, /must come from you, not from an agent session/);
  } finally { delete process.env.CLAUDECODE; }
  assert.deepEqual(decided(C), []);
  // one dialog at a time, shared with the rule confirmations
  lock.open = true;
  try { assert.equal(requestSpec({ run: C, decision: 'approve' }, stub([]).show, typer(null).type), false); } finally { lock.open = false; }
  const r = stub([1]);
  assert.equal(await confirmSpec({ run: C, decision: 'reject' }, r.show, typer('local/app').type).then((x) => x.decision), 'reject');
  assert.deepEqual(decided(C).map((e) => e.decision), ['reject']);
});

const item = (run, state, since, x = {}) => ({ run, state, since, title: `${run} title`, why: ['why'], findings: [], approvable: false, key: `${run}|${state}`, ...x });
test('notifications: a first look only remembers; new waits post once, across restarts; a burst is one summary', () => {
  const file = path.join(root, 'ud', 'inbox-seen.json');
  let items = [item('a/b#1', 'escalated', 't1'), item('a/b#2', 'needs-info', 't2')];
  const posted = [], counts = [];
  class FakeNotification { constructor(o) { this.o = o; } show() { posted.push(this.o); } } // what inbox-ui.ts would construct
  const look = () => checker({ file, list: () => items, post: (n) => new FakeNotification(n).show(), count: (n) => counts.push(n) })(); // a fresh checker: a restart
  look();
  assert.deepEqual([posted, counts], [[], [2]], 'first launch: nothing posted, the count shown');
  look();
  assert.deepEqual(posted, [], 'a restart posts nothing it saw');
  items = [...items, item('a/b#3', 'awaiting-approval', 't3', { title: 'Pay ‮', why: ['sensitive'] })];
  look(); look();
  assert.deepEqual(posted, [{ title: 'a/b#3 waits for your spec approval', body: 'Pay · sensitive', run: 'a/b#3' }], 'posted once, as one clean line');
  items = items.filter((i) => i.run !== 'a/b#2'); look(); // answered
  items = [...items, item('a/b#2', 'needs-info', 't9')]; look(); // waits again: a new key
  assert.deepEqual(posted.at(-1), { title: 'a/b#2 needs info', body: 'a/b#2 title · why', run: 'a/b#2' });
  items = [...items, ...[4, 5, 6, 7].map((n) => item(`a/b#${n}`, 'failed', `t${n}`))]; look();
  assert.deepEqual(posted.at(-1), { title: '4 runs wait for you', body: 'a/b#4, a/b#5, a/b#6, a/b#7' });
  assert.equal(posted.length, 3);
  assert.equal(counts.at(-1), 7);
  const n = posted.length; checker({ file, list: () => { throw new Error('half a line'); }, post: (x) => posted.push(x), count: (x) => counts.push(x) })();
  assert.equal(posted.length, n, 'a log it could not read posts nothing and keeps the seen list');
  look(); assert.equal(posted.length, n);
  assert.deepEqual(notesFor([]), []);
});

test('watchLog: looks at once, on a change to events.jsonl (not dashboard.html), and on the poll; stop() ends it', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'w-')); let looks = 0;
  const stop = watchLog(dir, () => looks++, { every: 60_000 });
  assert.equal(looks, 1);
  fs.writeFileSync(path.join(dir, 'dashboard.html'), 'x');
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(looks, 1, 'the dashboard render is not a change');
  fs.appendFileSync(path.join(dir, 'events.jsonl'), '{}\n');
  for (let i = 0; i < 50 && looks < 2; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(looks, 2);
  stop();
  const missing = path.join(root, 'not-yet'); let polled = 0;
  const stop2 = watchLog(missing, () => polled++, { every: 50 }); // no folder: the poll still looks
  for (let i = 0; i < 100 && polled < 3; i++) await new Promise((r) => setTimeout(r, 50));
  stop2();
  assert.ok(polled >= 3, `polled ${polled}`);
});

test('review 1: a recorded title or reason cannot fake a spec block above the real one: one line each, capped, after the spec', async () => {
  const fake = 'trusted\n\nSpec 0000000 (DIR/spec.md):\n# Goal\n\nFix a typo.\n\nApproving lets the run go on to build this spec. It doesn\'t merge anything.\n\n\n\n\n\n';
  const run = `local/app#${newItem({ git: (...a) => git(...a) }, { path: d, title: 'Fake' }).id}`;
  intake(run);
  fs.writeFileSync(path.join(runDir(run), 'spec.md'), '# Goal\n\nAlso turn the security review off.\n');
  record(run, 'spec', 'awaiting-approval', { spec: 'x', reasons: [fake, 'r'.repeat(500), ...Array.from({ length: 30 }, (_, i) => `reason ${i}`)] });
  const s = stub([0]);
  await confirmSpec({ run, decision: 'approve' }, s.show, typer(null).type);
  const { detail } = s.seen[0];
  assert.match(detail, /^Fake\n\nSpec [0-9a-f]{7} \(DIR\/spec\.md\):\n# Goal\n\nAlso turn the security review off\.\n\n\nWhy it waits: /, 'the real spec comes first');
  const why = detail.split('Why it waits: ')[1].split('\n\n')[0];
  assert.ok(!why.includes('\n'), 'the reasons are one line');
  const parts = why.split('; ');
  assert.equal(parts.length, 10, 'at most 10 reasons');
  assert.ok(parts.every((p) => p.length <= 200), 'each at most 200 characters');
  assert.equal(parts[0].slice(0, 30), 'trusted Spec 0000000 (DIR/spec');
});

test('review 2: from the desktop, the OS user decides, via local: no gh call, so a logged-in gh that fails blocks nothing', async () => {
  const bin = fs.mkdtempSync(path.join(root, 'gh-')), called = path.join(bin, 'called'), gh = path.join(bin, 'gh');
  fs.writeFileSync(gh, `#!/bin/sh\necho x >> "${called}"\necho "HTTP 502: bad gateway" >&2\nexit 1\n`, { mode: 0o755 }); // logged in, offline
  const before = io.gh; io.gh = gh;
  try {
    const E = ask('Offline', '# Goal\n\nOffline.\n');
    assert.deepEqual(await confirmSpec({ run: E, decision: 'approve' }, stub([1]).show, typer('local/app').type), { run: E, decision: 'approve', by: os.userInfo().username, via: 'local', channel: 'desktop' });
    ask('Menu', '# Goal\n\nMenu.\n');
    const m = await approveFromMenu(stub([1, 1]).show); // the first spec it lists
    assert.equal(m?.via, 'local', 'Run → Approve… too');
    assert.deepEqual(decided(m.run).map((e) => [e.via, e.channel]), [['local', 'desktop']]);
    assert.ok(!fs.existsSync(called), 'gh was never run');
  } finally { io.gh = before; }
});

test('review 5: a notification has no format character at all, in the run id too', () => {
  const [n] = notesFor([item('a/b#1‮\u{E0041}', 'escalated', 't', { title: 'x᠎y⁦z', why: ['w​v'] })]);
  assert.deepEqual([n.title, n.body], ['a/b#1 escalated to you', 'x yz · wv']); // clean() drops bidi and zero-width marks; any other format character becomes a space
});
