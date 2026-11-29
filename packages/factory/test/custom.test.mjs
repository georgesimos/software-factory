// Pipelines slice 5 (docs/plans/pipelines.md §3-§5, §7.1, §7.3-§7.4): custom steps at spec.after and build.after, a pipeline's
// added review steps (axes.on and its own axes.extra), one id namespace across a project and its pipelines, the guarded
// removals, F steps and F step, the refusals before build and review, the gate's loop-backs by slot and decide's escalations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { HERE } from '../factory.mjs';
import { io, read, record } from '../../core/src/log.ts';
import { loosens, rules, setRule, unsetRule } from '../../core/src/rules.ts';
import { readSkills, setSkill, skillChange, skills, skillsFile } from '../../core/src/skills.ts';
import { projects, projectsFile } from '../../core/src/workspace.ts';
import { setup } from './setup.mjs';
import { artifact, guarded, uiHandle } from '../../server/src/server.ts';
import os from 'node:os';

setup();
const STUB = path.join(HERE, 'test', 'gh-stub.mjs');
io.gh = STUB;
fs.writeFileSync(projectsFile(), JSON.stringify({ ...projects(), 'acme/cs': { path: '/x' } }));
const asAgent = (fn) => { process.env.CLAUDECODE = '1'; try { return fn(); } finally { delete process.env.CLAUDECODE; } };
const yes = (scope) => () => scope; // the scope's name, typed at the terminal
const no = () => { throw new Error('asked at the terminal'); }; // a write that must not ask
const F = (args, env = {}, input) => execFileSync(process.execPath, [path.join(HERE, 'factory.mjs'), ...args], { encoding: 'utf8', stdio: 'pipe', input, env: { ...process.env, FACTORY_DIR: io.dir, FACTORY_GH: STUB, ...env } });
const reset = () => { const cfg = readSkills(); for (const s of Object.keys(cfg)) if (s.startsWith('acme/cs') || s === 'default') delete cfg[s]; fs.writeFileSync(skillsFile(), JSON.stringify(cfg)); };
const LINT = { id: 'lint', slot: 'spec.after', use: 'skill', name: 'spec-lint' };
const E2E = { id: 'e2e', slot: 'build.after', use: 'brief', path: '/briefs/e2e.md', when: ['apps/web/**'] };
const SMOKE = { id: 'smoke', slot: 'build.after', use: 'skill', name: 'smoke' };
const A11Y = { axis: 'a11y', when: ['src/components/**'], use: 'skill', name: 'a11y-review' };
const hot = (id = 'hot', match = '[{"labels":["hotfix"]}]') => setRule(`acme/cs@${id}`, 'match', match, { reason: id, ask: yes(`acme/cs@${id}`) });

test('steps.custom: at most 10 steps, each a new lowercase id at spec.after or build.after with a runner that is not the default; when only at build.after', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT, E2E], { ask: no });
  assert.deepEqual(readSkills()['acme/cs']['steps.custom'].map((x) => x.id), ['lint', 'e2e']);
  const bad = (v, re) => assert.throws(() => setSkill('acme/cs', 'steps.custom', v, { ask: no }), re, JSON.stringify(v));
  bad({}, /must be an array of at most 10 custom steps/);
  bad(Array.from({ length: 11 }, (_, i) => ({ ...SMOKE, id: `s${i}` })), /at most 10/);
  bad([{ ...SMOKE, id: 'Smoke' }], /custom step id "Smoke" must be a new lowercase name/);
  for (const id of ['build', 'security', 'gate', 'merge', 'watch', 'review', 'postmerge']) bad([{ ...SMOKE, id }], new RegExp(`custom step id "${id}" must be a new lowercase name, not one of F's steps or axes`));
  bad([SMOKE, SMOKE], /custom step "smoke" is listed twice/);
  bad([{ ...SMOKE, slot: 'review' }], /slot must be spec\.after or build\.after/);
  bad([{ ...SMOKE, slot: 'before.spec' }], /slot must be spec\.after or build\.after/);
  bad([{ id: 'x', slot: 'build.after', use: 'default' }], /has no built-in brief/);
  bad([{ ...LINT, when: ['docs/**'] }], /when is for build\.after only/);
  bad([{ ...SMOKE, when: [] }], /when must be 1-20 globs/);
  bad([{ ...SMOKE, kind: 'check', run: 'pnpm lint' }], /unknown fields kind, run/); // the photographed doc's shell check: not a custom step
  bad([{ ...SMOKE, next: { failed: 'escalate' } }], /unknown fields next/); // no branching
  assert.throws(() => setSkill('acme/cs', 'axes.on', ['review.ux']), /axes\.on is a pipeline's/);
});

test('a pipeline holds build.after custom steps and its added review steps: axes.on and its own axes.extra; spec.after stays the project\'s', () => {
  reset();
  hot();
  setSkill('acme/cs@hot', 'steps.custom', [SMOKE], { ask: no });
  setSkill('acme/cs@hot', 'axes.on', ['review.ux', 'review.ui'], { ask: no });
  setSkill('acme/cs@hot', 'axes.extra', [A11Y], { ask: no });
  const s = readSkills()['acme/cs@hot'];
  assert.deepEqual([s['steps.custom'][0].id, s['axes.on'], s['axes.extra'][0].axis], ['smoke', ['review.ux', 'review.ui'], 'a11y']);
  assert.throws(() => setSkill('acme/cs@hot', 'steps.custom', [LINT]), /spec\.after custom steps are the project's only/);
  for (const v of [[], ['review.code'], ['review.security'], ['review.ux', 'review.ux'], ['review.a11y']]) assert.throws(() => setSkill('acme/cs@hot', 'axes.on', v, { ask: no }), /must be 1-4 distinct optional review steps/, JSON.stringify(v));
  assert.deepEqual(rules('acme/cs').warnings.filter((w) => /steps\.custom|axes\./.test(w)), []);
});

test('ids are unique across a project and its pipelines, custom steps and extra axes together: refused on write, whichever side writes', () => {
  reset();
  hot(); hot('ui', '[{"files":["src/components/**"]}]');
  setSkill('acme/cs', 'steps.custom', [LINT, E2E], { ask: no });
  setSkill('acme/cs', 'axes.extra', [{ ...A11Y, axis: 'perf' }], { ask: no });
  setSkill('acme/cs@hot', 'steps.custom', [SMOKE], { ask: no });
  const clash = (scope, key, v, re) => assert.throws(() => setSkill(scope, key, v, { ask: no }), re, `${scope} ${key}`);
  clash('acme/cs@ui', 'steps.custom', [{ ...SMOKE, id: 'e2e' }], /"e2e" is already acme\/cs's: ids are unique across a project and its pipelines/);
  clash('acme/cs@ui', 'axes.extra', [{ ...A11Y, axis: 'lint' }], /"lint" is already acme\/cs's/); // a custom step's id and an extra axis's name share one namespace
  clash('acme/cs@ui', 'steps.custom', [SMOKE], /"smoke" is already acme\/cs@hot's/); // between two pipelines
  clash('acme/cs', 'steps.custom', [LINT, E2E, { ...SMOKE }], /"smoke" is already acme\/cs's: ids are unique/); // the project writing a pipeline's id: the pipeline's copy would be the one dropped
  clash('acme/cs', 'steps.custom', [LINT, E2E, { ...SMOKE, id: 'perf' }], /"perf" is both a custom step and an extra axis/);
  clash('default', 'steps.custom', [{ ...SMOKE }], /"smoke" is already acme\/cs's/); // default's steps run in every project
  setSkill('acme/cs@hot', 'steps.custom', [{ ...SMOKE, name: 'smoke-v2' }], { ask: no }); // its own id: a rewrite of its own list
});

test('end to end: on read a duplicate is dropped with a warning, keeping the project\'s copy, then the first pipeline\'s in pipelines order; decide escalates while it is', async () => {
  reset();
  hot(); hot('ui', '[{"files":["src/components/**"]}]');
  setRule('acme/cs', 'pipelines', '["ui","hot"]', { reason: 'ui first', ask: yes('acme/cs') });
  const cfg = JSON.parse(fs.readFileSync(skillsFile(), 'utf8')); // a hand edit F would refuse on write
  cfg['acme/cs']['steps.custom'] = [E2E];
  cfg['acme/cs@hot']['steps.custom'] = [{ ...SMOKE, name: 'hot-smoke' }, { id: 'e2e', slot: 'build.after', use: 'skill', name: 'hot-e2e' }];
  cfg['acme/cs@ui']['steps.custom'] = [{ ...SMOKE, name: 'ui-smoke' }];
  fs.writeFileSync(skillsFile(), JSON.stringify(cfg));
  const s = readSkills();
  assert.deepEqual(s['acme/cs']['steps.custom'].map((x) => x.id), ['e2e'], 'the project keeps its own');
  assert.deepEqual(s['acme/cs@ui']['steps.custom'].map((x) => x.name), ['ui-smoke'], 'ui is first in pipelines order: it keeps smoke');
  assert.deepEqual(s['acme/cs@hot']['steps.custom'], undefined, 'hot loses both: e2e is the project\'s, smoke is ui\'s');
  const w = rules('acme/cs').warnings.join('\n');
  assert.match(w, /acme\/cs@hot: "smoke" is ignored: acme\/cs@ui already has it \(ids are unique across a project and its pipelines\)/);
  assert.match(w, /acme\/cs@hot: "e2e" is ignored: acme\/cs already has it/);
  const { droppedFor } = await import('../../core/src/rules.ts');
  readSkills();
  assert.equal(droppedFor('acme/cs').length, 2, 'decide reads these and escalates');
  assert.deepEqual(droppedFor('acme/other'), []);
});

test('on read a broken steps.custom or axes.on is dropped whole with a warning: that scope runs the built-in pipeline, and decide escalates', async () => {
  reset();
  hot();
  const cfg = JSON.parse(fs.readFileSync(skillsFile(), 'utf8'));
  cfg['acme/cs'] = { ...cfg['acme/cs'], 'steps.custom': [LINT, { id: 'Bad', slot: 'spec.after', use: 'skill', name: 'x' }] };
  cfg['acme/cs@hot'] = { ...cfg['acme/cs@hot'], 'steps.custom': [LINT], 'axes.on': ['review.code'] };
  fs.writeFileSync(skillsFile(), JSON.stringify(cfg));
  const s = readSkills(), w = rules('acme/cs').warnings.join('\n');
  assert.equal(s['acme/cs']['steps.custom'], undefined, 'not some of the steps in a broken order: none');
  assert.equal(s['acme/cs@hot']['steps.custom'], undefined);
  assert.equal(s['acme/cs@hot']['axes.on'], undefined);
  assert.match(w, /acme\/cs\.steps\.custom is ignored: custom step id "Bad" must be a new lowercase name.*, so that scope runs the built-in pipeline/);
  assert.match(w, /acme\/cs@hot\.steps\.custom is ignored: spec\.after custom steps are the project's only/);
  assert.match(w, /acme\/cs@hot\.axes\.on is ignored: .*, so it adds no reviews/);
  const { droppedFor } = await import('../../core/src/rules.ts');
  readSkills();
  assert.equal(droppedFor('acme/cs').length, 3);
  start('acme/cs#50');
  assert.match(decideOn('acme/cs#50', ['src/a.ts']).reasons.join('\n'), /acme\/cs\.steps\.custom is ignored: .*: a check the owner asked for is missing, so the factory doesn't merge on its own/);
  assert.deepEqual(skills('acme/cs').pipeline.warnings.filter((x) => /steps\.custom/.test(x)).map((x) => x.match(/acme\/cs\S*/)[0]), ['acme/cs@hot.steps.custom', 'acme/cs.steps.custom'], 'the page shows the project\'s and its pipelines\'');
});

test('adding or reordering custom steps is free; removing one, moving it to another slot or narrowing its when is human-only, with a reason, typed and audited', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT, E2E], { ask: no });
  asAgent(() => setSkill('acme/cs', 'steps.custom', [E2E, LINT, SMOKE], { ask: no })); // reorder and add: only adds checks
  asAgent(() => setSkill('acme/cs', 'steps.custom', [{ ...E2E, when: undefined }, LINT, SMOKE], { ask: no })); // no when: every change, the widest
  const cases = [
    [[LINT, SMOKE], 'removing a custom step'],
    [[E2E, LINT, SMOKE], 'narrowing when a custom step runs'],
    [[{ ...SMOKE, id: 'e2e' }, LINT, { ...SMOKE, slot: 'spec.after' }], 'removing a custom step'], // smoke moved to spec.after: it no longer runs where it did
    [undefined, 'removing a custom step'],
  ];
  for (const [v, doing] of cases) {
    assert.throws(() => asAgent(() => setSkill('acme/cs', 'steps.custom', v, { reason: 'x', ask: no })), new RegExp(`^Error: ${doing} must come from you, not from an agent session`), doing);
    assert.throws(() => setSkill('acme/cs', 'steps.custom', v, { ask: no }), new RegExp(`${doing} needs a reason`));
    assert.throws(() => setSkill('acme/cs', 'steps.custom', v, { reason: 'x', ask: () => 'acme/other' }), /acme\/cs's steps\.custom stays as it is: what you typed did not match/);
    assert.throws(() => setSkill('acme/cs', 'steps.custom', v, { reason: 'x', page: true }), new RegExp(`${doing} needs your confirmation outside the page: .*run in your own terminal: F skills ${v === undefined ? 'unset' : 'set'} acme/cs steps\\.custom`));
    assert.equal(skillChange('acme/cs', 'steps.custom', v).doing, doing);
  }
  assert.deepEqual(readSkills()['acme/cs']['steps.custom'].map((x) => x.id), ['e2e', 'lint', 'smoke'], 'nothing was written');
  let asked = '';
  setSkill('acme/cs', 'steps.custom', [LINT, SMOKE], { reason: 'e2e moved to CI', ask: (p) => { asked = p; return 'acme/cs'; } });
  assert.match(asked, /^acme\/cs: removing a custom step\nsteps\.custom: e2e \(build\.after\), lint \(spec\.after\), smoke \(build\.after\) -> lint \(spec\.after\), smoke \(build\.after\) \(e2e moved to CI\)\n/);
  const audit = read().findLast((e) => e.stage === 'rules' && e.run === 'acme/cs');
  assert.deepEqual([audit.status, audit.key, audit.reason, audit.value.map((x) => x.id)], ['set', 'steps.custom', 'e2e moved to CI', ['lint', 'smoke']]);
  assert.equal(skillChange('acme/cs', 'steps.custom', [SMOKE, LINT]).doing, null);
  setSkill('acme/cs', 'steps.custom', undefined, { reason: 'none now', ask: yes('acme/cs') });
  assert.equal(readSkills()['acme/cs']?.['steps.custom'], undefined);
  assert.equal(read().findLast((e) => e.stage === 'rules' && e.run === 'acme/cs').status, 'unset');
});

test('a project replacing default\'s step in place is compared on what runs: a narrower when there is guarded too', () => {
  reset();
  setSkill('default', 'steps.custom', [{ ...SMOKE, when: undefined }], { ask: no });
  assert.throws(() => asAgent(() => setSkill('acme/cs', 'steps.custom', [{ ...SMOKE, when: ['docs/**'] }], { reason: 'x', ask: no })), /narrowing when a custom step runs must come from you/);
  asAgent(() => setSkill('acme/cs', 'steps.custom', [{ ...SMOKE, name: 'smoke-v2' }], { ask: no })); // who runs it: never a loosening
  assert.throws(() => asAgent(() => setSkill('default', 'steps.custom', undefined, { reason: 'x', ask: no })), /removing a custom step must come from you/);
});

test('removing an added review step is human-only: an axes.on entry, or a pipeline\'s own extra axis; adding one is free', () => {
  reset();
  hot();
  asAgent(() => setSkill('acme/cs@hot', 'axes.on', ['review.ux'], { ask: no }));
  asAgent(() => setSkill('acme/cs@hot', 'axes.on', ['review.ux', 'review.seo'], { ask: no }));
  asAgent(() => setSkill('acme/cs@hot', 'axes.extra', [A11Y], { ask: no }));
  assert.throws(() => asAgent(() => setSkill('acme/cs@hot', 'axes.on', ['review.seo'], { reason: 'x', ask: no })), /^Error: removing an added review step must come from you, not from an agent session/);
  assert.throws(() => asAgent(() => setSkill('acme/cs@hot', 'axes.on', undefined, { reason: 'x', ask: no })), /removing an added review step must come from you/);
  assert.throws(() => asAgent(() => setSkill('acme/cs@hot', 'axes.extra', [], { reason: 'x', ask: no })), /removing an added review step must come from you/);
  assert.throws(() => asAgent(() => setSkill('acme/cs@hot', 'axes.extra', [{ ...A11Y, when: ['src/components/a/**'] }], { reason: 'x', ask: no })), /removing an added review step must come from you/);
  asAgent(() => setSkill('acme/cs@hot', 'axes.extra', [{ ...A11Y, name: 'a11y-v2' }], { ask: no }));
  setSkill('acme/cs@hot', 'axes.on', ['review.seo'], { reason: 'ux is on the default now', ask: yes('acme/cs@hot') });
  assert.deepEqual(readSkills()['acme/cs@hot']['axes.on'], ['review.seo']);
  asAgent(() => setSkill('acme/cs', 'axes.extra', [], { ask: no })); // a project's own extra axes: the known gap in §5, unchanged
});

test('routing compares what each pipeline adds: a routing write that would drop a pipeline\'s added review step is refused inside an agent session', () => {
  reset();
  hot();
  const free = () => asAgent(() => setRule('acme/cs', 'pipelines', '["hot"]', { reason: 'list it', ask: no }));
  free(); // hot is the default's twin: routing changes nothing a run gets
  setRule('acme/cs', 'pipelines', '["hot"]', { reason: 'x', ask: yes('acme/cs') }); // listed
  setSkill('acme/cs@hot', 'axes.on', ['review.ux'], { ask: no });
  assert.equal(loosens('acme/cs@hot', 'match', [{ labels: ['never'] }]), 'changing which pipeline a run gets');
  assert.throws(() => asAgent(() => setRule('acme/cs@hot', 'match', '[{"labels":["never"]}]', { reason: 'x', ask: no })), /changing which pipeline a run gets must come from you/);
  reset(); hot(); setRule('acme/cs', 'pipelines', '["hot"]', { reason: 'x', ask: yes('acme/cs') });
  setSkill('acme/cs@hot', 'steps.custom', [SMOKE], { ask: no });
  assert.throws(() => asAgent(() => setRule('acme/cs@hot', 'match', '[{"labels":["never"]}]', { reason: 'x', ask: no })), /changing which pipeline a run gets must come from you/, 'a custom step too');
});

// ---- in a run: F steps, F step, the refusals, the gate's loop-backs by slot, decide ----
const { getRun } = await import('../../core/src/derive.ts');
const { decide, gate } = await import('../../core/src/gate.ts');
const { facts } = await import('../../core/src/github.ts');
const json = (args, input) => JSON.parse(F(args, {}, input));
const reply = (id, verdict = 'passed', findings = []) => JSON.stringify({ id, verdict, findings });
const step = (run, id, word = 'passed', text = reply(id, word, word === 'failed' ? [{ severity: 'high', issue: 'broken' }] : [])) => json(['step', run, id, word, '-'], text);
const pass = (run, axes) => { for (const a of axes) record(run, 'review', 'passed', { axis: a, verdict: 'passed', findings: [] }); };
const start = (run, labels = []) => { record(run, 'intake', 'started', { association: 'OWNER', labels }); };
const custom = (run, status) => read().filter((e) => e.run === run && e.stage === 'custom' && (!status || e.status === status));
const factsFor = (r, files) => { process.env.STUB_PR_FILES = JSON.stringify(files.map((filename) => ({ filename }))); try { return facts(r); } finally { delete process.env.STUB_PR_FILES; } };
const decideOn = (run, files) => { const r = { ...getRun(run), reviewedSha: 'abc' }, f = factsFor(r, files); return decide(r, { ...f, autoMerge: true, association: 'OWNER', checks: 'pass', additions: 10, deletions: 2 }); };

test('spec.after: F steps records what is due; build started refuses while one has no result, or while the slot was never started; F step lets it through', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT, E2E], { ask: no });
  const RUN = 'acme/cs#1';
  start(RUN);
  assert.throws(() => record(RUN, 'build', 'started'), /acme\/cs#1 has spec\.after custom steps \(lint\) that were never started: run F steps acme\/cs#1 spec\.after, run each step it returns and record it with F step acme\/cs#1 <id> passed\|failed -, then record "build started"/);
  assert.throws(() => F(['event', RUN, 'build', 'started']), /spec\.after custom steps \(lint\) that were never started/, 'F event goes through record()');
  record(RUN, 'spec', 'passed', { spec: 'x' });
  const out = json(['steps', RUN, 'spec.after']);
  assert.deepEqual([out.slot, out.due, out.steps.map((x) => [x.id, x.use, x.name]), out.record], ['spec.after', ['lint'], [['lint', 'skill', 'spec-lint']], 'F step acme/cs#1 <id> passed|failed -']);
  assert.deepEqual(custom(RUN, 'started').map((e) => [e.slot, e.ids, e.iteration]), [['spec.after', ['lint'], 1]], 'the build it comes before');
  assert.throws(() => record(RUN, 'build', 'started'), /spec\.after custom step lint has no result: run each and record it with F step acme\/cs#1 <id> passed\|failed -, then record "build started"/);
  assert.equal(step(RUN, 'lint').status, 'passed');
  assert.deepEqual(custom(RUN, 'passed')[0].runner, { use: 'skill', name: 'spec-lint' }, 'F records the runner, as for any step');
  record(RUN, 'build', 'started');
  assert.equal(getRun(RUN).stage, 'build', 'custom events never move the stage');
  assert.throws(() => F(['steps', RUN, 'spec.after']), /spec\.after steps run after the spec is written, before build: acme\/cs#1 already started building on this spec/);
  for (const [stage, status, owner] of [['custom', 'started', 'steps'], ['custom', 'passed', 'step'], ['custom', 'failed', 'step']])
    assert.throws(() => F(['event', RUN, stage, status, '{"id":"lint","slot":"spec.after"}']), new RegExp(`"${stage} ${status}" is recorded by "${owner}", not by hand`));
});

test('F step has F review\'s contract: output outside it records a failure, never a pass; a result is final unless invalid; only a due step is recorded', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT, { ...SMOKE, slot: 'spec.after' }], { ask: no });
  const RUN = 'acme/cs#2';
  start(RUN); record(RUN, 'spec', 'passed', { spec: 'x' }); json(['steps', RUN, 'spec.after']);
  assert.throws(() => step(RUN, 'e2e'), /custom step "e2e" is not due now/);
  const s1 = step(RUN, 'lint', 'passed', 'looks fine to me');
  assert.deepEqual([s1.status, s1.findings[0].issue.startsWith('reviewer output invalid: ')], ['failed', true], 'prose: a failure');
  assert.equal(step(RUN, 'lint', 'passed', reply('smoke')).status, 'failed', 'an answer for another step: invalid, replaceable');
  assert.equal(step(RUN, 'lint', 'passed', JSON.stringify({ id: 'lint', verdict: 'passed', ok: true })).status, 'failed', 'unknown fields');
  assert.equal(step(RUN, 'lint', 'passed', reply('lint', 'passed', [{ severity: 'high', issue: 'x', dismissed: 'no' }])).status, 'failed', 'never dismissed');
  assert.equal(step(RUN, 'lint', 'passed', reply('lint', 'passed', [{ severity: 'medium', issue: 'a blocking finding' }])).status, 'failed', 'findings outrank the verdict');
  assert.throws(() => step(RUN, 'lint'), /a failed result for custom step "lint" is already recorded; only an invalid one can be replaced/);
  assert.equal(step(RUN, 'smoke', 'failed', reply('smoke', 'passed')).status, 'failed', 'the word failed: a failure, whatever the reply says');
  assert.throws(() => json(['step', RUN, 'smoke', 'ok', '-'], reply('smoke')), /usage: step <run> <id> passed\|failed -/);
  assert.throws(() => step(RUN, 'smoke'), /a failed result for custom step "smoke" is already recorded/);
  // the runner's usage comes from its flags, as for F review, before the stdin dash; never from the reply
  const r = 'acme/cs#2b';
  start(r); record(r, 'spec', 'passed', { spec: 'x' }); json(['steps', r, 'spec.after']);
  assert.equal(json(['step', r, 'lint', 'passed', '--tokens', '1200', '--model', 'claude-sonnet-5-5', '-'], JSON.stringify({ id: 'lint', verdict: 'passed', findings: [], tokens: 9 })).status, 'passed');
  assert.deepEqual([custom(r, 'passed')[0].tokens, custom(r, 'passed')[0].model], [1200, 'claude-sonnet-5-5']);
  assert.equal(getRun(r).stage, 'spec', 'a result never moves the stage either');
  assert.throws(() => json(['step', r, 'smoke', 'passed', '--tokens', '5'], reply('smoke')), /usage: step <run> <id> passed\|failed/, 'no dash: no reply read');
});

test('build.after: F steps picks first, matches when on the whole change; F axes refuses while a due step has no result; the gate routes a failure back to build', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [E2E, SMOKE], { ask: no });
  const RUN = 'acme/cs#3';
  start(RUN); record(RUN, 'build', 'started');
  assert.throws(() => F(['axes', RUN, 'src/a.ts', 'src/a.test.ts']), /acme\/cs#3 has build\.after custom steps \(smoke\) that were never started: run F steps acme\/cs#3 build\.after/);
  assert.equal(read().filter((e) => e.run === RUN && e.status === 'routed').length, 1, 'F axes picked before it refused: the pick is once per iteration');
  assert.deepEqual(json(['steps', RUN, 'build.after', 'src/a.ts', 'src/a.test.ts']).due, ['smoke'], 'e2e runs only when apps/web changes');
  assert.equal(getRun(RUN).stage, 'build', 'custom started never moves the stage');
  assert.throws(() => F(['axes', RUN, 'src/a.ts', 'src/a.test.ts']), /build\.after custom step smoke has no result/);
  step(RUN, 'smoke', 'failed');
  assert.deepEqual(JSON.parse(F(['axes', RUN, 'src/a.ts', 'src/a.test.ts'])).axes, ['code', 'security'], 'a failed step doesn\'t hold review up: the gate sends it back');
  pass(RUN, ['code', 'security']);
  const g = json(['gate', RUN]);
  assert.deepEqual([g.status, g.next, g.reasons], ['failed', 'build', ['custom step smoke (build.after) failed: back to build']]);
  // iteration 2: smoke failed last time, so it is due again, whatever the files; a gated phase is frozen
  assert.throws(() => step(RUN, 'smoke'), /iteration 1 is already gated; its custom steps are frozen/);
  assert.throws(() => F(['steps', RUN, 'build.after', 'src/a.ts']), /acme\/cs#3 is already gated: run F steps after the next build/);
  record(RUN, 'build', 'started');
  assert.deepEqual(json(['steps', RUN, 'build.after', 'apps/web/Button.tsx']).due, ['e2e', 'smoke'], 'e2e now, and smoke again');
  step(RUN, 'e2e'); step(RUN, 'smoke');
  pass(RUN, JSON.parse(F(['axes', RUN, 'apps/web/Button.tsx'])).axes);
  const g2 = json(['gate', RUN]);
  assert.deepEqual([g2.status, g2.next], ['passed', 'approve']);
  assert.match(g2.reasons[0], /; custom steps passed: e2e, smoke$/);
});

test('a spec.after failure goes back to spec through the gate, counted as a loop: it fails CAP times, then escalates', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT], { ask: no });
  const RUN = 'acme/cs#4';
  start(RUN);
  for (let i = 1; i <= 3; i++) {
    record(RUN, 'spec', 'passed', { spec: 'x' }); json(['steps', RUN, 'spec.after']);
    step(RUN, 'lint', 'failed');
    record(RUN, 'build', 'started'); // a failed step has a result: the run goes on, and the gate sends it back
    F(['axes', RUN, 'src/a.ts', 'src/a.test.ts']); pass(RUN, ['code', 'security']);
    const g = json(['gate', RUN]);
    if (i < 3) assert.deepEqual([g.next, g.reasons], ['spec', ['custom step lint (spec.after) failed: back to spec']], `loop ${i}`);
    else assert.deepEqual([g.next, g.reasons.at(-1)], ['approve', 'loop cap 3 reached'], 'the cap still bounds it');
  }
  assert.equal(getRun(RUN).iteration, 3);
  const d = decideOn(RUN, ['src/a.ts', 'src/a.test.ts']);
  assert.equal(d.action, 'escalate');
  assert.ok(d.reasons.includes('custom step lint (spec.after) failed'), d.reasons.join('\n'));
});

test('a build loop-back keeps the spec and its spec.after results: nothing to run again before the next build', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT], { ask: no });
  const RUN = 'acme/cs#5';
  start(RUN); record(RUN, 'spec', 'passed', { spec: 'x' }); json(['steps', RUN, 'spec.after']); step(RUN, 'lint');
  record(RUN, 'build', 'started'); F(['axes', RUN, 'src/a.ts']);
  for (const a of ['code', 'security']) record(RUN, 'review', 'failed', { axis: a, verdict: 'failed', findings: [{ severity: 'high', route: 'build', issue: 'x' }] });
  assert.equal(json(['gate', RUN]).next, 'build');
  record(RUN, 'build', 'started'); // no refusal: the spec.after phase is the one before
  assert.equal(getRun(RUN).iteration, 2);
});

test('a missing result never strands a run: the gate fails to approve, and decide escalates with "custom step <id> has no result"', () => {
  reset();
  const RUN = 'acme/cs#6';
  start(RUN); record(RUN, 'build', 'started'); F(['axes', RUN, 'src/a.ts', 'src/a.test.ts']); pass(RUN, ['code', 'security']);
  setSkill('acme/cs', 'steps.custom', [SMOKE], { ask: no }); // added after this iteration's F steps would have run
  const g = json(['gate', RUN]);
  assert.deepEqual([g.status, g.next, g.reasons], ['failed', 'approve', ['custom step smoke has no result']]);
  assert.deepEqual(gate(getRun(RUN), undefined, { 'build.after': ['smoke'] }).reasons, ['custom step smoke has no result'], 'before the axes check: it never throws');
  const d = decideOn(RUN, ['src/a.ts', 'src/a.test.ts']);
  assert.equal(d.action, 'escalate');
  assert.ok(d.reasons.includes('custom step smoke has no result'), d.reasons.join('\n'));
});

test('due stays due: a step F steps made due still needs its result after it is removed from config, so removing a failing step clears nothing', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [SMOKE], { ask: no });
  const RUN = 'acme/cs#7';
  start(RUN); record(RUN, 'build', 'started');
  json(['steps', RUN, 'build.after', 'src/a.ts']);
  setSkill('acme/cs', 'steps.custom', undefined, { reason: 'drop it', ask: yes('acme/cs') });
  assert.throws(() => F(['axes', RUN, 'src/a.ts']), /build\.after custom step smoke has no result/);
  step(RUN, 'smoke', 'failed');
  F(['axes', RUN, 'src/a.ts', 'src/a.test.ts']); pass(RUN, ['code', 'security']);
  assert.deepEqual(json(['gate', RUN]).reasons, ['custom step smoke (build.after) failed: back to build']);
});

test('decide reads what is due again on the reviewed change: a push after F steps that a step\'s when now matches never merges without it', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [E2E], { ask: no });
  const RUN = 'acme/cs#8';
  start(RUN); record(RUN, 'build', 'started'); record(RUN, 'build', 'opened', { pr: 'https://github.com/acme/cs/pull/8' });
  assert.deepEqual(json(['steps', RUN, 'build.after', 'src/a.ts', 'src/a.test.ts']).due, []);
  F(['axes', RUN, 'src/a.ts', 'src/a.test.ts']); pass(RUN, ['code', 'security']);
  assert.equal(json(['gate', RUN]).status, 'passed');
  assert.equal(decideOn(RUN, ['src/a.ts', 'src/a.test.ts']).action, 'merge', 'the same change merges');
  const d = decideOn(RUN, ['src/a.ts', 'src/a.test.ts', 'apps/web/x.test.ts']);
  assert.equal(d.action, 'escalate');
  assert.ok(d.reasons.includes('custom step e2e is due on the reviewed change but has no passing result'), d.reasons.join('\n'));
});

test('a pipeline the run met adds its build.after steps and its review steps, and they stay due after the run re-matches a pipeline without them', () => {
  reset();
  hot('ui', '[{"files":["src/components/**"]}]');
  setRule('acme/cs', 'pipelines', '["ui"]', { reason: 'ui first', ask: yes('acme/cs') });
  setSkill('acme/cs@ui', 'steps.custom', [SMOKE], { ask: no });
  setSkill('acme/cs@ui', 'axes.on', ['review.seo'], { ask: no });
  setSkill('acme/cs@ui', 'axes.extra', [A11Y], { ask: no });
  const RUN = 'acme/cs#9';
  start(RUN); record(RUN, 'build', 'started');
  assert.deepEqual(json(['steps', RUN, 'build.after', 'src/components/B.tsx', 'src/components/B.test.tsx']).due, ['smoke'], 'picked ui: its step');
  assert.equal(getRun(RUN).route.pipeline, 'ui');
  step(RUN, 'smoke');
  const a1 = JSON.parse(F(['axes', RUN, 'src/components/B.tsx', 'src/components/B.test.tsx'])).axes;
  assert.deepEqual(a1, ['code', 'security', 'ux', 'ui', 'a11y', 'seo'], 'its own extra axis, and seo always');
  F(['review', RUN, 'a11y'], {}, JSON.stringify({ axis: 'a11y', verdict: 'passed', findings: [] }));
  pass(RUN, a1.filter((a) => a !== 'a11y'));
  assert.equal(custom(RUN, 'passed')[0].runner?.name, 'smoke', 'a pipeline\'s step: its runner, by id');
  assert.deepEqual(read().findLast((e) => e.run === RUN && e.stage === 'review' && e.axis === 'a11y').runner, { use: 'skill', name: 'a11y-review' }, 'a pipeline\'s own axis: its runner');
  // iteration 2 touches the API too: the default now, which adds nothing; what ui added stays due
  json(['gate', RUN]); record(RUN, 'build', 'started');
  assert.deepEqual(json(['steps', RUN, 'build.after', 'src/components/B.tsx', 'src/api.ts']).due, ['smoke'], 'its step too');
  assert.equal(getRun(RUN).route.pipeline, 'default');
  step(RUN, 'smoke');
  assert.deepEqual(JSON.parse(F(['axes', RUN, 'src/components/B.tsx', 'src/api.ts'])).axes, ['code', 'security', 'ux', 'ui', 'a11y', 'seo'], 'the added review steps stay due');
});

test('over HTTP POST /api/skills writes a runner or an added step freely; a guarded one is only requested from the desktop, or refused with the command', () => {
  reset();
  const tok = 's'.repeat(32), ctx = { token: tok, port: 4545 }, H = { host: '127.0.0.1:4545', origin: 'http://127.0.0.1:4545', 'content-type': 'application/json', 'x-factory-token': tok };
  const post = (body) => JSON.parse(uiHandle({ method: 'POST', url: '/api/skills', headers: H, body: JSON.stringify(body) }, ctx).body);
  assert.equal(post({ scope: 'acme/cs', step: 'steps.custom', runner: [LINT, E2E] }).error, undefined, 'adding is free');
  assert.deepEqual(readSkills()['acme/cs']['steps.custom'].map((x) => x.id), ['lint', 'e2e']);
  assert.equal(post({ scope: 'acme/cs', step: 'review.code', runner: { use: 'skill', name: 'my-review' } }).error, undefined, 'who runs a step: the same route, unguarded');
  assert.match(post({ scope: 'acme/cs', step: 'steps.custom', runner: [LINT], reason: 'slow' }).error, /^removing a custom step needs your confirmation outside the page: .*F skills set acme\/cs steps\.custom '\[\{"id":"lint"/);
  assert.match(post({ scope: 'acme/cs', step: 'steps.custom', runner: null, reason: 'slow' }).error, /F skills unset acme\/cs steps\.custom --reason/);
  const asked = []; guarded.request = (x) => { asked.push(x); return true; };
  try {
    assert.equal(post({ scope: 'acme/cs', step: 'steps.custom', runner: [LINT], reason: 'slow' }).requested, 'removing a custom step');
    assert.match(post({ scope: 'acme/cs', step: 'steps.custom', runner: [{ ...SMOKE, id: 'Bad' }], reason: 'x' }).error, /custom step id "Bad"/, 'checked before any dialog');
    guarded.request = () => false;
    assert.match(post({ scope: 'acme/cs', step: 'steps.custom', runner: [LINT], reason: 'slow' }).error, /a confirmation is already open/);
  } finally { delete guarded.request; }
  assert.deepEqual(asked, [{ scope: 'acme/cs', key: 'steps.custom', raw: JSON.stringify([LINT]), unset: false, reason: 'slow', skill: true }]);
  assert.deepEqual(readSkills()['acme/cs']['steps.custom'].map((x) => x.id), ['lint', 'e2e'], 'nothing removed over HTTP');
});

test('a brief\'s local path never leaves the machine: the audit keeps only its file name, and the published page has none', () => {
  reset();
  const home = path.join(os.homedir(), 'briefs', 'e2e.md'), E = { id: 'e2e', slot: 'build.after', use: 'brief', path: home };
  setSkill('acme/cs', 'steps.custom', [E, SMOKE], { ask: no });
  setSkill('acme/cs', 'steps.custom', [E], { reason: 'smoke moved to CI', ask: yes('acme/cs') });
  const audit = read().findLast((e) => e.stage === 'rules' && e.run === 'acme/cs');
  assert.deepEqual(audit.value, [{ id: 'e2e', slot: 'build.after', use: 'brief', path: 'e2e.md' }]);
  assert.ok(!JSON.stringify(read()).includes(os.homedir()), 'no event has it');
  assert.equal(readSkills()['acme/cs']['steps.custom'][0].path, home, 'the store keeps it: F reads the brief from there');
  assert.ok(!artifact().includes(os.homedir()));
});

test('a custom step only adds work: every one passing never stands in for a required review, never passes the gate and never lets decide merge', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT, SMOKE], { ask: no });
  const RUN = 'acme/cs#40';
  start(RUN); record(RUN, 'spec', 'passed', { spec: 'x' }); json(['steps', RUN, 'spec.after']); step(RUN, 'lint');
  record(RUN, 'build', 'started');
  json(['steps', RUN, 'build.after', 'src/a.ts']); step(RUN, 'smoke');
  F(['axes', RUN, 'src/a.ts']);
  record(RUN, 'review', 'passed', { axis: 'code', verdict: 'passed', findings: [] });
  assert.throws(() => F(['gate', RUN]), /security/, 'a required review with no result: no gate at all');
  record(RUN, 'review', 'failed', { axis: 'security', verdict: 'failed', findings: [{ severity: 'high', issue: 'an injection', route: 'build' }] });
  const g = json(['gate', RUN]);
  assert.deepEqual([g.status, g.next], ['failed', 'build']);
  assert.ok(!/custom steps passed/.test(g.reasons.join(' ')), 'their passes say nothing when the gate fails');
  assert.equal(decideOn(RUN, ['src/a.ts']).action, 'escalate');
});

test('a failed step with a when stays due on the next build even when the new change doesn\'t match it; a pipeline\'s spec.after never runs, even hand-written', async () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [E2E], { ask: no });
  const RUN = 'acme/cs#41';
  start(RUN); record(RUN, 'build', 'started');
  assert.deepEqual(json(['steps', RUN, 'build.after', 'apps/web/x.tsx']).due, ['e2e']);
  step(RUN, 'e2e', 'failed');
  pass(RUN, JSON.parse(F(['axes', RUN, 'apps/web/x.tsx'])).axes);
  assert.equal(json(['gate', RUN]).next, 'build');
  record(RUN, 'build', 'started');
  assert.deepEqual(json(['steps', RUN, 'build.after', 'src/a.ts']).due, ['e2e'], 'carried: it failed on this run');
  const { customOf } = await import('../../core/src/custom.ts');
  const cfg = { 'acme/cs': { 'steps.custom': [SMOKE] }, 'acme/cs@hot': { name: 'Hot', rules: { match: { value: [{ labels: ['hotfix'] }] } }, 'steps.custom': [LINT, { ...SMOKE, id: 'quick' }] } };
  assert.deepEqual(Object.fromEntries(Object.entries(customOf('acme/cs', ['hot'], cfg)).map(([k, v]) => [k, v.map((c) => c.id)])), { 'spec.after': [], 'build.after': ['smoke', 'quick'] });
});

// ---- review of #155 ----
const disk = (scope, key) => JSON.parse(fs.readFileSync(skillsFile(), 'utf8'))[scope]?.[key];
test('a write never removes what the read side dropped: unrelated writes keep it on disk, and replacing or unsetting that list is human-only, typed and audited', async () => {
  reset();
  hot();
  const { applyPreset } = await import('../../core/src/skills.ts'), { droppedFor } = await import('../../core/src/rules.ts');
  const BROKEN = [SMOKE, { ...E2E, bogus: 1 }], cfg = JSON.parse(fs.readFileSync(skillsFile(), 'utf8'));
  cfg['acme/cs'] = { ...cfg['acme/cs'], 'steps.custom': BROKEN, 'axes.extra': [A11Y] };
  cfg['acme/cs@hot'] = { ...cfg['acme/cs@hot'], 'axes.on': ['review.ux', 'review.ux'], 'axes.extra': [{ ...A11Y, name: 'hot-a11y' }, { ...A11Y, axis: 'perf9' }] }; // a broken list, and a duplicate of the project's axis beside one of its own
  fs.writeFileSync(skillsFile(), JSON.stringify(cfg));
  readSkills();
  assert.equal(droppedFor('acme/cs').length, 3);
  asAgent(() => {
    setSkill('acme/cs', 'build', { use: 'skill', name: 'my-build' }, { ask: no });
    setRule('acme/cs', 'guide.build', 'small commits', { ask: no });
    applyPreset('all-claude-lean', 'default');
    setSkill('acme/other', 'review.ux', { use: 'skill', name: 'ux' }, { ask: no });
  });
  assert.deepEqual(disk('acme/cs', 'steps.custom'), BROKEN, 'unrelated writes keep it on disk as it is');
  assert.deepEqual(disk('acme/cs@hot', 'axes.on'), ['review.ux', 'review.ux']);
  assert.deepEqual(disk('acme/cs@hot', 'axes.extra'), [{ ...A11Y, name: 'hot-a11y' }, { ...A11Y, axis: 'perf9' }], 'the read side keeps perf9 only: the file keeps both');
  assert.equal(disk('acme/cs', 'build').name, 'my-build', 'and write what they change');
  readSkills();
  assert.equal(droppedFor('acme/cs').length, 3, 'decide still escalates');
  // replacing or unsetting a list with a dropped entry counts as removing it
  for (const [scope, key, v, doing] of [['acme/cs', 'steps.custom', [SMOKE], 'removing a custom step'], ['acme/cs', 'steps.custom', undefined, 'removing a custom step'],
    ['acme/cs', 'steps.custom', [SMOKE, E2E], 'replacing custom steps F could not read'], ['acme/cs@hot', 'axes.on', ['review.ux'], 'replacing added reviews F could not read'],
    ['acme/cs@hot', 'axes.extra', [{ ...A11Y, axis: 'perf' }], 'removing an added review step']]) {
    assert.throws(() => asAgent(() => setSkill(scope, key, v, { reason: 'x', ask: no })), new RegExp(`^Error: ${doing} must come from you`), `${scope} ${key}`);
    assert.throws(() => setSkill(scope, key, v, { ask: no }), new RegExp(`${doing} needs a reason`));
    assert.equal(skillChange(scope, key, v).doing, doing);
  }
  assert.deepEqual(skillChange('acme/cs', 'steps.custom', [SMOKE]).stored, BROKEN, 'what is stored, as the file has it');
  let asked = '';
  setSkill('acme/cs', 'steps.custom', [SMOKE, E2E], { reason: 'fix the typo', ask: (p) => { asked = p; return 'acme/cs'; } });
  assert.match(asked, /steps\.custom: smoke \(build\.after\), e2e \(build\.after, when apps\/web\/\*\*\) -> /);
  assert.deepEqual(disk('acme/cs', 'steps.custom'), [SMOKE, E2E]);
  assert.equal(read().findLast((e) => e.stage === 'rules' && e.run === 'acme/cs').reason, 'fix the typo');
  const raw = JSON.parse(fs.readFileSync(skillsFile(), 'utf8')), off = { value: ['review.code'], reason: 'x', setBy: 'acme', setAt: '2026-01-01T00:00:00Z' };
  raw['acme/cs'].rules = { ...raw['acme/cs'].rules, 'steps.off': off }; // nothing in it can be off: dropped on read
  fs.writeFileSync(skillsFile(), JSON.stringify(raw));
  setRule('acme/cs', 'diffCap', '100', { reason: 'small' }); unsetRule('acme/cs', 'diffCap', { reason: 'back' });
  assert.deepEqual(disk('acme/cs', 'rules')?.['steps.off'], off, 'a rules write that empties the bag keeps the rule the read side dropped');
  setSkill('acme/cs@hot', 'axes.on', undefined, { reason: 'none needed', ask: yes('acme/cs@hot') });
  assert.equal(disk('acme/cs@hot', 'axes.on'), undefined, 'an unset of a dropped list removes it from the file');
  assert.equal(read().findLast((e) => e.stage === 'rules' && e.run === 'acme/cs@hot').status, 'unset');
});

test('a build.after result is for the commit it ran on: decide escalates unless every one is for the reviewed commit; spec.after needs a passed spec in its phase', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT, { ...E2E, when: undefined }], { ask: no });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-cs-')), env = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const origin = path.join(root, 'origin.git'), clone = path.join(root, 'clone');
  g(root, 'init', '-q', '--bare', '-b', 'main', origin); g(root, 'clone', '-q', origin, clone);
  fs.writeFileSync(path.join(clone, 'a.txt'), '1'); g(clone, 'add', '.'); g(clone, 'commit', '-qm', 'init'); g(clone, 'push', '-q', 'origin', 'HEAD:main');
  const RUN = 'acme/cs#60';
  start(RUN);
  assert.throws(() => F(['steps', RUN, 'spec.after']), /spec\.after steps run once the spec has passed: record "spec passed" first/);
  record(RUN, 'spec', 'passed', { spec: 'x' });
  json(['steps', RUN, 'spec.after']); step(RUN, 'lint');
  const wt = JSON.parse(F(['worktree', RUN, clone], env)).path;
  record(RUN, 'build', 'started');
  record(RUN, 'build', 'opened', { pr: 'https://github.com/acme/cs/pull/60' });
  fs.writeFileSync(path.join(wt, 'b.txt'), '2'); g(wt, 'add', '.'); g(wt, 'commit', '-qm', 'A');
  const A = g(wt, 'rev-parse', 'HEAD').trim();
  json(['steps', RUN, 'build.after']); step(RUN, 'e2e');
  assert.deepEqual(custom(RUN).filter((e) => e.slot === 'build.after').map((e) => [e.status, e.sha]), [['started', A], ['passed', A]], 'F records HEAD');
  fs.writeFileSync(path.join(wt, 'c.txt'), '3'); g(wt, 'add', '.'); g(wt, 'commit', '-qm', 'B'); // pushed after the step ran, with no new build
  const B = g(wt, 'rev-parse', 'HEAD').trim();
  pass(RUN, JSON.parse(F(['axes', RUN])).axes);
  assert.equal(json(['gate', RUN]).status, 'passed');
  const r = getRun(RUN), f = factsFor(r, ['src/a.ts', 'src/a.test.ts']), on = (x) => decide(x, { ...f, autoMerge: true, association: 'OWNER', checks: 'pass', additions: 10, deletions: 2 });
  assert.equal(r.reviewedSha, B);
  const d = on(r);
  assert.equal(d.action, 'escalate');
  assert.ok(d.reasons.includes(`custom step e2e passed on ${A.slice(0, 7)}, not on the reviewed commit ${B.slice(0, 7)}`), d.reasons.join('\n'));
  const ok = on({ ...r, reviewedSha: A });
  assert.equal(ok.action, 'merge', `reviewed on the commit it ran on, it merges: ${ok.reasons.join('; ')}`);
  const bare = on({ ...r, reviewedSha: A, events: r.events.map((e) => (e.stage === 'custom' ? { ...e, sha: undefined } : e)) });
  assert.ok(bare.reasons.includes(`custom step e2e passed on no recorded commit, not on the reviewed commit ${A.slice(0, 7)}`), bare.reasons.join('\n'));
  // spec.after after a loop-back to spec: nothing is due until the new spec has passed
  const R2 = 'acme/cs#61';
  start(R2); record(R2, 'spec', 'passed', { spec: 'x' }); json(['steps', R2, 'spec.after']); step(R2, 'lint', 'failed');
  record(R2, 'build', 'started'); json(['steps', R2, 'build.after', 'src/a.ts']); step(R2, 'e2e');
  pass(R2, JSON.parse(F(['axes', R2, 'src/a.ts'])).axes);
  assert.equal(json(['gate', R2]).next, 'spec');
  assert.throws(() => F(['steps', R2, 'spec.after']), /record "spec passed" first/, 'not against the old spec');
  record(R2, 'spec', 'passed', { spec: 'y' });
  assert.deepEqual(json(['steps', R2, 'spec.after']).due, ['lint']);
});

test('axes.extra globs are checked as custom steps\' are, and the dialog and the typed prompt show a setting without control or bidi characters', async () => {
  reset();
  hot();
  for (const when of [['src/**\n\nNothing is removed'], ['src/‮**'], ['x'.repeat(201)], Array.from({ length: 21 }, (_, i) => `s${i}/**`)]) {
    for (const scope of ['acme/cs', 'acme/cs@hot', 'default']) assert.throws(() => setSkill(scope, 'axes.extra', [{ ...A11Y, when }], { ask: no }), /extra axis "a11y": when must be 1-20 globs/, `${scope} ${JSON.stringify(when)}`);
  }
  const { shownSkill } = await import('../../core/src/skills.ts');
  assert.equal(shownSkill('axes.extra', [{ axis: 'a11y', when: ['src/**\n\nNothing is removed‮'] }]), 'a11y (when src/**  Nothing is removed )');
});

test('a custom step\'s or a review\'s brief is stamped on its result by file name only', () => {
  reset();
  const home = path.join(os.homedir(), 'briefs');
  setSkill('acme/cs', 'steps.custom', [{ ...SMOKE, use: 'brief', path: path.join(home, 'smoke.md'), name: undefined }], { ask: no });
  setSkill('acme/cs', 'review.ux', { use: 'brief', path: path.join(home, 'ux.md') }, { ask: no });
  const RUN = 'acme/cs#62';
  start(RUN); record(RUN, 'build', 'started');
  json(['steps', RUN, 'build.after', 'src/components/B.tsx']); step(RUN, 'smoke');
  F(['axes', RUN, 'src/components/B.tsx']); F(['review', RUN, 'ux'], {}, JSON.stringify({ axis: 'ux', verdict: 'passed', findings: [] }));
  assert.equal(custom(RUN, 'passed')[0].runner.path, 'smoke.md');
  assert.equal(read().findLast((e) => e.run === RUN && e.axis === 'ux').runner.path, 'ux.md');
  assert.ok(!JSON.stringify(read().filter((e) => e.run === RUN)).includes(os.homedir()));
});

test('a pipeline\'s custom step and its own extra axis share the id namespace too', () => {
  reset();
  hot();
  setSkill('acme/cs@hot', 'axes.extra', [A11Y], { ask: no });
  assert.throws(() => setSkill('acme/cs@hot', 'steps.custom', [{ ...SMOKE, id: 'a11y' }], { ask: no }), /acme\/cs@hot: "a11y" is both a custom step and an extra axis/);
});

test('F step records into the open phase: a step moved from spec.after to build.after is answered at build.after', () => {
  reset();
  const X = { id: 'x', slot: 'spec.after', use: 'skill', name: 'x' };
  setSkill('acme/cs', 'steps.custom', [X], { ask: no });
  const RUN = 'acme/cs#63';
  start(RUN); record(RUN, 'spec', 'passed', { spec: 'x' }); json(['steps', RUN, 'spec.after']); step(RUN, 'x');
  record(RUN, 'build', 'started');
  setSkill('acme/cs', 'steps.custom', [{ ...X, slot: 'build.after' }], { reason: 'after build now', ask: yes('acme/cs') });
  assert.deepEqual(json(['steps', RUN, 'build.after', 'src/a.ts']).due, ['x']);
  assert.equal(step(RUN, 'x').status, 'passed');
  assert.deepEqual(custom(RUN, 'passed').map((e) => e.slot), ['spec.after', 'build.after']);
  F(['axes', RUN, 'src/a.ts']);
});

test('over HTTP a guarded skills write with no reason is refused before any dialog opens', () => {
  reset();
  setSkill('acme/cs', 'steps.custom', [LINT, E2E], { ask: no });
  const tok = 's'.repeat(32), ctx = { token: tok, port: 4545 }, H = { host: '127.0.0.1:4545', origin: 'http://127.0.0.1:4545', 'content-type': 'application/json', 'x-factory-token': tok };
  const post = (body) => JSON.parse(uiHandle({ method: 'POST', url: '/api/skills', headers: H, body: JSON.stringify(body) }, ctx).body);
  const asked = []; guarded.request = (x) => { asked.push(x); return true; };
  try { assert.match(post({ scope: 'acme/cs', step: 'steps.custom', runner: [LINT] }).error, /removing a custom step needs a reason/); } finally { delete guarded.request; }
  assert.deepEqual(asked, []);
});

test('a model the harness no longer offers is dropped on read without guarding the list: adding a step stays free; a broken axes.extra is dropped and escalates', async () => {
  reset();
  const cfg = JSON.parse(fs.readFileSync(skillsFile(), 'utf8'));
  cfg['acme/cs'] = { 'steps.custom': [{ ...SMOKE, model: 'claude-retired-1' }], 'axes.extra': [{ ...A11Y, when: ['src/**\n\nNothing is removed'] }] };
  fs.writeFileSync(skillsFile(), JSON.stringify(cfg));
  asAgent(() => setSkill('acme/cs', 'steps.custom', [SMOKE, LINT], { ask: no }));
  assert.deepEqual(disk('acme/cs', 'steps.custom').map((x) => x.id), ['smoke', 'lint']);
  const { droppedFor } = await import('../../core/src/rules.ts');
  assert.equal(readSkills()['acme/cs']['axes.extra'], undefined, 'every command still reads the file');
  assert.match(droppedFor('acme/cs').join('\n'), /acme\/cs\.axes\.extra is ignored: .*when must be 1-20 globs, so it adds no reviews/);
});
