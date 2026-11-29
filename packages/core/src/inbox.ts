// The escalation inbox: every run that waits for a person, read off derive()'s runs (no state of its own). The page, the
// desktop app's notifications and its tray count all read this one list. Item text is untrusted (an issue's title, a
// reviewer's finding, intake's questions): every string leaves here through line(), one line without control or bidi characters.
import { blocking } from './constants.ts';
import { line, needsF, pending } from './approve.ts';
import { thisRun } from './derive.ts';
import type { FactoryEvent, Run } from './types.ts';

export type InboxState = 'escalated' | 'awaiting-approval' | 'needs-info' | 'failed';
export interface InboxItem {
  run: string; state: InboxState; title: string; url?: string; pr?: string;
  /** the decision's, the ask's or the gate's reasons; intake's questions on needs-info */
  why: string[];
  /** the current iteration's open (undismissed high or medium) findings, "axis: issue" */
  findings: string[];
  /** when the run entered this state: how long it has waited */
  since: string;
  /** a local item's spec, unanswered: the desktop app may approve or reject it. A GitHub Issues spec is answered on the issue. */
  approvable: boolean;
  /** what a notification is deduped by: the run and its wait. Not since: deciding escalate and then recording it, or F comment
   *  asking again for the spec it posted, is the same wait; and a gate that sent the run to approve ends escalated, one wait too.
   *  A run that leaves the inbox and waits again is new (the desktop forgets it). */
  key: string;
}

// Never cut here: the published page scrubs a local user's name out of "set by NAME (local, unverified)", and a cut one escapes it. The page and the notification cut.
const text = (s: unknown) => line(s ?? '');
const texts = (xs: unknown) => (Array.isArray(xs) ? xs : xs === undefined ? [] : [xs]).map(text).filter(Boolean);
const https = (u: unknown) => typeof u === 'string' && u.startsWith('https://') ? u : undefined;
const last = (ev: FactoryEvent[], stage: string, status: string) => ev.findLast((e) => e.stage === stage && e.status === status);

/** Why the run waits, and since when; null when it doesn't wait for a person. */
function waiting(r: Run): Pick<InboxItem, 'state' | 'why' | 'since' | 'approvable'> | null {
  const ev = thisRun(r.events), at = (e?: FactoryEvent) => e?.ts ?? r.updated;
  if (r.outcome === 'escalated') return { state: 'escalated', why: texts(r.decision?.reasons), since: at(last(ev, 'approve', 'escalated')), approvable: false };
  if (r.outcome === 'awaiting-approval') {
    const { asked, said } = pending(r);
    if (said) return null; // answered: the run goes on (spec passed) or records intake rejected
    return { state: 'awaiting-approval', why: texts(asked?.reasons), since: at(asked), approvable: needsF(r.id) };
  }
  if (r.outcome === 'needs-info') { const e = last(ev, 'intake', 'needs-info'); return { state: 'needs-info', why: texts(e?.questions ?? e?.reason), since: at(e), approvable: false }; }
  if (r.outcome !== 'in-progress') return null;
  // decided escalate, before "approve escalated" is recorded: it waits for you already
  if (r.stage === 'approve' && r.status === 'decided' && r.decision?.action === 'escalate') return { state: 'escalated', why: texts(r.decision.reasons), since: r.updated, approvable: false };
  const gate = ev.findLast((e) => e.stage === 'gate');
  if (r.stage === 'gate' && r.status === 'failed' && gate?.next === 'approve') return { state: 'failed', why: texts(gate.reasons), since: at(gate), approvable: false };
  return null;
}

/** The runs waiting for a person, longest waiting first. Archived summaries are finished runs: never listed. */
export function inbox(runs: Run[]): InboxItem[] {
  const out: InboxItem[] = [];
  for (const r of runs) {
    if (r.archived) continue;
    const w = waiting(r);
    if (!w) continue;
    const findings = Object.entries(r.reviews?.[r.iteration] ?? {}).flatMap(([axis, x]) => (x.findings ?? []).filter(blocking).map((f) => text(`${axis}: ${f.issue}`)));
    out.push({ run: r.id, title: text(r.title), ...(https(r.url) && { url: r.url }), ...(https(r.pr) && { pr: r.pr }), ...w, findings: w.state === 'awaiting-approval' || w.state === 'needs-info' ? [] : findings, key: `${r.id}|${w.state === 'failed' ? 'escalated' : w.state}` });
  }
  return out.sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
}
