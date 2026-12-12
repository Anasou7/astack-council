// Settling plans that were awaiting revision (Task 6 Stop hook; ruling 17: also on every user prompt).
import { readFileSync } from 'node:fs';
import { recordRevised } from './state.mjs';
import { resolveInCwd } from './transcript.mjs';

export const PLAN_MODE_KEY = 'plan-mode';

export function readPlanFile(abs) {
  try {
    return readFileSync(abs, 'utf8');
  } catch {
    return null; // deleted or unreadable since it was written: nothing to present
  }
}

// Every entry still awaiting revision was presented when its turn ended, rewritten or not. Settle it now, so a
// later edit (e.g. after the user asks for changes) is debated as a plan-change instead of recorded as the revision.
// Plan files: record their current content as revised, or clear the flag if the file is gone. Plan mode: the
// revised plan never reached ExitPlanMode, so there is no presented text; clear the flag (the next ExitPlanMode
// with different text is debated). A stored path outside cwd (ruling 19) is never read: it counts as gone.
// Returns whether anything changed.
export function settleAwaiting(state, nowIso, cwd) {
  let changed = false;
  for (const [key, entry] of Object.entries(state.plans)) {
    if (!entry?.awaitingRevision) continue;
    const abs = key === PLAN_MODE_KEY ? null : resolveInCwd(entry.path ?? key, cwd);
    const content = abs === null ? null : readPlanFile(abs);
    state.plans[key] = content === null ? { ...entry, awaitingRevision: false } : recordRevised(entry, content, nowIso);
    changed = true;
  }
  return changed;
}
