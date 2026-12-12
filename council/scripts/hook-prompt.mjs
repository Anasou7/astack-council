// UserPromptSubmit hook (spec §8.4). Every prompt first settles plans still awaiting revision (ruling 17: a turn
// interrupted with Esc never reaches the Stop hook). A prompt that is exactly `council` or `Ask the council`
// (trimmed, any case; the next-step button sends its label, findings V7) runs the options debate on the previous
// turn. User-triggered, so it runs even while automatic plan review is paused. Returning null adds nothing.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadState, saveState } from '../lib/state.mjs';
import { isCouncilChild, readStdinJson, emit, pluginDirs } from '../lib/hookio.mjs';
import { loadConfig } from '../lib/config.mjs';
import { isUserPrompt, lastUserPrompt, lastAssistantText, lastNextStepBox } from '../lib/transcript.mjs';
import { runBrief, readEntries, briefContext } from '../lib/run-brief.mjs';
import { settleAwaiting } from '../lib/settle.mjs';
import { COUNCIL_LABEL } from './hook-ask-pre.mjs';

const TRIGGERS = new Set(['council', 'ask the council']);
const NOTHING_TO_EVALUATE = 'aStack Council did not run: there is no previous assistant message to evaluate. '
  + 'Tell the user, and suggest /astack-council:council <question> instead.';

const normalize = (s) => String(s ?? '').trim().toLowerCase();

// Ruling 10: only the previous turn (from the previous genuine prompt up to the current one), so a stale box or
// text from an older turn is never used. The current prompt is the last genuine prompt once it is in the
// transcript; if it is not there yet, the previous turn runs to the end.
export function previousTurn(entries, prompt) {
  const prompts = [];
  entries.forEach((e, i) => { if (isUserPrompt(e)) prompts.push(i); });
  let end = entries.length;
  const last = prompts.at(-1);
  if (last !== undefined && normalize(lastUserPrompt(entries.slice(0, last + 1))) === normalize(prompt)) {
    end = last;
    prompts.pop();
  }
  return entries.slice(prompts.at(-1) ?? 0, end);
}

// Member-facing subject: never names members or the session's model (anonymity).
export function promptSubject(reply, box) {
  const parts = [];
  if (reply) parts.push(`The assistant's last message:\n${reply}`);
  const labels = (box?.labels ?? []).filter((l) => l !== COUNCIL_LABEL);
  if (box?.ask || labels.length) {
    const lines = ['Next-step box shown to the user:'];
    if (box.ask) lines.push(`Question: ${box.ask}`);
    if (labels.length) lines.push('Buttons:', ...labels.map((l) => `- ${l}`));
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

export async function handle(input, deps) {
  const { dataDir, config, runDebate, runMember, now = () => new Date().toISOString() } = deps;
  const sessionId = input.session_id;
  const state = loadState(dataDir, sessionId);
  if (settleAwaiting(state, now(), input.cwd)) saveState(dataDir, sessionId, state);

  if (!TRIGGERS.has(normalize(input.prompt))) return null;
  const turn = previousTurn(readEntries(input.transcript_path), input.prompt);
  const subject = promptSubject(lastAssistantText(turn), lastNextStepBox(turn));
  const out = (text) => ({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } });
  if (!subject) return out(NOTHING_TO_EVALUATE);

  const brief = { kind: 'options', subject, context: briefContext(turn), cwd: input.cwd };
  const { text } = await runBrief(brief, { sessionId, dataDir, config, runDebate, runMember });
  return out(text);
}

async function main() {
  try {
    if (isCouncilChild()) return;
    const input = await readStdinJson();
    const { root, data } = pluginDirs();
    emit(await handle(input, { dataDir: data, config: loadConfig(root) }));
  } catch (err) {
    process.stderr.write(`aStack Council hook-prompt: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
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
