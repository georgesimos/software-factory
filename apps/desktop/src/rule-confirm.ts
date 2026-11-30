import { routesText, ruleChange, setRule, shownNow, shownRule as shown, unsetRule, type RuleRequest } from '../../../packages/core/src/rules.ts';
import { setSkill, shownSkill, skillChange } from '../../../packages/core/src/skills.ts';
import type { ShowBox } from './approve-menu.ts';

// A guarded rule write the page requested (docs/plans/pipelines.md §5: turning a step off, raising a cap), confirmed in a native
// dialog that belongs to this process. The server calls it in-process (server.ts guarded.request): no IPC channel or preload.
// What the dialog says is F's own reading of the change (ruleChange: scope, key, stored value, new value), never the page's
// words; the one exception is the reason, which is the page's and is shown last, labelled, without control characters.
// Cancel is the default and the Escape answer. One dialog at a time: a request while one is open is dropped.
export const lock = { open: false }; // shared with spec-confirm.ts
const WORDS: Record<string, [message: (scope: string) => string, button: string, meaning: string]> = {
  'steps.off': [(s) => `Turn review steps off for ${s}?`, 'Turn them off',
    'The factory stops running these reviews on this project from its next review. Code and security reviews always run. It is audited, and F rules unset turns them back on.'],
  'run.loops': [(s) => `Raise a cap for ${s}?`, 'Raise it', 'Runs on this project may loop back more times before they escalate to you. It is audited.'],
  'run.budgetUsd': [(s) => `Raise a cap for ${s}?`, 'Raise it', 'Runs on this project may spend more before they escalate to you. It is audited.'],
  // routing (§7.3): asked only while two pipelines differ in what a run gets; the routes above it are F's reading of the result
  pipelines: [(s) => `Change how issues are routed for ${s}?`, 'Change routing', 'Issues may go to a pipeline that runs fewer reviews or has other caps, from their next review. It is audited.'],
  match: [(s) => `Change how issues are routed for ${s.split('@')[0]}?`, 'Change routing', 'Issues may go to a pipeline that runs fewer reviews or has other caps, from their next review. It is audited.'],
};
// skills.json keys (slice 5, req.skill): what setSkill computed the write does (skillChange's doing), and what that means by key
const SKILL_DOING: Record<string, [message: (scope: string) => string, button: string]> = {
  'removing a custom step': [(s) => `Remove custom steps for ${s}?`, 'Remove them'],
  'narrowing when a custom step runs': [(s) => `Narrow when custom steps run for ${s}?`, 'Narrow it'],
  'replacing custom steps F could not read': [(s) => `Replace custom steps F could not read for ${s}?`, 'Replace them'],
  'removing an added review step': [(s) => `Remove added reviews for ${s}?`, 'Remove them'],
  'replacing added reviews F could not read': [(s) => `Replace added reviews F could not read for ${s}?`, 'Replace them'],
};
const SKILL_MEANING: Record<string, string> = {
  'steps.custom': 'The factory stops running these checks on this project from its next run, or runs them on fewer changes. It is audited.',
  'axes.on': 'The factory stops running these reviews on this pipeline from its next review. Code and security reviews always run. It is audited.',
  'axes.extra': 'The factory stops running these reviews on this pipeline from its next review. Code and security reviews always run. It is audited.',
};
export const clean = (s: unknown) => String(s ?? '').replace(/[\x00-\x1f\x7f-\x9f​-‏‪-‮⁦-⁩]/g, ' ').slice(0, 200);

/** The server's guarded.request: false while a dialog is open, so the route refuses rather than answering "requested". */
export function requestRule(req: RuleRequest, show: ShowBox) {
  if (lock.open) return false;
  void confirmRule(req, show);
  return true;
}
export async function confirmRule(req: RuleRequest, show: ShowBox) {
  if (lock.open) return null;
  lock.open = true;
  try {
    if (req.skill) return await confirmSkill(req, show);
    const raw = req.unset ? undefined : req.raw, at = { reason: req.reason, until: req.until };
    const c = ruleChange(req.scope, req.key, raw, at), w = WORDS[c.key];
    if (!c.doing || !w) throw new Error(`${c.key} needs no confirmation: nothing to do here`); // the route only requests what loosens
    const ok = (await show({ type: 'warning', title: 'Confirm a rule change', message: w[0](c.scope),
      detail: `Project: ${c.scope}\nRule: ${c.key}\n${c.key === 'steps.off' ? 'Now off' : 'Now'}: ${shownNow(c.key, c.stored === undefined ? undefined : { value: c.stored, until: c.storedUntil })}\nAfter: ${shown(c.key, c.value)}${c.until ? `\nUntil: ${c.until}` : ''}\n\n${c.routes.length ? `${routesText(c.routes)}\n` : ''}${w[2]}${req.unset ? '' : `\n\nReason, as typed on the page: ${clean(req.reason)}`}`,
      buttons: ['Cancel', w[1]], defaultId: 0, cancelId: 0, noLink: true })).response === 1;
    if (!ok) return null;
    const was = (x: typeof c) => JSON.stringify([x.stored, x.storedUntil, x.routes]); // the routes shown are part of what was confirmed
    if (was(ruleChange(req.scope, req.key, raw, at)) !== was(c)) throw new Error('the rule changed while the dialog was open: nothing was written. Request it again to see the new value.');
    const ask = () => c.scope; // the dialog was the confirmation: core's typed one would need a terminal the app has none of
    return req.unset ? unsetRule(c.scope, c.key, { reason: req.reason, ask }) : setRule(c.scope, c.key, req.raw, { ...at, ask });
  } catch (e) {
    await show({ type: 'error', title: 'Rule change', message: 'Nothing was changed.', detail: (e as Error).message, buttons: ['OK'] });
    return null;
  } finally { lock.open = false; }
}
async function confirmSkill(req: RuleRequest, show: ShowBox) {
  const value = req.unset || req.raw === undefined ? undefined : JSON.parse(req.raw);
  const c = skillChange(req.scope, req.key, value, undefined, { reason: req.reason }), w = c.doing ? SKILL_DOING[c.doing] : undefined;
  if (!c.doing || !w) throw new Error(`${c.key} needs no confirmation: nothing to do here`);
  const ok = (await show({ type: 'warning', title: 'Confirm a pipeline change', message: w[0](c.scope),
    detail: `Project: ${c.scope}\nSetting: ${c.key}\nChange: ${c.doing}${c.dropped ? `\nStored, which F could not read: ${shownSkill(c.key, c.stored)}` : ''}\nNow: ${shownSkill(c.key, c.now)}\nAfter: ${shownSkill(c.key, c.after)}\n\n${SKILL_MEANING[c.key]}\n\nReason, as typed on the page: ${clean(req.reason)}`,
    buttons: ['Cancel', w[1]], defaultId: 0, cancelId: 0, noLink: true })).response === 1;
  if (!ok) return null;
  const was = (x: typeof c) => JSON.stringify([x.seen, x.now, x.after, x.doing]); // what was shown, and the project's and default's config it came from
  if (was(skillChange(req.scope, req.key, value)) !== was(c)) throw new Error('the setting changed while the dialog was open: nothing was written. Request it again to see the new value.');
  return setSkill(c.scope, c.key, value, { reason: req.reason, ask: () => c.scope }); // the dialog was the confirmation
}
