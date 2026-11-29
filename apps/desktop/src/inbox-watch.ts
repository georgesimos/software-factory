import fs from 'node:fs';
import path from 'node:path';
import { line } from '../../../packages/core/src/approve.ts';
import { UNSAFE } from '../../../packages/core/src/route.ts';
import type { InboxItem } from '../../../packages/core/src/inbox.ts';

// What the desktop app posts when a run newly waits for you, and when it looks. No Electron here (inbox-ui.ts wires it), so
// node --test drives it with a fake Notification. Its text is the run's (untrusted): one line, without control or bidi
// characters. Seen waits (inbox()'s key: run and state) persist in the app's own data
// dir, so a restart posts nothing it already did. With no file yet (first launch, or a new FACTORY_DIR) it only remembers:
// a first launch on a busy factory would otherwise post every old wait at once.
export interface Note { title: string; body: string; run?: string }
const SAID: Record<InboxItem['state'], string> = { escalated: 'escalated to you', 'awaiting-approval': 'waits for your spec approval', 'needs-info': 'needs info', failed: 'failed its gate' };
const MANY = 3, ANY_UNSAFE = new RegExp(UNSAFE.source, 'gu');
const say = (s: string) => line(s).replace(ANY_UNSAFE, ' ').replace(/\s+/g, ' ').trim(); // line() and the page's safe(): no format character at all

/** The notifications for items not seen before: one each, or one summary when more than MANY arrive at once. */
export function notesFor(fresh: InboxItem[]): Note[] {
  if (fresh.length > MANY) return [{ title: `${fresh.length} runs wait for you`, body: say(fresh.map((i) => i.run).slice(0, 5).join(', ') + (fresh.length > 5 ? ', …' : '')) }];
  return fresh.map((i) => ({ title: say(`${i.run} ${SAID[i.state]}`).slice(0, 200), body: say([i.title, i.why?.[0]].filter(Boolean).join(' · ')).slice(0, 200), run: i.run }));
}

const readSeen = (file: string) => { try { const x = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(x) ? new Set(x.map(String)) : null; } catch { return null; } };

/** One look: count every waiting run, post the new ones, remember what waits now (so a run that leaves and waits again is new). */
export function checker({ file, list, post, count }: { file: string; list: () => InboxItem[]; post: (n: Note) => void; count: (n: number) => void }) {
  return () => {
    let items: InboxItem[];
    try { items = list(); } catch (e) { console.error(`factory desktop: inbox not read: ${(e as Error).message}`); return; } // a line mid-write: the next look
    count(items.length);
    const seen = readSeen(file), keys = items.map((i) => i.key);
    if (seen) for (const n of notesFor(items.filter((i) => !seen.has(i.key)))) post(n);
    if (seen && seen.size === keys.length && keys.every((k) => seen.has(k))) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(keys)); fs.renameSync(`${file}.tmp`, file); }
    catch (e) { console.error(`factory desktop: inbox state not saved: ${(e as Error).message}`); }
  };
}

/** Looks when events.jsonl in `dir` changes (fs.watch on the folder: the log may not exist yet), and every `every` ms anyway:
 *  fs.watch misses changes on some file systems. Returns stop(). */
export function watchLog(dir: string, look: () => void, { every = 30_000, watch = fs.watch }: { every?: number; watch?: typeof fs.watch } = {}) {
  let w: fs.FSWatcher | undefined, soon: ReturnType<typeof setTimeout> | undefined;
  const later = () => { clearTimeout(soon); soon = setTimeout(look, 250); }; // record() appends, then renders dashboard.html: one look
  const arm = () => {
    if (w) return;
    try { w = watch(dir, (_e, f) => { if (!f || String(f) === 'events.jsonl') later(); }); w.on('error', () => { w?.close(); w = undefined; }); } catch { /* no folder yet: the poll arms it */ }
  };
  arm(); look();
  const t = setInterval(() => { arm(); look(); }, every);
  return () => { clearInterval(t); clearTimeout(soon); w?.close(); };
}
