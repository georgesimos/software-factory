import { decideSpec, specPending, type SpecDecision } from '../../../packages/core/src/approve.ts';
import { parseRun } from '../../../packages/core/src/github.ts';
import { specBox, type ShowBox } from './approve-menu.ts';
import { lock } from './rule-confirm.ts';

// Approve or reject a local item's waiting spec, as the inbox requested it (POST /api/inbox/spec). The page only asks; this
// process shows F's reading of the spec (specPending, the same box as Run → Approve…), then asks you to type the project in a
// window of its own, and writes through decideSpec, the writer F approve uses. Like F approve, a speed bump, not a security
// boundary (approve.ts ttyAsk). One dialog at a time, shared with rule-confirm.ts.
export type TypeBox = (x: { title: string; message: string }) => Promise<string | null>; // null: cancelled
export interface SpecRequest { run: string; decision: SpecDecision }

/** The server's guarded.spec: false while a dialog is open, so the route refuses rather than answering "requested". */
export function requestSpec(req: SpecRequest, show: ShowBox, type: TypeBox) {
  if (lock.open) return false;
  void confirmSpec(req, show, type);
  return true;
}
export async function confirmSpec(req: SpecRequest, show: ShowBox, type: TypeBox) {
  if (lock.open) return null;
  lock.open = true;
  const done = req.decision === 'reject' ? 'rejected' : 'approved';
  try {
    const p = specPending(req.run), box = specBox(p, req.decision);
    if ((await show(box)).response !== 1) return null;
    const { repo } = parseRun(p.run);
    const typed = await type({ title: box.title!, message: `Type ${repo} to ${req.decision} the spec for ${p.run}.` });
    if (typed === null) return null;
    return decideSpec(p.run, p.sha, req.decision, { channel: 'desktop', ask: () => typed }); // checks it all again, and what was typed
  } catch (e) {
    await show({ type: 'error', title: 'Spec', message: `Nothing was ${done}.`, detail: (e as Error).message, buttons: ['OK'] });
    return null;
  } finally { lock.open = false; }
}
