import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess, killAllChildren } from '../lib/spawn.mjs';
import { buildInvocation, extractAnswer, runMember, resolveCommand } from '../lib/members.mjs';

const FAKE = fileURLToPath(new URL('./fakes/fake-cli.mjs', import.meta.url));
const NODE = process.execPath;

const NEON = { id: 'neon', displayName: 'Gemini 4 Neon', command: 'agy', model: 'gemini-4-neon-high' };
const ASTRA = { id: 'astra', displayName: 'ChatGPT Astra 6.2', command: 'codex', model: 'gpt-6.2-astra', effort: 'high' };
const FABLE = { id: 'fable', displayName: 'Claude Fable 5.2', command: 'claude', model: 'claude-fable-5-2' };
const FORMAT = { neon: 'agy', astra: 'codex', fable: 'claude' };

// Exact argv from docs/findings.md V6 (first element = command).
const ARGV = {
  neon: ['agy', '--model', 'gemini-4-neon-high',
    '--settings', '{"agentMode":"","toolPermission":"request-review","permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}',
    '--disable-slash-commands',
    '--input-format', 'stream-json', '--output-format', 'stream-json',
    '-p', ''],
  astra: ['codex', 'exec', '-m', 'gpt-6.2-astra',
    '-c', 'model_reasoning_effort=high', '-c', 'approval_policy=never',
    '-c', 'windows.sandbox=elevated', '--sandbox', 'read-only',
    '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--ephemeral',
    '--color', 'never', '--json',
    '--disable', 'apps', '--disable', 'plugins', '--disable', 'remote_plugin',
    '--disable', 'hooks', '--disable', 'memories',
    '--disable', 'browser_use', '--disable', 'browser_use_external',
    '--disable', 'computer_use', '--disable', 'in_app_browser',
    '--disable', 'image_generation', '--disable', 'goals',
    '--disable', 'skill_search', '--disable', 'skill_mcp_dependency_install',
    '--disable', 'multi_agent',
    '-c', 'project_doc_max_bytes=0', '-c', 'include_apps_instructions=false',
    '-'],
  fable: ['claude', '-p', '--model', 'claude-fable-5-2',
    '--safe-mode', '--permission-mode', 'plan', '--permission-prompts', 'none',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--no-session-persistence', '--output-format', 'json'],
};

async function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; process.env[k] = v; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

async function waitGone(pid, ms = 3000) {
  const end = Date.now() + ms;
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
}

function pidsFrom(stdout) {
  const m = /PID (\d+) CHILD (\d+)/.exec(stdout);
  assert.ok(m, `sleeper printed its pids: ${JSON.stringify(stdout)}`);
  return [Number(m[1]), Number(m[2])];
}

const fake = (mode, format, extra = {}) => ({ ...process.env, FAKE_MODE: mode, FAKE_FORMAT: format, ...extra });

// ---------- runProcess ----------

test('runProcess: passes stdin, returns stdout and exit code', async () => {
  const r = await runProcess(NODE, [FAKE], { stdin: 'hello stdin', cwd: process.cwd(), env: fake('echo', 'raw'), timeoutMs: 10000 });
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), 'hello stdin');
  assert.equal(r.timedOut, false);
  assert.ok(Number.isFinite(r.ms) && r.ms >= 0);
});

test('runProcess: timeout kills the whole tree and resolves', async () => {
  const started = Date.now();
  const r = await runProcess(NODE, [FAKE], { stdin: '', cwd: process.cwd(), env: fake('sleep', 'raw'), timeoutMs: 1000 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - started < 5000, 'resolved promptly after the timeout');
  const [pid, child] = pidsFrom(r.stdout);
  assert.ok(await waitGone(pid), 'fake CLI process is gone');
  assert.ok(await waitGone(child), 'grandchild process is gone');
});

test('runProcess: missing command resolves with code null and the error in stderr', async () => {
  const r = await runProcess('council-no-such-cli-xyz', [], { stdin: 'x', cwd: process.cwd(), env: process.env, timeoutMs: 5000 });
  assert.equal(r.code, null);
  assert.equal(r.timedOut, false);
  assert.match(r.stderr, /ENOENT/);
});

test('runProcess: caps stdout and stderr and marks the truncation', async () => {
  const r = await runProcess(NODE, [FAKE], { stdin: '', cwd: process.cwd(), env: fake('big', 'raw', { FAKE_BYTES: '5000' }), timeoutMs: 10000, maxBytes: 1000 });
  assert.equal(r.stdout, `${'x'.repeat(1000)}\n[truncated]`);
  assert.equal(r.stderr, `${'y'.repeat(1000)}\n[truncated]`);
  const small = await runProcess(NODE, [FAKE], { stdin: '', cwd: process.cwd(), env: fake('big', 'raw', { FAKE_BYTES: '1000' }), timeoutMs: 10000, maxBytes: 1000 });
  assert.equal(small.stdout, 'x'.repeat(1000));
});

test('killAllChildren kills every live child', async () => {
  const p = runProcess(NODE, [FAKE], { stdin: '', cwd: process.cwd(), env: fake('sleep', 'raw'), timeoutMs: 60000 });
  await new Promise((r) => setTimeout(r, 1500));
  killAllChildren();
  const r = await p;
  assert.equal(r.timedOut, false);
  assert.notEqual(r.code, 0);
  const [pid, child] = pidsFrom(r.stdout);
  assert.ok(await waitGone(pid), 'fake CLI process is gone');
  assert.ok(await waitGone(child), 'grandchild process is gone');
});

// ---------- buildInvocation ----------

for (const member of [NEON, ASTRA, FABLE]) {
  test(`buildInvocation(${member.id}) matches findings V6 argv and sets a clean child env`, async () => {
    await withEnv({ CLAUDE_CODE_SESSION_ID: 'leak1', ANTHROPIC_BASE_URL: 'leak2', claudecode_lower: 'leak3', COUNCIL_KEEP_ME: 'kept' }, () => {
      const inv = buildInvocation(member, 'C:/proj');
      assert.deepEqual([inv.command, ...inv.args], ARGV[member.id]);
      assert.equal(inv.env.COUNCIL_CHILD, '1');
      assert.equal(inv.env.COUNCIL_KEEP_ME, 'kept');
      assert.deepEqual(Object.keys(inv.env).filter((k) => /^(ANTHROPIC_|CLAUDE)/i.test(k)), []);
    });
  });
}

test('buildInvocation never adds permission-bypass flags', () => {
  for (const m of [NEON, ASTRA, FABLE]) {
    const joined = buildInvocation(m, 'C:/proj').args.join(' ');
    assert.doesNotMatch(joined, /dangerously|yolo|danger-full-access|bypassPermissions/i);
  }
});

test('buildInvocation rejects an unknown member id', () => {
  assert.throws(() => buildInvocation({ id: 'zz', displayName: 'Z', command: 'z', model: 'z' }, 'C:/proj'), /unknown member/);
});

// ---------- extractAnswer ----------

test('extractAnswer(neon): last result event, SUCCESS only', () => {
  const out = [
    '{"event":"init","conversation_id":"9445968a","init":{"model":"gemini-4-neon-high","cwd":"C:/p","tools":["read_file"],"permission_mode":"request-review"}}',
    '{"event":"step_update","step_update":{"text_delta":"PRO"}}',
    'not json at all',
    '{"event":"result","result":{"conversation_id":"9445968a","status":"SUCCESS","response":"PROBE-LINE-7Q2X\\n","duration_seconds":8.3,"num_turns":1,"usage":{}}}',
  ].join('\n');
  assert.equal(extractAnswer('neon', out), 'PROBE-LINE-7Q2X');
  assert.equal(extractAnswer('neon', '{"event":"result","result":{"status":"ERROR","error":"x","response":"partial"}}'), '');
  assert.equal(extractAnswer('neon', ''), '');
});

test('extractAnswer(astra): last agent_message, only with turn.completed', () => {
  const lines = [
    '{"type":"thread.started","thread_id":"01a2661c"}',
    '{"type":"turn.started"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"unrecognized configuration settings ignored"}}',
    '{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"I’ll read the first line of `probe.txt`."}}',
    '{"type":"item.started","item":{"id":"item_3","type":"command_execution","command":"Get-Content probe.txt"}}',
    '{"type":"item.completed","item":{"id":"item_3","type":"command_execution","aggregated_output":"PROBE-LINE-7Q2X\\r\\n","exit_code":0,"status":"completed"}}',
    '{"type":"item.completed","item":{"id":"item_4","type":"agent_message","text":"PROBE-LINE-7Q2X"}}',
  ];
  assert.equal(extractAnswer('astra', [...lines, '{"type":"turn.completed","usage":{}}'].join('\r\n')), 'PROBE-LINE-7Q2X');
  assert.equal(extractAnswer('astra', lines.join('\n')), '');
});

test('extractAnswer(fable): result when is_error is false', () => {
  assert.equal(extractAnswer('fable', '{"type":"result","subtype":"success","is_error":false,"result":"  PROBE-LINE-7Q2X\\n","num_turns":1}\n'), 'PROBE-LINE-7Q2X');
  assert.equal(extractAnswer('fable', '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","result":"Failed to authenticate"}'), '');
  assert.equal(extractAnswer('fable', 'garbage'), '');
});

test('extractAnswer: unknown member gives empty answer', () => {
  assert.equal(extractAnswer('zz', 'anything'), '');
});

// ---------- runMember (fake CLI via injected command/args) ----------

const cwd = process.cwd();
const viaFake = { command: NODE, args: [FAKE] };

for (const member of [NEON, ASTRA, FABLE]) {
  test(`runMember(${member.id}): echo returns ok and the text (stdin format per CLI)`, async () => {
    const r = await withEnv({ FAKE_MODE: 'echo', FAKE_FORMAT: FORMAT[member.id] },
      () => runMember(member, 'Say "hi"\nline two', { cwd, timeoutMs: 10000, ...viaFake }));
    assert.equal(r.ok, true, r.error);
    assert.equal(r.id, member.id);
    assert.equal(r.displayName, member.displayName);
    assert.equal(r.text, 'Say "hi"\nline two');
    assert.equal(r.error, undefined);
    assert.ok(Number.isFinite(r.ms));
  });

  test(`runMember(${member.id}): child gets COUNCIL_CHILD=1 and no ANTHROPIC_/CLAUDE vars`, async () => {
    const r = await withEnv({ FAKE_MODE: 'env', FAKE_FORMAT: FORMAT[member.id], CLAUDE_CODE_SESSION_ID: 'x', ANTHROPIC_BASE_URL: 'y' },
      () => runMember(member, 'p', { cwd, timeoutMs: 10000, ...viaFake }));
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(JSON.parse(r.text), { COUNCIL_CHILD: '1', leaked: [] });
  });

  test(`runMember(${member.id}): CLI failure output with exit 0 is not ok`, async () => {
    const r = await withEnv({ FAKE_MODE: 'fail', FAKE_FORMAT: FORMAT[member.id] },
      () => runMember(member, 'p', { cwd, timeoutMs: 10000, ...viaFake }));
    assert.equal(r.ok, false);
    assert.equal(r.text, '');
    assert.equal(typeof r.error, 'string');
    assert.doesNotMatch(r.error, /\n/);
  });

  test(`runMember(${member.id}): empty answer is not ok`, async () => {
    const r = await withEnv({ FAKE_MODE: 'empty', FAKE_FORMAT: FORMAT[member.id] },
      () => runMember(member, 'p', { cwd, timeoutMs: 10000, ...viaFake }));
    assert.equal(r.ok, false);
    assert.equal(r.error, 'empty answer');
  });
}

test('runMember: exit 1 gives ok false and "exit 1: <first stderr line>"', async () => {
  const r = await withEnv({ FAKE_MODE: 'exit1', FAKE_FORMAT: 'codex' },
    () => runMember(ASTRA, 'p', { cwd, timeoutMs: 10000, ...viaFake }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'exit 1: boom: fake failure');
});

test('runMember: sleeper with timeoutMs 500 gives "timeout after 0.5s" and the process is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'council-sleep-'));
  const pidfile = join(dir, 'pids.txt');
  try {
    const started = Date.now();
    const r = await withEnv({ FAKE_MODE: 'sleep', FAKE_FORMAT: 'agy', FAKE_PIDFILE: pidfile },
      () => runMember(NEON, 'p', { cwd, timeoutMs: 500, ...viaFake }));
    assert.ok(Date.now() - started < 4000, 'honors timeoutMs');
    assert.equal(r.ok, false);
    assert.equal(r.error, 'timeout after 0.5s');
    assert.equal(r.text, '');
    if (existsSync(pidfile)) {
      const [pid, child] = pidsFrom(readFileSync(pidfile, 'utf8'));
      assert.ok(await waitGone(pid), 'fake CLI process is gone');
      assert.ok(await waitGone(child), 'grandchild process is gone');
    } else {
      // Killed before it got to write its pids: it must never write them later.
      await new Promise((res) => setTimeout(res, 1500));
      assert.equal(existsSync(pidfile), false, 'killed process never came back');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runMember: missing command gives "not found: <cmd>" and never rejects', async () => {
  const r = await runMember({ ...NEON, command: 'council-no-such-cli-xyz' }, 'p', { cwd, timeoutMs: 5000 });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'not found: council-no-such-cli-xyz');
  assert.equal(r.id, 'neon');
});

test('runMember: unknown member resolves ok false instead of rejecting', async () => {
  const r = await runMember({ id: 'zz', displayName: 'Z', command: 'z', model: 'z' }, 'p', { cwd, timeoutMs: 5000 });
  assert.equal(r.ok, false);
  assert.match(r.error, /unknown member/);
});

test('runMember: temp cwd is honored', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'council-cwd-'));
  try {
    const r = await withEnv({ FAKE_MODE: 'cwd', FAKE_FORMAT: 'claude' },
      () => runMember(FABLE, 'x', { cwd: dir, timeoutMs: 10000, ...viaFake }));
    assert.equal(r.ok, true, r.error);
    assert.equal(realpathSync(r.text).toLowerCase(), realpathSync(dir).toLowerCase());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------- command resolution (never from the child's cwd) ----------

function tempDirs() {
  const root = mkdtempSync(join(tmpdir(), 'council-resolve-'));
  const cwdDir = join(root, 'project');
  const pathDir = join(root, 'bin');
  for (const d of [cwdDir, pathDir]) mkdirSync(d);
  return { root, cwdDir, pathDir };
}

const WIN = process.platform === 'win32';
const exeName = (n) => (WIN ? `${n}.exe` : n);

test('runMember: an agy.exe in the project cwd (not on PATH) is never used', async () => {
  const { root, cwdDir, pathDir } = tempDirs();
  try {
    writeFileSync(join(cwdDir, exeName('agy')), 'not a real program', { mode: 0o755 });
    const r = await withEnv({ PATH: pathDir }, () => runMember(NEON, 'p', { cwd: cwdDir, timeoutMs: 5000 }));
    assert.equal(r.ok, false);
    assert.equal(r.error, 'not found: agy');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resolveCommand: skips a PATH entry equal to the cwd, empty and relative entries', () => {
  const { root, cwdDir, pathDir } = tempDirs();
  try {
    writeFileSync(join(cwdDir, exeName('agy')), 'x', { mode: 0o755 });
    const PATH = ['', 'relative-dir', `${cwdDir.toUpperCase()}${WIN ? '\\' : '/'}`, cwdDir, pathDir].join(WIN ? ';' : ':');
    const saved = process.env.PATH;
    process.env.PATH = PATH;
    try {
      if (WIN) assert.equal(resolveCommand('agy', cwdDir), null); // upper-cased + trailing slash still skipped
      writeFileSync(join(pathDir, exeName('agy')), 'x', { mode: 0o755 });
      const hit = resolveCommand('agy', cwdDir);
      const want = join(pathDir, exeName('agy'));
      assert.equal(WIN ? hit?.toLowerCase() : hit, WIN ? want.toLowerCase() : want); // PATHEXT case varies
    } finally { process.env.PATH = saved; }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resolveCommand: absolute command is kept; relative paths are refused', () => {
  assert.equal(resolveCommand(NODE, process.cwd()), NODE);
  assert.equal(resolveCommand('./agy', process.cwd()), null);
  assert.equal(resolveCommand('bin\\agy', process.cwd()), null);
});

test('resolveCommand (win32): a .cmd hit is treated as not found', { skip: !WIN }, () => {
  const { root, cwdDir, pathDir } = tempDirs();
  try {
    writeFileSync(join(pathDir, 'council-tool.cmd'), '@echo off');
    const saved = process.env.PATH;
    process.env.PATH = pathDir;
    try {
      assert.equal(resolveCommand('council-tool', cwdDir), null);
      assert.equal(resolveCommand('council-tool.cmd', cwdDir), null);
    } finally { process.env.PATH = saved; }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runMember: a bare command found on PATH runs (node via PATH)', async () => {
  const r = await withEnv({ PATH: dirname(NODE), FAKE_MODE: 'echo', FAKE_FORMAT: 'codex' },
    () => runMember(ASTRA, 'via path', { cwd, timeoutMs: 10000, command: 'node', args: [FAKE] }));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.text, 'via path');
});

// ---------- exit codes with JSON failure output ----------

test('runMember(fable): exit != 0 with is_error JSON reports the result line, not stderr', async () => {
  const r = await withEnv({ FAKE_MODE: 'failexit', FAKE_FORMAT: 'claude' },
    () => runMember(FABLE, 'p', { cwd, timeoutMs: 10000, ...viaFake }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'exit 1: Failed to authenticate');
});

test('runMember(astra): exit != 0 keeps the first stderr line', async () => {
  const r = await withEnv({ FAKE_MODE: 'failexit', FAKE_FORMAT: 'codex' },
    () => runMember(ASTRA, 'p', { cwd, timeoutMs: 10000, ...viaFake }));
  assert.equal(r.error, 'exit 1: [warning] something unrelated');
});
