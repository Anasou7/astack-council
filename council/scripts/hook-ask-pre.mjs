// PreToolUse hook on AskUserQuestion (spec §8.3): every question offers `Ask the council`, with at most 3 other
// options. Not affected by /council off (it pauses only automatic plan review). Returning null lets the card show.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isCouncilChild, readStdinJson, emit } from '../lib/hookio.mjs';

export const COUNCIL_LABEL = 'Ask the council';
export const DENY_REASON = "Add an option labeled exactly 'Ask the council' to every question, with at most 3 other "
  + 'options per question.';
const MAX_OPTIONS = 4; // the council option plus at most 3 others

function questionOk(question) {
  const options = Array.isArray(question?.options) ? question.options : [];
  return options.length <= MAX_OPTIONS && options.some((o) => o?.label === COUNCIL_LABEL);
}

// questions[] shape from findings V2.
export function handle(input) {
  const questions = input?.tool_input?.questions;
  if (!Array.isArray(questions) || questions.every(questionOk)) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: DENY_REASON } };
}

async function main() {
  try {
    if (isCouncilChild()) return;
    emit(handle(await readStdinJson()));
  } catch (err) {
    process.stderr.write(`aStack Council hook-ask-pre: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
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
