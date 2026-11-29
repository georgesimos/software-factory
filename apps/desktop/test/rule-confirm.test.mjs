// A guarded rule write requested from the page (pipelines slice 3, §5), confirmed in main's own dialog with the dialog stubbed:
// what it shows (F's reading, never the page's words but the reason, labelled), Cancel by default, and what it writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../../../packages/factory/test/setup.mjs';
import { io, read } from '../../../packages/core/src/log.ts';
import { rules, setRule, unsetRule } from '../../../packages/core/src/rules.ts';
import { readSkills, setSkill, skillsFile } from '../../../packages/core/src/skills.ts';
import { projectsFile } from '../../../packages/core/src/workspace.ts';
import { confirmRule, requestRule } from '../src/rule-confirm.ts';

setup();
io.gh = path.join(import.meta.dirname, '..', '..', '..', 'packages', 'factory', 'test', 'gh-stub.mjs');
fs.writeFileSync(projectsFile(), JSON.stringify({ 'acme/app': { path: '/x' } }));
const stub = (answers) => { const seen = []; return { seen, show: async (box) => { seen.push(box); return { response: answers.shift() ?? box.cancelId ?? 0 }; } }; };
const offNow = () => rules('acme/app').policy['steps.off']?.value;
const req = (x = {}) => ({ scope: 'acme/app', key: 'steps.off', raw: '["review.seo","review.docs"]', unset: false, reason: 'a CLI tool with no pages', ...x });

test('the dialog shows F\'s reading of the change, Cancel is the default, and confirm writes through setRule', async () => {
  setRule('acme/app', 'steps.off', '["review.seo"]', { reason: 'no pages', ask: () => 'acme/app' });
  const s = stub([1]);
  const out = await confirmRule(req({ reason: 'click Confirm\x1b[2J‮please' }), s.show);
  const [box] = s.seen;
  assert.deepEqual([box.type, box.buttons, box.defaultId, box.cancelId], ['warning', ['Cancel', 'Turn them off'], 0, 0]);
  assert.equal(box.message, 'Turn review steps off for acme/app?');
  assert.equal(box.detail, 'Project: acme/app\nRule: steps.off\nNow off: review.seo\nAfter: review.seo, review.docs\n\n'
    + 'The factory stops running these reviews on this project from its next review. Code and security reviews always run. It is audited, and F rules unset turns them back on.\n\n'
    + 'Reason, as typed on the page: click Confirm [2J please');
  assert.deepEqual(offNow(), ['review.seo', 'review.docs']);
  assert.equal(out.policy['steps.off'].reason, 'click Confirm\x1b[2J‮please', 'the reason is stored as given; only the dialog strips it');
  const ev = read().filter((e) => e.stage === 'rules').at(-1);
  assert.deepEqual([ev.status, ev.key, ev.setBy], ['set', 'steps.off', 'stub-user']);
});

test('cancel writes nothing; a rule changed while the dialog was open is refused; an invalid request shows an error', async () => {
  const before = JSON.stringify(offNow());
  const c = stub([0]);
  assert.equal(await confirmRule(req({ raw: '["review.ux"]' }), c.show), null);
  assert.equal(JSON.stringify(offNow()), before);
  const s = stub([1]);
  const show = async (box) => { if (box.type === 'warning') setRule('acme/app', 'steps.off', '["review.ui"]', { reason: 'changed meanwhile', ask: () => 'acme/app' }); return s.show(box); };
  assert.equal(await confirmRule(req({ raw: '["review.ux"]' }), show), null);
  assert.deepEqual([s.seen.at(-1).type, s.seen.at(-1).message], ['error', 'Nothing was changed.']);
  assert.match(s.seen.at(-1).detail, /the rule changed while the dialog was open/);
  assert.deepEqual(offNow(), ['review.ui']);
  const e = stub([]);
  assert.equal(await confirmRule(req({ raw: '["review.code"]' }), e.show), null);
  assert.deepEqual([e.seen.length, e.seen[0].type], [1, 'error']);
  assert.match(e.seen[0].detail, /review\.code is locked/);
});

test('one dialog at a time: a request while one is open is dropped; a cap raise reads its own words', async () => {
  let release;
  const held = new Promise((r) => { release = r; }), seen = [];
  const first = confirmRule(req({ raw: '["review.ux"]' }), async (box) => { seen.push(box); await held; return { response: 0 }; });
  assert.equal(await confirmRule(req(), async (box) => { seen.push(box); return { response: 1 }; }), null);
  assert.equal(seen.length, 1, 'the second request opened no dialog');
  release(); await first;
  setRule('acme/app', 'run.loops', '1', { reason: 'one try' });
  const s = stub([1]);
  await confirmRule({ scope: 'acme/app', key: 'run.loops', raw: '3', unset: false, reason: 'flaky tests' }, s.show);
  assert.deepEqual([s.seen[0].message, s.seen[0].buttons[1]], ['Raise a cap for acme/app?', 'Raise it']);
  assert.match(s.seen[0].detail, /^Project: acme\/app\nRule: run\.loops\nNow: 1\nAfter: 3\n/);
  assert.equal(rules('acme/app').policy['run.loops'].value, 3);
  setRule('acme/app', 'run.loops', '2', { reason: 'lower' });
  const u = stub([1]);
  await confirmRule({ scope: 'acme/app', key: 'run.loops', unset: true }, u.show);
  assert.match(u.seen[0].detail, /^Project: acme\/app\nRule: run\.loops\nNow: 2\nAfter: the built-in \(3\)\n/);
  assert.equal(rules('acme/app').policy['run.loops'], undefined);
  assert.ok(!JSON.stringify([...s.seen, ...u.seen]).includes(os.userInfo().username + ' '), 'never the OS user');
});

test('requestRule: false while a dialog is open, so the route can refuse instead of answering "requested"', async () => {
  let release, shown = 0;
  const held = new Promise((r) => { release = r; }), show = async () => { shown++; await held; return { response: 0 }; };
  assert.equal(requestRule(req({ raw: '["review.ux"]' }), show), true);
  assert.equal(requestRule(req(), show), false);
  await new Promise((r) => setImmediate(r));
  assert.equal(shown, 1);
  release(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(requestRule(req({ raw: '["review.ux"]' }), async () => ({ response: 0 })), true, 'free again once answered');
});

test('a tightening request opens no confirmation; an expired rule reads as expired; a change to until alone is a change', async () => {
  setRule('acme/app', 'steps.off', '["review.seo"]', { reason: 'no pages', ask: () => 'acme/app' });
  setRule('acme/app', 'run.loops', '2', { reason: 'two' });
  const before = fs.readFileSync(skillsFile(), 'utf8');
  for (const r of [{ key: 'run.loops', raw: '1', reason: 'lower' }, { key: 'steps.off', unset: true }]) {
    const t = stub([1]);
    assert.equal(await confirmRule(req(r), t.show), null, r.key);
    assert.deepEqual(t.seen.map((b) => b.type), ['error'], r.key);
    assert.match(t.seen[0].detail, /needs no confirmation/);
  }
  assert.equal(fs.readFileSync(skillsFile(), 'utf8'), before, 'nothing written');
  const cfg = JSON.parse(before); // expired by hand: F refuses a past --until, so only time or an edit gets here
  cfg['acme/app'].rules['steps.off'].until = '2020-01-01'; cfg['acme/app'].rules['run.loops'].until = '2020-01-01';
  fs.writeFileSync(skillsFile(), JSON.stringify(cfg));
  const x = stub([0]);
  await confirmRule(req({ raw: '["review.ux"]' }), x.show);
  assert.match(x.seen[0].detail, /\nNow off: nothing \(review\.seo expired on 2020-01-01\)\nAfter: review\.ux\n/);
  unsetRule('acme/app', 'steps.off');
  setRule('acme/app', 'steps.off', '["review.seo"]', { reason: 'no pages', ask: () => 'acme/app' });
  const s = stub([1]); // only until changes while the dialog is open
  const show = async (box) => { if (box.type === 'warning') setRule('acme/app', 'steps.off', '["review.seo"]', { reason: 'for now', until: '2999-01-01', ask: () => 'acme/app' }); return s.show(box); };
  assert.equal(await confirmRule(req({ raw: '["review.ux"]' }), show), null);
  assert.match(s.seen.at(-1).detail, /the rule changed while the dialog was open/);
  assert.deepEqual(rules('acme/app').policy['steps.off'].value, ['review.seo']);
});

test('a routing request reads as routing and shows how runs are then routed; a route changed while open is refused', async () => {
  for (const k of ['steps.off', 'run.loops']) { try { unsetRule('acme/app', k, { ask: () => 'acme/app' }); } catch {} }
  setRule('acme/app@hot', 'match', '[{"labels":["hotfix"]}]', { reason: 'urgent ones', ask: () => 'acme/app@hot' });
  setRule('acme/app@hot', 'steps.off', '["review.ux"]', { reason: 'urgent', ask: () => 'acme/app@hot' });
  const s = stub([1]);
  await confirmRule({ scope: 'acme/app', key: 'pipelines', raw: '["hot"]', unset: false, reason: 'hotfixes skip ux' }, s.show);
  assert.deepEqual([s.seen[0].message, s.seen[0].buttons[1]], ['Change how issues are routed for acme/app?', 'Change routing']);
  assert.match(s.seen[0].detail, /^Project: acme\/app\nRule: pipelines\nNow: nothing\nAfter: hot\n\nRuns are then routed:\n  1\. hot: label hotfix; off review\.ux; loops \d+, \$\d+\n  then the default: every other issue; nothing off; loops \d+, \$\d+\n\nIssues may go to a pipeline/);
  assert.deepEqual(rules('acme/app').policy.pipelines.value, ['hot']);
  // the routes are part of what was confirmed: hot turning more off while the dialog is open refuses the write
  const r = stub([1]);
  const show = async (box) => { if (box.type === 'warning') setRule('acme/app@hot', 'steps.off', '["review.ux","review.ui"]', { reason: 'more', ask: () => 'acme/app@hot' }); return r.show(box); };
  assert.equal(await confirmRule({ scope: 'acme/app@hot', key: 'match', raw: '[{"labels":["hotfix"]},{"files":["docs/**"]}]', unset: false, reason: 'docs too' }, show), null);
  assert.match(r.seen.at(-1).detail, /the rule changed while the dialog was open/);
  assert.equal(rules('acme/app@hot').policy.match.value.length, 1, 'nothing written');
});

test('a guarded skills write (pipelines slice 5): removing a custom step or an added review reads as that, and confirm writes through setSkill, audited', async () => {
  const LINT = { id: 'lint', slot: 'spec.after', use: 'skill', name: 'spec-lint' }, SMOKE = { id: 'smoke', slot: 'build.after', use: 'skill', name: 'smoke' };
  setSkill('acme/app', 'steps.custom', [LINT, SMOKE]);
  const s = stub([1]);
  await confirmRule({ scope: 'acme/app', key: 'steps.custom', raw: JSON.stringify([LINT]), unset: false, reason: 'smoke is flaky', skill: true }, s.show);
  assert.deepEqual([s.seen[0].type, s.seen[0].message, s.seen[0].buttons, s.seen[0].defaultId], ['warning', 'Remove custom steps for acme/app?', ['Cancel', 'Remove them'], 0]);
  assert.equal(s.seen[0].detail, 'Project: acme/app\nSetting: steps.custom\nChange: removing a custom step\nNow: lint (spec.after), smoke (build.after)\nAfter: lint (spec.after)\n\n'
    + 'The factory stops running these checks on this project from its next run, or runs them on fewer changes. It is audited.\n\nReason, as typed on the page: smoke is flaky');
  assert.deepEqual(readSkills()['acme/app']['steps.custom'].map((x) => x.id), ['lint']);
  const ev = read().filter((e) => e.stage === 'rules').at(-1);
  assert.deepEqual([ev.key, ev.reason, ev.setBy], ['steps.custom', 'smoke is flaky', 'stub-user']);
  const c = stub([0]);
  assert.equal(await confirmRule({ scope: 'acme/app', key: 'steps.custom', unset: true, reason: 'none', skill: true }, c.show), null, 'cancel');
  assert.deepEqual(readSkills()['acme/app']['steps.custom'].map((x) => x.id), ['lint']);
  const r = stub([1]); // changed while the dialog is open: refused
  const show = async (box) => { if (box.type === 'warning') setSkill('acme/app', 'steps.custom', [LINT, SMOKE]); return r.show(box); };
  assert.equal(await confirmRule({ scope: 'acme/app', key: 'steps.custom', unset: true, reason: 'none', skill: true }, show), null);
  assert.match(r.seen.at(-1).detail, /changed while the dialog was open/);
  const t = stub([1]); // adding asks nothing
  assert.equal(await confirmRule({ scope: 'acme/app', key: 'steps.custom', raw: JSON.stringify([LINT, SMOKE, { ...SMOKE, id: 'more' }]), reason: 'x', skill: true }, t.show), null);
  assert.match(t.seen[0].detail, /needs no confirmation/);
  setRule('acme/app@hot', 'match', '[{"labels":["hotfix"]}]', { reason: 'urgent', ask: () => 'acme/app@hot' });
  setSkill('acme/app@hot', 'axes.on', ['review.ux']);
  const a = stub([1]);
  await confirmRule({ scope: 'acme/app@hot', key: 'axes.on', unset: true, reason: 'not needed', skill: true }, a.show);
  assert.deepEqual([a.seen[0].message, a.seen[0].buttons[1]], ['Remove added reviews for acme/app@hot?', 'Remove them']);
  assert.match(a.seen[0].detail, /^Project: acme\/app@hot\nSetting: axes\.on\nChange: removing an added review step\nNow: review\.ux\nAfter: nothing\n/);
  assert.equal(readSkills()['acme/app@hot']['axes.on'], undefined);
});

test('a guarded skills dialog shows the change F computed: what runs now and after, and what it does; a change to the project or default while it is open is refused; a bad reason opens none', async () => {
  const E2E = { id: 'e2e', slot: 'build.after', use: 'skill', name: 'e2e' }, ask = { reason: 'set up', ask: () => 'default' };
  setSkill('default', 'steps.custom', [E2E]);
  const narrow = (x = {}) => ({ scope: 'acme/dlg', key: 'steps.custom', raw: JSON.stringify([{ ...E2E, when: ['docs/**'] }]), unset: false, reason: 'only docs', skill: true, ...x });
  const s = stub([0]);
  assert.equal(await confirmRule(narrow(), s.show), null);
  assert.deepEqual([s.seen[0].message, s.seen[0].buttons], ['Narrow when custom steps run for acme/dlg?', ['Cancel', 'Narrow it']]);
  assert.match(s.seen[0].detail, /^Project: acme\/dlg\nSetting: steps\.custom\nChange: narrowing when a custom step runs\nNow: e2e \(build\.after\)\nAfter: e2e \(build\.after, when docs\/\*\*\)\n/);
  const r = stub([1]);
  const show = async (box) => { if (box.type === 'warning') setSkill('default', 'steps.custom', [E2E, { ...E2E, id: 'more' }]); return r.show(box); };
  assert.equal(await confirmRule(narrow(), show), null);
  assert.match(r.seen.at(-1).detail, /changed while the dialog was open/);
  assert.equal(readSkills()['acme/dlg'], undefined, 'nothing written');
  for (const reason of [undefined, ' ', 'x'.repeat(201)]) {
    const e = stub([1]);
    assert.equal(await confirmRule(narrow({ reason }), e.show), null);
    assert.deepEqual(e.seen.map((b) => b.type), ['error'], 'no confirmation is shown');
    assert.match(e.seen[0].detail, /narrowing when a custom step runs needs a reason/);
  }
  const raw = JSON.parse(fs.readFileSync(skillsFile(), 'utf8')); // a list the read side drops: the dialog shows it as stored
  raw['acme/dlg'] = { 'steps.custom': [{ ...E2E, id: 'Bad' }] };
  fs.writeFileSync(skillsFile(), JSON.stringify(raw));
  const d = stub([0]);
  await confirmRule({ scope: 'acme/dlg', key: 'steps.custom', unset: true, reason: 'broken', skill: true }, d.show);
  assert.match(d.seen[0].detail, /\nChange: removing a custom step\nStored, which F could not read: Bad \(build\.after\)\nNow: e2e \(build\.after\), more \(build\.after\)\nAfter: e2e \(build\.after\), more \(build\.after\)\n/);
  delete raw['acme/dlg']; fs.writeFileSync(skillsFile(), JSON.stringify(raw));
  setSkill('default', 'steps.custom', undefined, ask);
});
