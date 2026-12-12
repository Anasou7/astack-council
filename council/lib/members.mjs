// Member adapters (findings V6): argv, stdin format and answer extraction per CLI.
// Members are read-only and run without MCP; no permission-bypass flag is ever passed.
import { statSync, accessSync, constants } from 'node:fs';
import { delimiter, extname, isAbsolute, join, resolve } from 'node:path';
import { runProcess, killAllChildren } from './spawn.mjs';

export { killAllChildren };

process.on('exit', killAllChildren);
process.on('SIGINT', () => { killAllChildren(); process.exit(130); });
process.on('SIGTERM', () => { killAllChildren(); process.exit(143); });

// Verbatim from findings V6-neon.
const AGY_SETTINGS = '{"agentMode":"","toolPermission":"request-review","permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}';

const CODEX_DISABLE = [
  'apps', 'plugins', 'remote_plugin', 'hooks', 'memories',
  'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser',
  'image_generation', 'goals', 'skill_search', 'skill_mcp_dependency_install', 'multi_agent',
];

// Host-session variables (findings V8) must not reach any child.
function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(ANTHROPIC_|CLAUDE)/i.test(k)) env[k] = v;
  }
  env.COUNCIL_CHILD = '1';
  return env;
}

function argsFor(member) {
  switch (member.id) {
    case 'neon':
      return ['--model', member.model,
        '--settings', AGY_SETTINGS,
        '--disable-slash-commands',
        '--input-format', 'stream-json', '--output-format', 'stream-json',
        '-p', ''];
    case 'astra':
      return ['exec', '-m', member.model,
        ...(member.effort ? ['-c', `model_reasoning_effort=${member.effort}`] : []),
        '-c', 'approval_policy=never',
        '-c', 'windows.sandbox=elevated', '--sandbox', 'read-only',
        '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--ephemeral',
        '--color', 'never', '--json',
        ...CODEX_DISABLE.flatMap((f) => ['--disable', f]),
        '-c', 'project_doc_max_bytes=0', '-c', 'include_apps_instructions=false',
        '-'];
    case 'fable': // proposed argv (findings V6-fable); not verified live, CLI not signed in.
      return ['-p', '--model', member.model,
        '--safe-mode', '--permission-mode', 'plan', '--permission-prompts', 'none',
        '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--no-session-persistence', '--output-format', 'json'];
    default:
      throw new Error(`unknown member: ${member.id}`);
  }
}

// cwd is applied by runMember when spawning; argv does not depend on it.
export function buildInvocation(member, cwd) {
  return { command: member.command, args: argsFor(member), env: childEnv() };
}

function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

function samePath(a, b) {
  const norm = (p) => resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

// Resolves a member command to an absolute path via PATH only, never the child's cwd (libuv would
// search the cwd first). Absolute commands are returned as-is. On win32 only .exe/.com can be
// spawned without a shell, so a first hit with any other extension counts as not found.
// Returns null when not found.
export function resolveCommand(command, cwd) {
  if (typeof command !== 'string' || command === '') return null;
  if (isAbsolute(command)) return command;
  if (/[\\/]/.test(command)) return null; // relative path: would depend on the cwd
  const win = process.platform === 'win32';
  const exts = win
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim()).filter(Boolean)
    : [];
  const names = win ? [...(extname(command) ? [command] : []), ...exts.map((e) => command + e)] : [command];
  for (const raw of String(process.env.PATH ?? '').split(delimiter)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (dir === '' || !isAbsolute(dir)) continue;
    if (cwd && samePath(dir, cwd)) continue;
    for (const name of names) {
      const full = join(dir, name);
      if (!isFile(full)) continue;
      if (win) return ['.exe', '.com'].includes(extname(full).toLowerCase()) ? full : null;
      try { accessSync(full, constants.X_OK); return full; } catch { /* not executable: keep looking */ }
    }
  }
  return null;
}

function stdinFor(memberId, prompt) {
  if (memberId === 'neon') return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
  return prompt;
}

function jsonLines(stdout) {
  const out = [];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try { out.push(JSON.parse(t)); } catch { /* not JSON: ignore */ }
  }
  return out;
}

function str(v) {
  return typeof v === 'string' ? v : '';
}

function errText(e) {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') return str(e.message) || JSON.stringify(e);
  return '';
}

// Returns {text, error}: text is the answer ('' when the CLI did not report success),
// error a reason found in the output, if any.
function parseOutput(memberId, stdout) {
  const objs = jsonLines(stdout);
  switch (memberId) {
    case 'neon': {
      const last = objs.filter((o) => o?.event === 'result').at(-1)?.result;
      if (!last) return { text: '', error: 'no result event' };
      if (last.status !== 'SUCCESS') {
        return { text: '', error: `status ${last.status}${last.error ? `: ${errText(last.error)}` : ''}` };
      }
      return { text: str(last.response).trim() };
    }
    case 'astra': {
      const failed = objs.filter((o) => o?.type === 'turn.failed' || o?.type === 'error').at(-1);
      if (!objs.some((o) => o?.type === 'turn.completed')) {
        return { text: '', error: failed ? errText(failed.error ?? failed.message) || failed.type : 'no turn.completed event' };
      }
      const msg = objs.filter((o) => o?.type === 'item.completed' && o.item?.type === 'agent_message').at(-1);
      return { text: str(msg?.item?.text).trim() };
    }
    case 'fable': {
      const res = objs.filter((o) => o && typeof o === 'object' && 'is_error' in o).at(-1);
      if (!res) return { text: '', error: 'no result object' };
      if (res.is_error !== false) return { text: '', error: str(res.result) || 'is_error' };
      return { text: str(res.result).trim() };
    }
    default:
      return { text: '', error: `unknown member: ${memberId}` };
  }
}

export function extractAnswer(memberId, stdout) {
  return parseOutput(memberId, stdout).text;
}

function oneLine(s, max = 300) {
  const first = String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '') ?? '';
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

// opts.command / opts.args replace the built command and argv (tests inject a fake CLI);
// env, stdin format and answer parsing still follow member.id.
export async function runMember(member, prompt, { cwd, timeoutMs, command, args } = {}) {
  const base = { id: member?.id, displayName: member?.displayName };
  const started = Date.now();
  const fail = (error, ms = Date.now() - started) => ({ ...base, ok: false, text: '', error, ms });
  try {
    const inv = buildInvocation(member, cwd);
    const cmd = command ?? inv.command;
    const resolved = resolveCommand(cmd, cwd);
    if (!resolved) return fail(`not found: ${cmd}`);
    const r = await runProcess(resolved, args ?? inv.args, { stdin: stdinFor(member.id, prompt), cwd, env: inv.env, timeoutMs });
    if (r.timedOut) return fail(`timeout after ${timeoutMs / 1000}s`, r.ms);
    if (r.spawnError === 'ENOENT') return fail(`not found: ${cmd}`, r.ms);
    if (r.spawnError) return fail(`spawn failed: ${oneLine(r.stderr)}`, r.ms);
    const parsed = parseOutput(member.id, r.stdout);
    if (r.code !== 0) {
      // fable: the real cause is in the JSON result; stderr may only hold a warning (findings V6-fable).
      const fableErr = member.id === 'fable'
        ? jsonLines(r.stdout).filter((o) => o?.is_error === true && typeof o.result === 'string').at(-1)?.result
        : undefined;
      const reason = oneLine(fableErr) || oneLine(r.stderr) || oneLine(parsed.error);
      return fail(`exit ${r.code}: ${reason}`, r.ms);
    }
    if (!parsed.text) return fail(parsed.error ? oneLine(parsed.error) : 'empty answer', r.ms);
    return { ...base, ok: true, text: parsed.text, ms: r.ms };
  } catch (err) {
    return fail(oneLine(err?.message ?? err) || 'runMember failed');
  }
}
