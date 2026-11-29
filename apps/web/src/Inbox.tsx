import { Badge, Button, Dialog, EmptyState, formatClock, formatDuration, type Tone } from '@software-factory/design-system';
import { useEffect, useState } from 'react';
import { runHref } from './Board.tsx';
import { post } from './data.ts';

// The escalation inbox: every run that waits for you, as F lists it (core inbox(), in the page data). Its text is an issue's,
// a reviewer's or intake's: F already cleans it, and this page strips control and bidi characters again and only ever renders
// it as text. Approve and Reject only ask: the desktop app's main process shows the spec, asks you to type the project, and
// writes it. A GitHub Issues spec is answered on the issue; escalated runs get their links only (no merge from here).
export interface InboxItem {
  run: string; state: 'escalated' | 'awaiting-approval' | 'needs-info' | 'failed'; title?: string; url?: string; pr?: string;
  why?: string[]; findings?: string[]; since?: string; approvable?: boolean; key: string;
}
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
export const safe = (s: unknown) => String(s ?? '').replace(UNSAFE, ' ').slice(0, 300);
const https = (u: unknown) => (typeof u === 'string' && u.startsWith('https://') ? u : undefined);
const SAID: Record<InboxItem['state'], [string, Tone]> = { escalated: ['Escalated', 'bad'], 'awaiting-approval': ['Spec approval', 'warn'], 'needs-info': ['Needs info', 'warn'], failed: ['Failed gate', 'bad'] };

/** The page data's inbox, keeping only well-formed items. */
export const inboxOf = (x: unknown): InboxItem[] => (Array.isArray(x) ? x : []).filter((i): i is InboxItem => !!i && typeof i.run === 'string' && typeof i.key === 'string' && Object.hasOwn(SAID, i.state));

export function InboxSheet({ open, onClose, items, token, desktop, at }: { open: boolean; onClose: () => void; items: InboxItem[]; token?: string; desktop?: boolean; at?: string | null }) {
  const [said, setSaid] = useState<Record<string, { text: string; bad?: boolean }>>({});
  useEffect(() => { if (open && at) document.querySelector(`[data-inbox-run="${CSS.escape(at)}"]`)?.scrollIntoView?.({ block: 'center' }); }, [open, at]);
  const ask = async (run: string, decision: 'approve' | 'reject') => {
    try {
      await post('/inbox/spec', { run, decision }, token!);
      setSaid((s) => ({ ...s, [run]: { text: `Confirm it in the dialog the app opened: type the project to ${decision} the spec.` } }));
    } catch (e) { setSaid((s) => ({ ...s, [run]: { text: (e as Error).message, bad: true } })); }
  };
  return (
    <Dialog open={open} onClose={onClose} variant="sheet" title="Inbox" className="web-inbox" description="Runs that wait for you, longest first.">
      {items.length ? (
        <ul className="web-inbox-list">
          {items.map((i) => {
            const [label, tone] = SAID[i.state], waited = formatDuration(Date.now() - Date.parse(i.since ?? '')), issue = https(i.url), pr = https(i.pr), s = said[i.run];
            return (
              <li key={i.key} data-inbox-run={i.run} aria-current={at === i.run || undefined}>
                <div className="web-inbox-h">
                  <a href={runHref(i.run)} onClick={onClose}><b>{safe(i.run)}</b></a>
                  <Badge tone={tone}>{label}</Badge>
                  {waited ? <time dateTime={i.since} title={formatClock(i.since)}>waiting {waited.join('')}</time> : null}
                </div>
                {i.title ? <p className="web-inbox-t">{safe(i.title)}</p> : null}
                {i.why?.length ? <ul className="web-inbox-why" aria-label={i.state === 'needs-info' ? 'Questions' : 'Why'}>{i.why.map((w, n) => <li key={n}>{safe(w)}</li>)}</ul> : null}
                {i.findings?.length ? <ul className="web-inbox-why" aria-label="Open findings">{i.findings.map((f, n) => <li key={n}>{safe(f)}</li>)}</ul> : null}
                <div className="web-inbox-acts">
                  {issue ? <a href={issue} target="_blank" rel="noreferrer">Issue</a> : null}
                  {pr ? <a href={pr} target="_blank" rel="noreferrer">Pull request</a> : null}
                  {i.state === 'awaiting-approval' && i.approvable && token && desktop ? <>
                    <Button size="sm" variant="secondary" onClick={() => ask(i.run, 'approve')}>Approve…</Button>
                    <Button size="sm" variant="ghost" onClick={() => ask(i.run, 'reject')}>Reject…</Button>
                  </> : null}
                </div>
                {i.state === 'awaiting-approval' ? <p className="web-pl-said">{i.approvable
                  ? (desktop && token ? null : <>Answer it in the desktop app, or at your own terminal: <code>F approve {safe(i.run)}</code> (add <code>--reject</code> to reject).</>)
                  : <>Reply <code>/factory approve</code> or <code>/factory reject</code> on the issue.</>}</p> : null}
                {s ? <p className="web-pl-said" data-bad={s.bad || undefined} role="status">{safe(s.text)}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : <EmptyState title="Nothing waits for you">Escalated runs, specs waiting for approval, questions and failed gates show here.</EmptyState>}
    </Dialog>
  );
}
