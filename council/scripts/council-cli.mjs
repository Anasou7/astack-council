// /council CLI (spec §8.5), run by the session's Claude through the Bash tool:
//   ask --session <id> --question-file <path>   runs the `ask` debate and prints the advisory with its instructions
//   off|on --session <id>                       pauses or resumes automatic plan review for the session
//   status --session <id>                       prints the pause state and whether each member CLI answers
// `--data <dir>` names the plugin data folder; otherwise CLAUDE_PLUGIN_DATA, otherwise Claude Code's default
// location for this plugin (the Bash tool does not get CLAUDE_PLUGIN_DATA). User-triggered: `ask` runs even while
// automatic plan review is paused. Never writes outside the plugin data folder.
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isCouncilChild } from '../lib/hookio.mjs';
import { loadState, saveState } from '../lib/state.mjs';
import { loadConfig } from '../lib/config.mjs';
import { isUserPrompt, lastUserPrompt } from '../lib/transcript.mjs';
import { runBrief, readEntries, briefContext } from '../lib/run-brief.mjs';
import { runProcess } from '../lib/spawn.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// Claude Code keeps plugin data in <plugins dir>/data/<plugin>-<marketplace> (findings V8).
const DATA_FOLDER_NAME = 'astack-council-astack';
const SESSION_ID = /^[A-Za-z0-9_-]+$/;
const SUBCOMMANDS = new Set(['ask', 'off', 'on', 'status']);
const PROBE_TIMEOUT_MS = 20000;
export const USAGE = 'Usage: council-cli.mjs <ask|off|on|status> --session <id> [--question-file <path>] [--data <dir>]\n'
  + '  ask needs --question-file <path> (a UTF-8 text file holding the question).';

class UsageError extends Error {}

export function dataDirFor(flag, env = process.env) {
  if (flag) return flag;
  if (env.CLAUDE_PLUGIN_DATA) return env.CLAUDE_PLUGIN_DATA;
  const plugins = env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins');
  return join(plugins, 'data', DATA_FOLDER_NAME);
}

// Written by hook-session.mjs: {transcriptPath, cwd}. Missing or unreadable counts as empty.
function readSession(dataDir, sessionId) {
  try {
    const parsed = JSON.parse(readFileSync(join(dataDir, 'sessions', `${sessionId}.json`), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const COUNCIL_COMMAND = /<command-name>\/(?:[\w-]+:)?council<\/command-name>/;
// `/council …` typed as plain text (not a registered command name, so it reaches Claude as a prompt).
const TYPED_COUNCIL = /^\/council(?:\s|$)/;

// The `/council` prompt itself (and the heads-up line after it) is not context: when the last genuine prompt is the
// command, the context comes from the turn before it.
export function askEntries(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (!isUserPrompt(entries[i])) continue;
    const prompt = lastUserPrompt([entries[i]]);
    return COUNCIL_COMMAND.test(prompt) || TYPED_COUNCIL.test(prompt.trim()) ? entries.slice(0, i) : entries;
  }
  return entries;
}

function readQuestion(path) {
  if (!path) throw new UsageError('ask needs --question-file <path>.');
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new UsageError(`cannot read the question file: ${err.code ?? err.message}`);
  }
  const question = text.trim();
  if (!question) throw new UsageError('the question is empty.');
  return question;
}

// COUNCIL_TEST_FAKE=1 (tests only): a canned debate instead of the member CLIs.
function cannedDebate(brief, { members }) {
  return {
    kind: brief.kind,
    stage1: members.map((m) => ({
      id: m.id, displayName: m.displayName, ok: true, ms: 1,
      text: `Canned answer.\nKEY POINTS:\n- canned point from ${m.id}\nRECOMMENDATION: canned option`,
    })),
    stage2: [],
    labelToMember: {},
    aggregate: [],
    missing: [],
    allFailed: false,
    stage2Skipped: 'Stage 2 (cross-review) skipped in the canned test runner.',
  };
}

async function ask(values, sessionId, dataDir, env) {
  const question = readQuestion(values['question-file']);
  const session = readSession(dataDir, sessionId);
  const entries = readEntries(session.transcriptPath);
  const cwd = typeof session.cwd === 'string' && session.cwd ? session.cwd : process.cwd();
  // Member-facing context: briefContext never names a member or the session's model.
  const brief = { kind: 'ask', subject: question, context: briefContext(askEntries(entries)), cwd };
  const deps = { sessionId, dataDir, config: loadConfig(ROOT) };
  if (env.COUNCIL_TEST_FAKE === '1') deps.runDebate = cannedDebate;
  const { text } = await runBrief(brief, deps);
  return text;
}

function setPaused(sessionId, dataDir, paused) {
  const state = loadState(dataDir, sessionId);
  state.paused = paused;
  saveState(dataDir, sessionId, state);
  return paused ? 'Council auto-review paused.' : 'Council auto-review on.';
}

function firstLine(s) {
  return String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '') ?? '';
}

// Cheap probes only: `--version` and `claude auth status` spend no model quota.
async function runProbe(member, args, members) {
  const { command, env } = members.buildInvocation(member);
  const resolved = members.resolveCommand(command);
  if (!resolved) return { error: `not found: ${command}` };
  const r = await runProcess(resolved, args, { env, timeoutMs: PROBE_TIMEOUT_MS });
  if (r.timedOut) return { error: `timeout after ${PROBE_TIMEOUT_MS / 1000}s` };
  if (r.spawnError === 'ENOENT') return { error: `not found: ${command}` };
  if (r.spawnError) return { error: `spawn failed: ${firstLine(r.stderr)}` };
  if (r.code !== 0) return { stdout: r.stdout, error: `exit ${r.code}: ${firstLine(r.stderr) || firstLine(r.stdout)}` };
  return { stdout: r.stdout };
}

async function signInLine(member, members) {
  const r = await runProbe(member, ['auth', 'status'], members);
  let loggedIn;
  try { loggedIn = JSON.parse(String(r.stdout ?? '').trim()).loggedIn; } catch { /* not JSON */ }
  if (loggedIn === true) return 'Claude CLI sign-in: signed in';
  if (loggedIn === false) return 'Claude CLI sign-in: not signed in (run `claude auth login` in a terminal)';
  return `Claude CLI sign-in: unknown (${r.error ?? 'unexpected output'})`;
}

async function status(sessionId, dataDir) {
  const state = loadState(dataDir, sessionId);
  const config = loadConfig(ROOT);
  const members = await import('../lib/members.mjs'); // installs process handlers: load only when needed
  const lines = [state.paused ? 'Automatic plan review: paused (/astack-council:council on to resume)' : 'Automatic plan review: on'];
  const fable = config.members.find((m) => m.id === 'fable');
  const [probes, signIn] = await Promise.all([
    Promise.all(config.members.map(async (m) => {
      const r = await runProbe(m, ['--version'], members);
      return `${m.displayName}: ${r.error ?? 'ok'}`;
    })),
    fable ? signInLine(fable, members) : null,
  ]);
  lines.push(...probes);
  if (signIn) lines.push(signIn);
  return lines.join('\n');
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  if (isCouncilChild(env)) return 0;
  const out = (s) => process.stdout.write(`${s}\n`);
  const usage = (msg) => {
    process.stderr.write(`${msg ? `aStack Council: ${msg}\n` : ''}${USAGE}\n`);
    return 2;
  };
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: { session: { type: 'string' }, 'question-file': { type: 'string' }, data: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    }));
  } catch (err) {
    return usage(err.message);
  }
  const [sub, ...extra] = positionals;
  if (!SUBCOMMANDS.has(sub) || extra.length > 0) return usage(sub ? `unknown subcommand: ${[sub, ...extra].join(' ')}` : '');
  if (!values.session) return usage('--session <id> is required.');
  if (!SESSION_ID.test(values.session)) return usage(`invalid session id: ${JSON.stringify(values.session)}`);
  const sessionId = values.session;
  const dataDir = dataDirFor(values.data, env);
  try {
    if (sub === 'ask') out(await ask(values, sessionId, dataDir, env));
    else if (sub === 'status') out(await status(sessionId, dataDir));
    else out(setPaused(sessionId, dataDir, sub === 'off'));
    return 0;
  } catch (err) {
    if (err instanceof UsageError) return usage(err.message);
    process.stderr.write(`aStack Council: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
    return 1;
  }
}

function isMain() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) process.exitCode = await main();
