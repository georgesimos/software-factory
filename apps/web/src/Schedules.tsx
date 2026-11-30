import { Badge, Button, Input, formatClock, type Tone } from '@software-factory/design-system';
import { useState } from 'react';
import { post } from './data.ts';
import { safe } from './Inbox.tsx';

// A project's schedules (#157), from GET /api/state: read-only. Adding one is typed at your own terminal (F schedule add), never
// here. Remove only asks: the desktop app's main process shows F's reading of the schedule in its own dialog and removes it;
// plain F ui gets the terminal command. The server sends no path, OS user or host name; text is still only rendered as text.
export interface ScheduleRow {
  id: string; repo?: string; mode?: string; every?: string; keepAwake?: boolean; installed?: boolean; broken?: boolean;
  last?: { at?: string; ended?: string; result?: string; exit?: number | null; why?: string } | null;
}
export interface SchedulesData { macos?: boolean; list?: ScheduleRow[]; error?: string }
const TONE: Record<string, Tone> = { ok: 'ok', failed: 'bad', skipped: 'warn' };

function Row({ s, token, desktop }: { s: ScheduleRow; token?: string; desktop?: boolean }) {
  const [reason, setReason] = useState(''), [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const ask = async () => {
    try { await post('/schedules/remove', { id: s.id, reason: reason.trim() }, token!); setSaid({ text: 'Confirm it in the app’s dialog: nothing is removed until you do.' }); }
    catch (e) { setSaid({ text: (e as Error).message, bad: true }); }
  };
  const l = s.last;
  return (
    <li>
      <div className="web-inbox-h">
        <b>{safe(s.mode)} every {safe(s.every)}{s.keepAwake ? ' · keeps the Mac awake' : ''}</b>
        {s.installed === false ? <Badge tone="bad">Not installed</Badge> : null}
      </div>
      {s.broken ? <p className="web-pl-said" data-bad>The LaunchAgent is there, but its agent can’t start: F schedule list says why.</p> : null}
      <p className="web-pl-said">{l ? <>Last tick <time dateTime={l.at}>{formatClock(l.at)}</time> <Badge tone={TONE[l.result ?? ''] ?? 'idle'}>{safe(l.result)}</Badge>{l.why ? ` ${safe(l.why)}` : ''}</> : 'No tick yet.'}</p>
      {token && desktop ? (
        <form className="web-pl-row" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <Input aria-label="Reason for removing it" value={reason} placeholder="Reason (required)" onChange={(e) => setReason(e.target.value)} />
          <Button size="sm" variant="ghost" type="submit" disabled={!reason.trim()}>Remove…</Button>
        </form>
      ) : <p className="web-pl-said">Remove it at your own terminal: <code>F schedule remove {safe(s.id)} --reason "…"</code></p>}
      {said ? <p className="web-pl-said" data-bad={said.bad || undefined} role="status">{safe(said.text)}</p> : null}
    </li>
  );
}

export function Schedules({ schedules: S, project, token, desktop }: { schedules?: SchedulesData; project: string; token?: string; desktop?: boolean }) {
  if (!S || typeof S !== 'object') return null; // F render's file and the Artifact carry none
  const list = (Array.isArray(S.list) ? S.list : []).filter((s) => s && typeof s.id === 'string' && s.repo === project);
  return (
    <section className="web-rlog" aria-label="Schedules">
      <h2 className="sf-label">Schedules</h2>
      {S.macos === false ? <p className="web-pl-said">Scheduling is macOS-only: F schedule writes a LaunchAgent. Elsewhere, run the factory from cron, a systemd timer or Task Scheduler.</p>
        : S.error ? <p className="web-pl-said" data-bad>{safe(S.error)}</p>
        : list.length ? <ul className="web-inbox-list">{list.map((s) => <Row key={s.id} s={s} token={token} desktop={desktop} />)}</ul>
        : <p className="web-pl-said">None. Schedules are added at your own terminal: <code>F schedule add {safe(project)} next --every 1h</code></p>}
    </section>
  );
}
