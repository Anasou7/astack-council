// PreToolUse hook on ExitPlanMode (spec §8.1): every plan the user is asked to approve has been debated.
// Returning null lets the normal approval prompt appear.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadState, saveState, planHash, decidePlan, recordReviewed, recordRevised } from '../lib/state.mjs';
import { isCouncilChild, readStdinJson, emit, pluginDirs } from '../lib/hookio.mjs';
import { loadConfig } from '../lib/config.mjs';
import { runBrief, readEntries, planBrief } from '../lib/run-brief.mjs';
import { wroteSinceToolCall } from '../lib/transcript.mjs';
import { HEADS_UP } from './hook-session.mjs';

const KEY = 'plan-mode';
const FAILED_NEXT = 'Tell the user the council could not run, then call ExitPlanMode again with the same plan; '
  + 'it will not be blocked.';
const HEADS_UP_FIRST = 'aStack Council: before this plan goes to the council, write exactly this one line to the user:\n'
  + `${HEADS_UP}\nThen call ExitPlanMode again with the same plan.`;

function deny(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

export async function handle(input, deps) {
  const { dataDir, config, runDebate, runMember, now = () => new Date().toISOString() } = deps;
  const sessionId = input.session_id;
  const state = loadState(dataDir, sessionId);
  if (state.paused) return null;
  const plan = input.tool_input?.plan; // findings V1
  if (typeof plan !== 'string' || !plan.trim()) return null;

  const entry = state.plans[KEY] ?? {};
  const hash = planHash(plan);
  if (entry.failedHash === hash) return null; // a council outage never blocks the user twice (ruling 2)
  const decision = decidePlan(entry, plan);
  if (decision.action === 'allow') return null;
  if (decision.action === 'record-revised') {
    state.plans[KEY] = recordRevised(entry, plan, now());
    saveState(dataDir, sessionId, state);
    return null;
  }

  const entries = readEntries(input.transcript_path);
  // The heads-up line before a debate is enforced, but only once per plan text (an unflushed transcript or a model
  // that will not comply must never block the plan twice).
  if (!wroteSinceToolCall(entries, 'ExitPlanMode', HEADS_UP) && entry.headsUpHash !== hash) {
    state.plans[KEY] = { ...entry, headsUpHash: hash };
    saveState(dataDir, sessionId, state);
    return deny(HEADS_UP_FIRST);
  }
  const brief = planBrief({ kind: decision.kind, text: plan, entry, entries, cwd: input.cwd });
  const { text, allFailed } = await runBrief(brief, { sessionId, dataDir, config, runDebate, runMember });

  // The debate takes minutes: reload so a concurrent change (e.g. /council off) is not overwritten.
  const fresh = loadState(dataDir, sessionId);
  const current = fresh.plans[KEY] ?? {};
  if (allFailed) {
    fresh.plans[KEY] = { ...current, failedHash: hash };
  } else {
    const { failedHash, ...rest } = current; // the outage is over
    fresh.plans[KEY] = recordReviewed(rest, plan);
  }
  saveState(dataDir, sessionId, fresh);
  return deny(allFailed ? `${text}\n${FAILED_NEXT}` : text);
}

async function main() {
  try {
    if (isCouncilChild()) return;
    const input = await readStdinJson();
    const { root, data } = pluginDirs();
    emit(await handle(input, { dataDir: data, config: loadConfig(root) }));
  } catch (err) {
    process.stderr.write(`aStack Council hook-exitplan: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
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
