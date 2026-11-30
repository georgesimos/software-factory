import { removeSchedule, schedules } from '../../../packages/core/src/schedule.ts';
import type { ShowBox } from './approve-menu.ts';
import { clean, lock } from './rule-confirm.ts';

// Removing a schedule the project page requested (#157, POST /api/schedules/remove), confirmed in a native dialog of this
// process as rule-confirm.ts does: the text is F's reading of the stored schedule, never the page's words but the reason, shown
// last and labelled. Cancel is the default; one dialog at a time (the shared lock). The entry is read again after the dialog,
// and removeSchedule, human-only and audited, unloads the LaunchAgent and deletes its plist. Adding one is never asked here.
export interface ScheduleRequest { id: string; reason: string }

/** The server's guarded.schedule: false while a dialog is open, so the route refuses rather than answering "requested". */
export function requestSchedule(req: ScheduleRequest, show: ShowBox) {
  if (lock.open) return false;
  void confirmSchedule(req, show);
  return true;
}
const entry = (id: string) => { const all = schedules(); return /^[0-9a-f]{8}$/.test(id) && Object.hasOwn(all, id) ? all[id] : undefined; };
export async function confirmSchedule(req: ScheduleRequest, show: ShowBox) {
  if (lock.open) return null;
  lock.open = true;
  try {
    const s = entry(req.id);
    if (!s) throw new Error(`no schedule "${clean(req.id).slice(0, 40)}": F schedule list shows them`);
    const repo = clean(s.repo), mode = clean(s.mode);
    const ok = (await show({ type: 'warning', title: 'Confirm removing a schedule', message: `Remove the ${mode} schedule for ${repo}?`,
      detail: `Project: ${repo}\nRuns: /software-factory ${mode} ${repo}, every ${clean(s.every)}${s.keepAwake ? ', keeping the Mac awake' : ''}\n\n`
        + `Its LaunchAgent is unloaded and deleted, so no tick starts again. It is audited, and F schedule add sets one up again.\n\nReason, as typed on the page: ${clean(req.reason)}`,
      buttons: ['Cancel', 'Remove it'], defaultId: 0, cancelId: 0, noLink: true })).response === 1;
    if (!ok) return null;
    if (JSON.stringify(entry(req.id)) !== JSON.stringify(s)) throw new Error('the schedule changed while the dialog was open: nothing was removed. Request it again to see it as it is now.');
    return removeSchedule(req.id, { reason: req.reason });
  } catch (e) {
    await show({ type: 'error', title: 'Schedule', message: 'Nothing was removed.', detail: (e as Error).message, buttons: ['OK'] });
    return null;
  } finally { lock.open = false; }
}
