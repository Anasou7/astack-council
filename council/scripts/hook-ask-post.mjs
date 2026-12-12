// PostToolUse hook on AskUserQuestion (spec §8.3): when the user answers `Ask the council`, the options debate runs
// on the card plus the assistant's last message (options mentioned only in text count too). User-triggered, so it
// runs even while automatic plan review is paused. Returning null leaves the answer as is.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isCouncilChild, readStdinJson, emit, pluginDirs } from '../lib/hookio.mjs';
import { loadConfig } from '../lib/config.mjs';
import { lastAssistantText } from '../lib/transcript.mjs';
import { runBrief, readEntries, briefContext } from '../lib/run-brief.mjs';
import { COUNCIL_LABEL } from './hook-ask-pre.mjs';

// findings V3: `answers` maps question text -> chosen label, in tool_input and tool_response. A multi-select
// answer may join several labels, so its comma-separated parts count as chosen labels too.
function answerMaps(input) {
  return [input?.tool_input?.answers, input?.tool_response?.answers]
    .filter((a) => a && typeof a === 'object' && !Array.isArray(a));
}

function labelsOf(value) {
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string');
  if (typeof value !== 'string') return [];
  return [value, ...value.split(', ')];
}

export function askedCouncil(input) {
  return answerMaps(input).some((map) => Object.values(map).some((v) => labelsOf(v).includes(COUNCIL_LABEL)));
}

// Member-facing subject: never names members or the session's model (anonymity).
export function cardSubject(questions, answers, assistantText) {
  const lines = ['Question card shown to the user:'];
  (Array.isArray(questions) ? questions : []).forEach((q, i) => {
    lines.push('', `Question ${i + 1}: ${q?.question ?? ''}`);
    if (q?.multiSelect) lines.push('(several options may be chosen)');
    for (const o of Array.isArray(q?.options) ? q.options : []) {
      if (o?.label === COUNCIL_LABEL) continue; // a request for this debate, not an option to evaluate
      lines.push(`- ${o?.label ?? ''}${o?.description ? `: ${o.description}` : ''}`);
    }
    const answer = answers?.[q?.question];
    if (typeof answer === 'string' && answer && answer !== COUNCIL_LABEL) lines.push(`The user's answer: ${answer}`);
  });
  const parts = [lines.join('\n')];
  if (assistantText) parts.push(`The assistant's last message:\n${assistantText}`);
  return parts.join('\n\n');
}

export async function handle(input, deps) {
  const { dataDir, config, runDebate, runMember } = deps;
  if (!askedCouncil(input)) return null;
  const entries = readEntries(input.transcript_path);
  const [answers] = answerMaps(input);
  const brief = {
    kind: 'options',
    subject: cardSubject(input.tool_input?.questions, answers, lastAssistantText(entries)),
    context: briefContext(entries),
    cwd: input.cwd,
  };
  const { text } = await runBrief(brief, { sessionId: input.session_id, dataDir, config, runDebate, runMember });
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } };
}

async function main() {
  try {
    if (isCouncilChild()) return;
    const input = await readStdinJson();
    const { root, data } = pluginDirs();
    emit(await handle(input, { dataDir: data, config: loadConfig(root) }));
  } catch (err) {
    process.stderr.write(`aStack Council hook-ask-post: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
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
