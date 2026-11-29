// @ts-nocheck
// The escalation inbox (core inbox()): which runs wait for a person, why, since when, and which specs the desktop app may
// answer; and the spec decision writer it shares with F approve (decideSpec), reject included. No gh.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from './setup.mjs';
import { HERE } from '../factory.mjs';
import { io, read, record, runDir } from '../../core/src/log.ts';
import { derive, getRun } from '../../core/src/derive.ts';
import { approveSpec, decideSpec, specPending } from '../../core/src/approve.ts';
import { approval, intake } from '../../core/src/github.ts';
import { inbox } from '../../core/src/inbox.ts';
import { sync } from '../../core/src/sync.ts';
import { newItem } from '../../adapters/trackers/local.ts';
import { artifact, page } from '../../server/src/server.ts';

setup();
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
io.gh = path.join(os.tmpdir(), 'no-such-gh-binary');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-inbox-'));
const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const F = (args) => execFileSync(process.execPath, [path.join(HERE, 'factory.mjs'), ...args], { encoding: 'utf8', input: '{}', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FACTORY_DIR: io.dir, FACTORY_GH: io.gh } });
const at = (min) => new Date(Date.parse('2026-11-01T10:00:00Z') + min * 60e3).toISOString();
const ev = (run, min, stage, status, x = {}) => ({ ts: at(min), run, stage, status, ...x });
const list = (events) => inbox(Object.values(derive(events)));

test('inbox(): escalated, a spec waiting for approval, needs-info and a gate sent to approve; longest waiting first; nothing else', () => {
  const E = 'acme/shop#1', A = 'acme/shop#2', N = 'acme/shop#3', G = 'acme/shop#4';
  const events = [
    ev(E, 0, 'intake', 'started', { title: 'Fix ‮checkout\u0007', url: 'https://github.com/acme/shop/issues/1' }),
    ev(E, 1, 'build', 'started'), ev(E, 2, 'build', 'opened', { pr: 'https://github.com/acme/shop/pull/9' }),
    ev(E, 3, 'review', 'started', { axes: ['code', 'security'] }),
    ev(E, 4, 'review', 'failed', { axis: 'security', findings: [{ severity: 'high', route: 'build', issue: 'token ⁦logged⁩\nin plain text' }, { severity: 'high', route: 'build', issue: 'dismissed one', dismissed: 'not real' }, { severity: 'low', route: 'build', issue: 'nit' }] }),
    ev(E, 5, 'gate', 'failed', { next: 'approve', reasons: ['loop cap 3 reached'] }),
    ev(E, 6, 'approve', 'decided', { action: 'escalate', reasons: ['security failed', 'loop cap 3 reached'] }),
    ev(E, 7, 'approve', 'escalated'),
    ev(A, 2, 'intake', 'started', { title: 'Payments' }), ev(A, 3, 'spec', 'awaiting-approval', { spec: 'x', reasons: ['plans to touch sensitive paths: lib/pay.ts'] }),
    ev(N, 1, 'intake', 'started', { title: 'Slow search', url: 'javascript:alert(1)' }), ev(N, 4, 'intake', 'needs-info', { questions: ['Which page?', 'How slow?'] }),
    ev(G, 0, 'intake', 'started', { title: 'Footer' }), ev(G, 1, 'build', 'started'), ev(G, 2, 'gate', 'failed', { next: 'approve', reasons: ['budget reached ($6, 1 tokens, reported)'] }),
    ev('acme/shop#5', 0, 'intake', 'started'), ev('acme/shop#5', 1, 'gate', 'failed', { next: 'build', reasons: ['code failed'] }), // loops back: the factory's, not yours
    ev('acme/shop#6', 0, 'intake', 'started'), ev('acme/shop#6', 1, 'approve', 'decided', { action: 'merge' }), ev('acme/shop#6', 2, 'approve', 'merged'),
    ev('acme/shop#7', 0, 'intake', 'started'), ev('acme/shop#7', 1, 'intake', 'rejected', { reason: 'out of scope' }),
  ];
  const got = list(events);
  assert.deepEqual(got.map((i) => [i.run, i.state, i.since]), [[G, 'failed', at(2)], [A, 'awaiting-approval', at(3)], [N, 'needs-info', at(4)], [E, 'escalated', at(7)]]);
  const e = got.at(-1);
  assert.equal(e.title, 'Fix checkout', 'no bidi or control characters');
  assert.deepEqual(e.why, ['security failed', 'loop cap 3 reached']);
  assert.deepEqual(e.findings, ['security: token logged in plain text'], 'open findings only, one line each, cleaned');
  assert.deepEqual([e.url, e.pr, e.approvable, e.key], ['https://github.com/acme/shop/issues/1', 'https://github.com/acme/shop/pull/9', false, `${E}|escalated`]);
  assert.deepEqual(got.find((i) => i.run === N).why, ['Which page?', 'How slow?']);
  assert.equal(got.find((i) => i.run === N).url, undefined, 'only https links');
  assert.deepEqual(got.find((i) => i.run === A).approvable, false, 'a GitHub Issues spec is answered on the issue');
  assert.deepEqual(got.find((i) => i.run === G).why, ['budget reached ($6, 1 tokens, reported)']);
  // decided escalate, not yet recorded escalated: waits already. A later decision or a merge takes it off.
  const decidedOnly = [ev(E, 0, 'intake', 'started'), ev(E, 1, 'approve', 'decided', { action: 'escalate', reasons: ['x'] })];
  assert.deepEqual(list(decidedOnly).map((i) => [i.state, i.key]), [['escalated', `${E}|escalated`]]);
  assert.deepEqual(list([...decidedOnly, ev(E, 2, 'approve', 'escalated')]).map((i) => [i.key, i.since]), [[`${E}|escalated`, at(2)]], 'recorded escalated: the same wait, one notification');
  assert.deepEqual(list([...events.filter((x) => x.run === E), ev(E, 9, 'approve', 'merged', { by: 'human' })]), []);
  // waiting again after a resume: the same key, a new since (the desktop notifies again: the run left its list in between)
  const again = list([...events.filter((x) => x.run === N), ev(N, 5, 'intake', 'started'), ev(N, 8, 'intake', 'needs-info', { questions: ['And on mobile?'] })]);
  assert.deepEqual(again.map((i) => [i.key, i.since, i.why]), [[`${N}|needs-info`, at(8), ['And on mobile?']]]);
  assert.deepEqual(inbox([{ ...derive(events)[E], archived: true }]), [], 'an archived summary is finished');
});

test('a local spec: approvable in the inbox until answered; reject goes through decideSpec, and a rejected spec never passes', () => {
  const d = path.join(root, 'app'); fs.mkdirSync(d); g(d, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(d, 'a.txt'), 'a\n'); g(d, 'add', '.'); g(d, 'commit', '-qm', 'init');
  sync('local/app', d);
  const put = (title, spec) => {
    const run = `local/app#${newItem({ git: (...a) => g(d, ...a.slice(2)) }, { path: d, title }).id}`;
    intake(run);
    fs.mkdirSync(runDir(run), { recursive: true }); fs.writeFileSync(path.join(runDir(run), 'spec.md'), spec);
    record(run, 'spec', 'awaiting-approval', { spec: 'one line', reasons: ['author association "NONE" is not trusted'] });
    return run;
  };
  const R = put('Pricing copy', '# Goal\n\nFix the typo.\n');
  const live = () => inbox(Object.values(derive(read())));
  assert.deepEqual(live().map((i) => [i.run, i.state, i.approvable]), [[R, 'awaiting-approval', true]]);
  const { sha } = specPending(R);
  // the typed confirmation is the project, and core compares it; a stale sha is refused
  assert.throws(() => decideSpec(R, sha, 'reject', { channel: 'desktop', ask: () => 'local/other' }), /not rejected: what you typed did not match local\/app/);
  assert.throws(() => decideSpec(R, 'f'.repeat(64), 'reject', { ask: () => 'local/app' }), /spec changed while it was shown to you: nothing was rejected/);
  assert.throws(() => decideSpec(R, sha, 'merge', { ask: () => 'local/app' }), /decision must be approve\|reject/);
  process.env.CLAUDECODE = '1';
  try { assert.throws(() => decideSpec(R, sha, 'reject', { ask: () => 'local/app' }), /approving a spec must come from you, not from an agent session/); } finally { delete process.env.CLAUDECODE; }
  assert.deepEqual(read().filter((e) => e.run === R && e.status === 'decided'), [], 'nothing recorded by a refusal');
  const out = decideSpec(R, sha, 'reject', { channel: 'desktop', ask: () => ' local/app\n' });
  assert.deepEqual(out, { run: R, decision: 'reject', by: os.userInfo().username, via: 'local', channel: 'desktop' });
  const [e] = read().filter((x) => x.run === R && x.status === 'decided');
  assert.deepEqual([e.stage, e.decision, e.via, e.channel, e.specSha], ['spec', 'reject', 'local', 'desktop', sha]);
  assert.deepEqual(live(), [], 'answered: off the inbox');
  assert.deepEqual(approval(R), { decision: 'reject', by: os.userInfo().username }, "the skill's reject branch reads it");
  assert.throws(() => specPending(R), /spec is already rejected/);
  assert.throws(() => record(R, 'spec', 'passed'), /spec can't pass: you rejected it/);
  assert.throws(() => F(['event', R, 'build', 'started', '-']), (x) => /its spec has not passed/.test(x.stderr));
  record(R, 'intake', 'rejected', { reason: 'the owner rejected the spec' });
  assert.equal(getRun(R).outcome, 'rejected');
  // F approve RUN --reject: the same writer, typed at the terminal
  const S = put('Footer', '# Goal\n\nFooter.\n');
  assert.equal(approveSpec(S, (p) => /Type ([0-9a-f]{7}) to reject/.exec(p)[1], 'reject').decision, 'reject');
  assert.throws(() => record(S, 'spec', 'passed'), /you rejected it/);
  assert.throws(() => F(['approve', S, '--nope']), (x) => /usage: approve <owner\/repo#N> \[--merge\|--reject\]/.test(x.stderr));
});

test('review 3: one wait, one key: a gate sent to approve, decided escalate, then recorded escalated', () => {
  const R = 'acme/one#1', base = [ev(R, 0, 'intake', 'started'), ev(R, 1, 'build', 'started'), ev(R, 2, 'gate', 'failed', { next: 'approve', reasons: ['loop cap 3 reached'] })];
  const steps = [base, [...base, ev(R, 3, 'approve', 'decided', { action: 'escalate', reasons: ['x'] })], [...base, ev(R, 3, 'approve', 'decided', { action: 'escalate', reasons: ['x'] }), ev(R, 4, 'approve', 'escalated')]];
  assert.deepEqual(steps.map((e) => list(e).map((i) => [i.state, i.key])), [[['failed', `${R}|escalated`]], [['escalated', `${R}|escalated`]], [['escalated', `${R}|escalated`]]]);
  // and F comment asking again for the spec it posted (postedSha) is the same wait
  const A = 'acme/one#2', asked = [ev(A, 0, 'intake', 'started'), ev(A, 1, 'spec', 'awaiting-approval', { spec: 'x' })];
  assert.equal(list(asked)[0].key, list([...asked, ev(A, 2, 'spec', 'awaiting-approval', { spec: 'x', postedSha: 'f'.repeat(64) })])[0].key);
});

test('review 4: nothing is cut before the published page scrubs a local user out of a reason', () => {
  const R = 'acme/pub#1', long = `${'a'.repeat(280)}: rule run.loops set by pat-desk-user (local, unverified)`;
  record(R, 'intake', 'started', { title: 'Public' });
  record(R, 'gate', 'failed', { next: 'approve', reasons: [long] });
  assert.equal(inbox(Object.values(derive(read()))).find((i) => i.run === R).why[0], long, 'kept whole in F');
  const pub = artifact(page({}, { sheet: true, publish: true }));
  assert.ok(pub.includes('acme/pub#1'), 'the run is published');
  assert.ok(!pub.includes('pat-desk-user'), 'the OS user name is not');
});
