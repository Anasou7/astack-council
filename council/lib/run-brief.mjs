// Runs one council debate for a brief and turns it into the text a hook or the CLI hands to the session (spec §7).
import { runDebate as defaultRunDebate, renderReport, saveReport, renderDigest, instructionsFor, failureNotice } from './debate.mjs';
import { readTranscript, lastUserPrompt, lastAssistantText, userFeedbackSince } from './transcript.mjs';
import { lineDiff } from './diff.mjs';

// members.mjs installs process-wide exit/signal handlers on import: load it only when a member actually runs.
async function lazyRunMember(member, prompt, opts) {
  const { runMember } = await import('./members.mjs');
  return runMember(member, prompt, opts);
}

export async function runBrief(brief, { sessionId, dataDir, config, runDebate = defaultRunDebate, runMember = lazyRunMember }) {
  const result = await runDebate(brief, { members: config.members, runMember, timeoutMs: config.perCallTimeoutMs });
  const reportPath = saveReport(dataDir, sessionId, brief.kind, renderReport(result, brief));
  if (result.allFailed) return { text: failureNotice(result), allFailed: true };
  return { text: `${renderDigest(result, reportPath, config.digestCap)}\n\n${instructionsFor(brief.kind)}`, allFailed: false };
}

// Ruling 11: a missing or unreadable transcript counts as empty.
export function readEntries(transcriptPath) {
  try {
    return readTranscript(transcriptPath);
  } catch {
    return [];
  }
}

const TRUNCATION_MARKER = '\n[... truncated]';

// Brief context: last user request and the assistant's last message, capped. Never names a model (anonymity).
export function briefContext(entries, cap = 4000) {
  const parts = [];
  const prompt = lastUserPrompt(entries);
  const reply = lastAssistantText(entries);
  if (prompt) parts.push(`Last user request:\n${prompt}`);
  if (reply) parts.push(`The assistant's last message:\n${reply}`);
  const text = parts.join('\n\n');
  if (text.length <= cap) return text;
  return text.slice(0, Math.max(0, cap - TRUNCATION_MARKER.length)) + TRUNCATION_MARKER;
}

// Brief for a plan or plan file (spec §8.0). A plan-change brief also carries the user's requests since the
// last presentation and the diff from the last presented version. With no such request in the transcript there is
// nothing to scope the debate to, so it falls back to a full `plan` debate (ruling 18b).
export function planBrief({ kind, text, entry, entries, cwd, context = briefContext(entries) }) {
  if (kind === 'plan-change') {
    const feedback = userFeedbackSince(entries, entry.revisedAt);
    if (feedback.length === 0) return { kind: 'plan', subject: text, context, cwd };
    return { kind, subject: text, context, cwd, changeRequest: feedback.join('\n\n'), diff: lineDiff(entry.revisedText, text) };
  }
  return { kind, subject: text, context, cwd };
}
