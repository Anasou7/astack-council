// PostToolUse hook on ExitPlanMode (ruling 18a): it fires only when the user approved the plan (findings V1).
// Forget the plan-mode entry so the next plan in this session gets a full `plan` debate. Never prints anything.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadState, saveState } from '../lib/state.mjs';
import { isCouncilChild, readStdinJson, pluginDirs } from '../lib/hookio.mjs';
import { PLAN_MODE_KEY } from '../lib/settle.mjs';

// Pause does not matter here: an approved plan is never presented again.
export function handle(input, { dataDir }) {
  const sessionId = input.session_id;
  const state = loadState(dataDir, sessionId);
  if (Object.hasOwn(state.plans, PLAN_MODE_KEY)) {
    delete state.plans[PLAN_MODE_KEY];
    saveState(dataDir, sessionId, state);
  }
  return null;
}

async function main() {
  try {
    if (isCouncilChild()) return;
    const input = await readStdinJson();
    const { data } = pluginDirs();
    handle(input, { dataDir: data });
  } catch (err) {
    process.stderr.write(`aStack Council hook-exitplan-post: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
  }
  process.exitCode = 0;
}

function isMain() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) await main();
