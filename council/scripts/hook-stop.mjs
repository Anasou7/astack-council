// Stop hook (spec §8.2): plan files written or edited this turn are debated before the user is asked to approve them.
// Returning null lets Claude stop.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadState, saveState, planHash, decidePlan, recordReviewed } from '../lib/state.mjs';
import { isCouncilChild, readStdinJson, emit, pluginDirs } from '../lib/hookio.mjs';
import { loadConfig } from '../lib/config.mjs';
import { turnFileWrites, matchesPlanGlobs, resolveInCwd } from '../lib/transcript.mjs';
import { runBrief, readEntries, planBrief, briefContext } from '../lib/run-brief.mjs';
import { settleAwaiting, readPlanFile } from '../lib/settle.mjs';

// Plan-file state key: absolute path, forward slashes, lowercased.
const keyFor = (abs) => abs.replace(/\\/g, '/').toLowerCase();

const FAILED_NEXT = 'Tell the user the council could not run, then present the plan for approval as usual.';

export async function handle(input, deps) {
  const { dataDir, config, runDebate, runMember, now = () => new Date().toISOString() } = deps;
  const sessionId = input.session_id;
  const cwd = input.cwd;
  const state = loadState(dataDir, sessionId);
  if (state.paused) return null;

  if (settleAwaiting(state, now(), cwd)) saveState(dataDir, sessionId, state);
  const entries = readEntries(input.transcript_path);
  const pending = [];
  for (const filePath of turnFileWrites(entries)) {
    // Both refuse ".." and out-of-cwd paths (ruling 19), so nothing outside the project is read or sent.
    if (!matchesPlanGlobs(filePath, cwd, config.planGlobs)) continue;
    const abs = resolveInCwd(filePath, cwd);
    if (abs === null) continue;
    const key = keyFor(abs);
    if (pending.some((p) => p.key === key)) continue;
    const content = readPlanFile(abs);
    if (content === null) continue;
    const entry = state.plans[key] ?? {};
    if (entry.failedHash === planHash(content)) continue; // a council outage never blocks the user twice (ruling 2)
    // settleAwaiting already cleared every awaitingRevision, so decidePlan returns only allow or debate here.
    const decision = decidePlan(entry, content);
    if (decision.action === 'allow') continue;
    pending.push({ filePath, abs, key, content, entry, kind: decision.kind });
  }
  if (pending.length === 0) return null;

  // Debates run in parallel so the total stays within one debate's time.
  const context = briefContext(entries);
  const reasons = await Promise.all(pending.map(async (p) => {
    const brief = planBrief({ kind: p.kind, text: p.content, entry: p.entry, entries, cwd, context });
    const { text, allFailed } = await runBrief(brief, { sessionId, dataDir, config, runDebate, runMember });
    // Synchronous load-modify-save after each debate: reload so a concurrent change (e.g. /council off or another
    // file's result) is not overwritten.
    const fresh = loadState(dataDir, sessionId);
    const current = fresh.plans[p.key] ?? {};
    if (allFailed) {
      fresh.plans[p.key] = { ...current, failedHash: planHash(p.content) };
    } else {
      const { failedHash, ...rest } = current; // the outage is over
      fresh.plans[p.key] = { ...recordReviewed(rest, p.content), path: p.abs };
    }
    saveState(dataDir, sessionId, fresh);
    return `Plan file: ${p.filePath}\n\n${allFailed ? `${text}\n${FAILED_NEXT}` : text}`;
  }));
  return { decision: 'block', reason: reasons.join('\n\n') };
}

async function main() {
  try {
    if (isCouncilChild()) return;
    const input = await readStdinJson();
    const { root, data } = pluginDirs();
    emit(await handle(input, { dataDir: data, config: loadConfig(root) }));
  } catch (err) {
    process.stderr.write(`aStack Council hook-stop: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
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
