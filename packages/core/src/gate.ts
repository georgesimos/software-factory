import path from 'node:path';
import { CAP, COST_CAP, DOCS, MAX_DIFF, SEO, SOURCE, TEST, TRUSTED, UI, blocking, byText, isLocal, sensitive } from './constants.ts';
import { budget, budgetWhy, thisRun } from './derive.ts';
import { AXIS_WHEN, BUILTIN_AXES, LOCKED_STEPS, isObj } from './skills.ts';
import { runCaps } from './rules.ts';
import { pick, routeText, type Slot } from './route.ts';
import { customCheck } from './custom.ts';
import type { AxisReview, Deploy, LocalChecks, Metrics, Rule, Run } from './types.ts';

/** An extra review axis from skills.json: added when a changed file matches one of its globs. */
export interface ExtraAxis { axis: string; when: string[] }
/** What facts() reads from GitHub (github.ts), or {} for an imported run. */
export interface Facts {
  association?: string; autoMerge?: boolean; checks?: string; additions?: number; deletions?: number; files?: string[];
  /** runCapsOf(): the caps of the pipeline the run is on now, read live (§7.5); the meet with r.route's is decide's. */
  pipelineCaps?: { loops: number; budgetUsd: number };
  /** The host listed fewer files than the change has: then no files term holds, and decide escalates. */
  filesTruncated?: boolean;
  /** pipelines §3-§4, read live: each slot's configured custom steps (for a slot F steps never recorded), the steps due on this
   *  change (spec.after's, and build.after's whose when matches files), and the checks pipelinePass dropped (droppedFor). */
  custom?: { live: Record<Slot, string[]>; due: string[]; dropped: string[] };
  rules?: Record<string, Rule>; deploys?: Deploy[];
  /** The CI provider that gave checks (absent: github-actions, as before providers); ciDetail: its one-line why; ciBroken: it
   *  couldn't answer (unknown, wrong host, threw), which escalates under every ci rule; host: the project's (absent: github). */
  ci?: string; ciDetail?: string; ciBroken?: string; host?: string; trustBroken?: string;
  /** trustBroken only because the item's tracker has no verifiable author (a git project's local tracker): approvable (D4). */
  unverifiable?: boolean;
  /** F merge's look at the change request: not open, not the run's own branch, or its head isn't the reviewed commit. */
  headBroken?: string;
}

/** F's own checks (F checks) on sha against the checks.commands rule: pass only on that commit, with that command list, every
 *  exit 0. decide() and the local CI provider both judge them here. */
export function localResult(lc: LocalChecks | undefined, cmds: unknown, sha: string | undefined): { state: 'pass' | 'fail' | 'none'; text: string } {
  const short = (s: string | undefined) => String(s || 'none').slice(0, 7);
  const failing = (lc?.commands || []).filter((c) => c.exit !== 0).map((c) => c.cmd);
  return !Array.isArray(cmds) || !cmds.length ? { state: 'none', text: 'no checks.commands rule, so nothing was checked' }
    : !lc ? { state: 'none', text: 'Local checks: not run ("F checks")' }
    : !sha || lc.sha !== sha ? { state: 'none', text: `Local checks: ran on ${short(lc.sha)}, not the reviewed commit ${short(sha)}` }
    : JSON.stringify((lc.commands || []).map((c) => c.cmd)) !== JSON.stringify(cmds) ? { state: 'none', text: 'Local checks: ran a different command list than the checks.commands rule now has' }
    : lc.state !== 'pass' || failing.length ? { state: 'fail', text: `Local checks: fail (${failing.join(', ') || 'unknown'})` }
    : { state: 'pass', text: `Local checks: pass (${cmds.join(', ')})` };
}

// off: the steps.off list F axes resolved for this run (review.<axis>). A locked axis is never dropped, whatever the list says.
// on: the axes a pipeline the run met always reviews (axes.on, pipelines §7.1); they only add, and steps.off never drops them.
export function axesFor(files: string[], extra: ExtraAxis[] = [], off: string[] = [], forced: string[] = []) {
  const on = { ui: UI, seo: SEO, docs: DOCS };
  const axes: string[] = BUILTIN_AXES.filter((a) => AXIS_WHEN[a] === 'always' || files.some((f) => on[AXIS_WHEN[a] as keyof typeof on].test(f))); // skills.ts's table, which the Pipelines page shows
  for (const x of extra) if (files.some((f) => x.when.some((g) => path.matchesGlob(f, g)))) axes.push(x.axis); // user axes only add, never replace. shortcut: path.matchesGlob needs Node >= 22.5 (experimental before 24); swap in a small glob regex if older Node matters
  const kept = axes.filter((a) => !off.includes(`review.${a}`) || LOCKED_STEPS.includes(`review.${a}`));
  return [...kept, ...BUILTIN_AXES.filter((a) => forced.includes(`review.${a}`) && !kept.includes(a))];
}
// Loop-backs re-review only what the new commits touch, plus every axis that failed last time.
export function reviewAxes(r: Run, files: string[], extra: ExtraAxis[] = [], off: string[] = [], on: string[] = []) {
  const prev = Math.max(-1, ...Object.keys(r.axes || {}).map(Number).filter((i) => i < r.iteration));
  // prev is one of r.axes' keys
  const failed = prev < 0 ? [] : ((r.axes as Record<number, string[]>)[prev] as string[]).filter((a) => r.reviews[prev]?.[a]?.verdict !== 'passed');
  return [...new Set([...axesFor(files, extra, off, on), ...failed])];
}
// caps: runCaps() of the project's rules; the built-in ones when none apply. live: each slot's configured custom steps (custom.ts).
export function gate(r: Run, caps = { loops: CAP, budgetUsd: COST_CAP }, live: Partial<Record<Slot, string[]>> = {}) {
  // Custom steps first (pipelines §3): one with no result doesn't refuse, which would strand the run: it fails to approve, which escalates.
  const c = customCheck(r, live);
  if (c.missing.length) return { status: 'failed', next: 'approve', reasons: c.missing.map((id) => `custom step ${id} has no result`) };
  const expected = r.axes?.[r.iteration];
  if (!expected) throw new Error(`no review axes recorded for iteration ${r.iteration}; run "axes" first`);
  const rev = r.reviews[r.iteration] || {};
  const missing = expected.filter((a) => !rev[a]);
  if (missing.length) throw new Error(`missing review verdicts: ${missing.join(', ')}`);
  const failed = expected.filter((a) => (rev[a] as AxisReview).verdict !== 'passed'); // none missing: checked above
  if (!failed.length && !c.failed.length) return { status: 'passed', next: 'approve', reasons: [`all axes passed: ${expected.join(', ')}${c.passed.length ? `; custom steps passed: ${c.passed.join(', ')}` : ''}`] };
  const findings = failed.flatMap((a) => (rev[a] as AxisReview).findings.filter(blocking));
  const route = findings.some((f) => f.route === 'spec') || c.failed.some((x) => x.slot === 'spec.after') ? 'spec' : 'build'; // a custom failure goes back by its slot
  const reasons = [...failed.map((a) => `${a}: ${(rev[a] as AxisReview).findings.filter(blocking).length} blocking finding(s)`), ...c.failed.map((x) => `custom step ${x.id} (${x.slot}) failed: back to ${x.slot === 'spec.after' ? 'spec' : 'build'}`)];
  if (r.iteration >= caps.loops) return { status: 'failed', next: 'approve', reasons: [...reasons, `loop cap ${caps.loops} reached${caps.loops < CAP ? ' (rule run.loops)' : ''}`] };
  const b = budget(r, caps.budgetUsd);
  if (b.over) return { status: 'failed', next: 'approve', reasons: [...reasons, `budget reached ${budgetWhy(b)}`] };
  return { status: 'failed', next: route, reasons };
}
// Default is escalate: merge only when every condition holds. await-approval (local-first §0 D4), on the git host only: every reason
// left is one that F approve RUN --merge may clear, auto-merge off or an author nobody can verify; it merges only with that approval
// of exactly the reviewed commit. On GitHub every reason escalates, auto-merge off (D1) included: the human merges in GitHub.
export function decide(r: Run, f: Facts) {
  if (r.imported) return { action: 'escalate', reasons: [`imported ${r.source || ''} run: the factory did not spec or build it`] };
  const why: string[] = [], asks: string[] = [], git = (f.host ?? 'github') !== 'github';
  const assoc = Object.hasOwn(f, 'association') ? f.association : r.association; // facts() reads it live from the tracker; its null is never intake's
  if (f.trustBroken) (git && f.unverifiable ? asks : why).push(f.trustBroken); // the tracker can't say: never intake's recorded association instead
  else if (!TRUSTED.includes(assoc)) (git ? asks : why).push(`author association "${assoc || 'unknown'}" is not trusted`);
  if (r.originAssociation && !TRUSTED.includes(r.originAssociation)) (git ? asks : why).push(`split from ${r.origin}, whose author "${r.originAssociation}" is not trusted`);
  if (f.autoMerge !== true) (git ? asks : why).push(git ? 'auto-merge is turned off for this project: it merges once you approve the reviewed commit (F approve RUN --merge)'
    : 'auto-merge is turned off for this project: merge the PR in GitHub yourself (F sync records it)'); // GitHub: a human merges there; the typed approval is a speed bump an agent can clear
  if (f.headBroken) why.push(f.headBroken);
  const expected = r.axes?.[r.iteration] || [];
  const rev = r.reviews[r.iteration] || {};
  const notPassed = expected.filter((a) => rev[a]?.verdict !== 'passed');
  if (!expected.length) why.push('no reviews recorded');
  if (notPassed.length) why.push(`axes not passed: ${notPassed.join(', ')}`);
  // CI: required unless a rule says otherwise. Not required never means green: F's own local checks on the reviewed commit stand in, or the run escalates.
  const pol = f.rules || {}, ci = pol.ci?.value || 'required', cmds = pol['checks.commands']?.value;
  const by = (x: Rule) => `set by ${byText(x)} on ${String(x.setAt).slice(0, 10)}: ${x.reason}`;
  if (f.ciBroken) why.push(f.ciBroken); // fail closed, even under ci=skip: a provider that can't answer never reads as fine
  else if (ci === 'required' && f.checks !== 'pass') why.push(`CI checks are "${f.checks ?? 'unknown'}"${f.ciDetail ? ` (${f.ci ?? 'github-actions'}: ${f.ciDetail})` : ''}`);
  // CI provider local passes on checks.commands: on a verified host, that rule must come from a verified login too
  if ((f.host ?? 'github') === 'github' && f.ci === 'local' && f.checks === 'pass' && pol['checks.commands'] && isLocal(pol['checks.commands']))
    why.push(`rule checks.commands was set by ${byText(pol['checks.commands'])}: CI provider local passes on it, and on a GitHub project that needs a verified login (gh auth login) before the factory merges on its own`);
  // A rule that relaxes CI counts only from a verified login: a local (OS user) one is recorded and shown, never merged on.
  // Only when the merge relies on it: with GitHub CI green, the relaxation changes nothing.
  if (f.checks !== 'pass') for (const [k, x] of [[`ci=${ci}`, ci !== 'required' && pol.ci], ['checks.commands', ci !== 'required' && cmds && pol['checks.commands']]] as const)
    if (x && isLocal(x)) why.push(`rule ${k} was set by ${byText(x)}: a rule that relaxes CI needs a verified login (gh auth login) before the factory merges on its own`);
  const ruleNote = ci === 'required' ? null : `CI not required by rule ci=${ci}, ${by(pol.ci as Rule)}${ci === 'advisory' ? ` (CI is "${f.checks ?? 'unknown'}")` : ''}`;
  let local = null;
  if (ci !== 'required' || cmds) {
    const l = localResult(r.localChecks, cmds, r.reviewedSha);
    local = { ok: l.state === 'pass', text: l.text };
  }
  const ciLine = [ruleNote, local?.text].filter(Boolean).join('. ');
  if (local && !local.ok) why.push(ciLine);
  const lines = (f.additions || 0) + (f.deletions || 0), cap = Math.min(MAX_DIFF, (pol.diffCap?.value ?? MAX_DIFF) as number);
  if (lines > cap) why.push(`diff is ${lines} lines (max ${cap}${cap < MAX_DIFF ? ` by rule diffCap, ${by(pol.diffCap as Rule)}` : ''})`);
  const sens = (f.files || []).filter(sensitive);
  if (sens.length) why.push(`touches sensitive paths: ${sens.join(', ')}`);
  const rc = runCaps(pol), caps = { loops: Math.min(rc.loops, r.route?.caps.loops ?? CAP, f.pipelineCaps?.loops ?? CAP), budgetUsd: Math.min(rc.budgetUsd, r.route?.caps.budgetUsd ?? COST_CAP, f.pipelineCaps?.budgetUsd ?? COST_CAP) }; // §7.5: only ever the lowest
  if (r.iteration > caps.loops) why.push(`iteration ${r.iteration} exceeds cap ${caps.loops}${caps.loops < CAP ? ' (rule run.loops)' : ''}`);
  const b = budget(r, caps.budgetUsd);
  if (b.over) why.push(`run budget exceeded ${budgetWhy(b)}`);
  const src = (f.files || []).filter((p) => SOURCE.test(p) && !TEST.test(p));
  if (src.length && !(f.files || []).some((p) => TEST.test(p))) why.push(`source changed (${src.length} file(s)) with no test change`);
  if (!r.pr) why.push('no PR recorded');
  if (!r.reviewedSha) why.push('no reviewed commit recorded'); // merge() merges exactly that commit: without it, a "merge" decision could never happen
  if (ciLine && local?.ok && why.length) why.push(ciLine); // context: this escalation happened under a CI rule
  // Rule deploy.preview: a ready preview of the reviewed commit from any web-deploy connector (only the normalized fields count).
  const pv = pol['deploy.preview']?.value || 'off', notes: string[] = [];
  if (pv !== 'off') {
    const sha = r.reviewedSha, hit = sha && (f.deploys ?? r.deploys ?? []).find((d) => d.kind === 'web-deploy' && d.env === 'preview' && d.state === 'ready' && d.sha === sha && /^https:\/\//.test(d.url || ''));
    const line = hit ? `preview ready: ${hit.url} (${hit.connector})` : `no ready preview deploy for the reviewed commit ${String(sha || 'none').slice(0, 7)} (rule deploy.preview=${pv}, ${by(pol['deploy.preview'] as Rule)})`;
    (!hit && pv === 'required' ? why : notes).push(line); // advisory: shown, never blocking
  }
  // steps.off (pipelines §6): every review this run's F axes dropped, from the run's own record (never the live rule, which
  // may be gone by now), with who turned it off and why. On GitHub, a local user's rule never counts toward a merge (§5).
  const offs = thisRun(r.events)
    .filter((e) => e.stage === 'review' && e.status === 'started' && Array.isArray(e.dropped) && e.dropped.length && isObj(e.offRule));
  const seen = new Set<string>();
  for (const e of offs) {
    const o = e.offRule as { reason?: string; by?: string; local?: boolean; scope?: string; route?: string };
    const line = `${o.route ? `${o.route}: ` : ''}${(e.dropped as string[]).join(', ')} off by rule steps.off${o.scope ? ` on ${o.scope}` : ''}, set by ${o.by}: ${o.reason}`;
    if (!seen.has(line)) { seen.add(line); notes.push(line); }
    if (o.local && !git && !why.some((w) => w.startsWith('rule steps.off'))) why.push(`rule steps.off was set by ${o.by}: a rule that removes a review needs a verified login (gh auth login) before the factory merges on its own`);
  }
  // The pick (§7.4, §7.6): name the pipeline when it isn't the default; a routing rule a local user set never counts toward a merge on GitHub.
  const rt = r.route;
  if (rt && rt.pipeline !== 'default' && !notes.some((n) => n.startsWith(`pipeline ${rt.pipeline}`))) notes.unshift(routeText(rt));
  if (f.filesTruncated) why.push(`the PR's file list is cut down (${f.files?.length ?? 0} listed): the pick and the sensitive-path check can't see every file`);
  // the pick, run again on the reviewed change: F axes may have picked on other files, or before a push changed it
  const size = f.additions !== undefined && f.deletions !== undefined ? f.additions + f.deletions : null;
  const now = rt && pick(r.id.split(/[#:@]/)[0] as string, { labels: rt.facts?.labels ?? [], files: f.files ?? [], diffLines: size, truncated: !!f.filesTruncated });
  if (rt && now) {
    if (now.pipeline !== rt.pipeline || now.set !== rt.set) why.push(`the pick no longer holds: ${routeText(rt)} was picked, but the reviewed change picks ${routeText(now)} (${f.files?.length ?? 0} files, ${size ?? 'unknown'} lines): it is never merged on a stale pick`);
  }
  if ((rt?.local || now?.local) && !git) why.push('rule match or pipelines was set by a local user (unverified): routing needs a verified login (gh auth login) before the factory merges on its own');
  // Custom steps (pipelines §3-§4): every one due on the reviewed change passed, from the run's own records; a dropped list or
  // duplicate never merges silently. The due list is read again from fresh facts, so a push after F steps can't skip one.
  const cc = customCheck(r, f.custom?.live);
  for (const id of cc.missing) why.push(`custom step ${id} has no result`);
  for (const x of cc.failed) why.push(`custom step ${x.id} (${x.slot}) failed`);
  for (const [id, sha] of Object.entries(cc.builtOn)) if (!sha || sha !== r.reviewedSha) why.push(`custom step ${id} passed on ${sha ? sha.slice(0, 7) : 'no recorded commit'}, not on the reviewed commit ${r.reviewedSha ? String(r.reviewedSha).slice(0, 7) : '(none recorded)'}`);
  for (const id of f.custom?.due ?? []) if (!cc.passed.includes(id) && !cc.missing.includes(id) && !cc.failed.some((x) => x.id === id)) why.push(`custom step ${id} is due on the reviewed change but has no passing result`);
  for (const w of f.custom?.dropped ?? []) why.push(`${w}: a check the owner asked for is missing, so the factory doesn't merge on its own`);
  if (why.length) return { action: 'escalate', reasons: [...why, ...asks, ...notes] };
  const yes = r.reviewedSha && r.events?.findLast((e) => e.stage === 'approve' && e.status === 'passed' && e.sha === r.reviewedSha); // only a git project has asks
  if (asks.length && !yes) return { action: 'await-approval', reasons: [...asks, ...notes] };
  const ok = asks.length && yes ? [`merge approved by ${byText(yes)} for ${String(r.reviewedSha).slice(0, 7)}: ${asks.join('; ')}`] : [];
  return ciLine ? { action: 'merge', reasons: [`trusted author, all axes passed, tests changed, ${lines}-line diff, no sensitive paths`, ...(ci === 'required' ? ['CI green'] : []), ciLine, ...ok, ...notes] }
    : { action: 'merge', reasons: [`trusted author, all axes passed, CI green, tests changed, ${lines}-line diff, no sensitive paths`, ...ok, ...notes] };
}
// Before building: untrusted authors and sensitive planned files need a human to approve the spec.
export function risk(r: Run, plannedFiles: string[]) {
  const reasons = [];
  if (!TRUSTED.includes(r.association)) reasons.push(`author association "${r.association || 'unknown'}" is not trusted`);
  if (r.originAssociation && !TRUSTED.includes(r.originAssociation)) reasons.push(`split from ${r.origin}, whose author is not trusted`);
  const sens = plannedFiles.filter(sensitive);
  if (sens.length) reasons.push(`plans to touch sensitive paths: ${sens.join(', ')}`);
  return { risky: reasons.length > 0, reasons };
}
export function metrics(runs: Run[]): Metrics {
  const count = (o: string) => runs.filter((r) => r.outcome === o).length;
  const humanMerged = runs.filter((r) => r.outcome === 'merged' && r.humanMerge).length; // escalated, then merged on GitHub by a human (#21)
  const merged = count('merged') - humanMerged, escalated = count('escalated') + humanMerged; // merge rate = the factory's own merges
  const built = runs.filter((r) => !r.imported && ['merged', 'escalated'].includes(r.outcome));
  const cycles = built.map((r) => r.durationMs).sort((a, b) => a - b);
  const reverts = runs.filter((r) => r.reverted && !r.humanMerge).length; // of the factory's own merges, like the rate's denominator
  const spent = (r: Run) => r.burn?.total || { tokens: r.tokens || 0, costUsd: r.costUsd ?? null };
  const costUsd = +runs.reduce((s, r) => s + (spent(r).costUsd || 0), 0).toFixed(2);
  const tokens = runs.reduce((s, r) => s + spent(r).tokens, 0);
  const byStage: Record<string, number> = {};
  for (const r of runs) for (const [k, c] of Object.entries(r.burn?.byStage || {})) byStage[k] = (byStage[k] || 0) + c.tokens;
  return {
    runs: runs.length, inProgress: count('in-progress'), merged, humanMerged, escalated, rejected: count('rejected'), needsInfo: count('needs-info'),
    closed: count('closed'), awaitingApproval: count('awaiting-approval'), split: count('split'),
    mergeRate: merged + escalated ? +(merged / (merged + escalated)).toFixed(3) : null,
    avgIterations: built.length ? +(built.reduce((s, r) => s + r.iteration, 0) / built.length).toFixed(2) : null,
    medianCycleMs: cycles[Math.floor(cycles.length / 2)] ?? null,
    reverts, revertRate: merged ? +(reverts / merged).toFixed(3) : null,
    costUsd, costPerMergeUsd: merged ? +(costUsd / merged).toFixed(2) : null,
    tokens, tokensPerMerge: merged ? Math.round(tokens / merged) : null, measuredRuns: runs.filter((r) => r.burn?.measured).length,
    stageShare: Object.fromEntries(Object.entries(byStage).map(([k, n]) => [k, tokens ? +(n / tokens).toFixed(3) : 0])),
  };
}
