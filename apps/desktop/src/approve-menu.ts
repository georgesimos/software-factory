import { approveSpecDesktop, awaitingSpecs, specPending, type SpecDecision } from '../../../packages/core/src/approve.ts';

// Run → Approve… (local-first §2.2 step 3): a local item's spec, approved in a native dialog that belongs to the main process
// alone. No IPC channel, preload or server route reaches it, so the page can't open it, and neither can an agent driving the
// page. Cancel is the default and the Escape answer. Like F approve, it's a speed bump, not a security boundary (approve.ts).
export interface Box { type?: 'none' | 'info' | 'error' | 'question' | 'warning'; title?: string; message: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number; noLink?: boolean }
export type ShowBox = (box: Box) => Promise<{ response: number }>;
const MAX_LIST = 8, MAX_SPEC = 3000;
const CMD = 'F approve RUN in your own terminal';

const SPEC_WORDS = { approve: ['Approve', 'Approving lets the run go on to build this spec. It doesn\'t merge anything.'],
  reject: ['Reject', 'Rejecting stops the run: it records the item as rejected. Nothing is merged or deleted.'] } as const;
/** The box that shows a waiting spec (specPending's reading) in full, for Run → Approve… and the inbox. The decision covers the
 *  whole file, so it refuses a spec too long to show. Cancel is the default and the Escape answer. */
export function specBox(p: ReturnType<typeof specPending>, decision: SpecDecision = 'approve'): Box {
  if (p.spec.length > MAX_SPEC) throw new Error(`this spec is too long to ${decision} here: run F approve ${p.run}${decision === 'reject' ? ' --reject' : ''} in your terminal`);
  const [verb, meaning] = SPEC_WORDS[decision];
  return { type: 'warning', title: `${verb} the spec`, message: `${verb} the spec for ${p.run}?`,
    detail: `${p.title}\n\nSpec ${p.code} (DIR/spec.md):\n${p.spec}\n\nWhy it waits: ${p.reasons.join('; ') || '-'}\n\n${meaning}`, // the spec first: nothing recorded can push it down
    buttons: ['Cancel', `${verb} the spec`], defaultId: 0, cancelId: 0, noLink: true };
}

/** The menu item's click: pick a waiting spec, read it, confirm or cancel. Every refusal F approve makes shows as an error box. */
export async function approveFromMenu(show: ShowBox) {
  try {
    const waiting = awaitingSpecs();
    if (!waiting.length) { await show({ type: 'info', title: 'Approve', message: 'No spec is waiting for your approval.', detail: "A GitHub item's spec is approved with a \"/factory approve\" comment on the issue.", buttons: ['OK'] }); return null; }
    const list = waiting.slice(0, MAX_LIST), more = waiting.length - list.length;
    const pick = (await show({ type: 'question', title: 'Approve', message: 'Which spec do you want to read?',
      detail: list.map((w) => `${w.run}: ${w.title}`).join('\n') + (more ? `\n\n${more} more: run ${CMD}.` : ''),
      buttons: ['Cancel', ...list.map((w) => w.run)], defaultId: 0, cancelId: 0, noLink: true })).response;
    if (!pick) return null;
    const p = specPending(list[pick - 1]!.run);
    return (await show(specBox(p))).response === 1 ? approveSpecDesktop(p.run, p.sha) : null;
  } catch (e) {
    await show({ type: 'error', title: 'Approve', message: 'Nothing was approved.', detail: (e as Error).message, buttons: ['OK'] });
    return null;
  }
}
