import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, linkSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadState, saveState } from '../lib/state.mjs';
import { askEntries } from '../scripts/council-cli.mjs';

const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(PLUGIN_ROOT, 'scripts', 'council-cli.mjs');
const HOOKS_JSON = join(PLUGIN_ROOT, 'hooks', 'hooks.json');
const COMMAND_MD = join(PLUGIN_ROOT, 'commands', 'council.md');
const SESSION = 'sess-cli-1';
const STATUS = 'aStack Council is debating: Neon, Astra, Fable';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'council-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Environment without host-session variables, so a test never touches the real plugin data folder.
function baseEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(ANTHROPIC_|CLAUDE|COUNCIL_)/i.test(k)) env[k] = v;
  }
  return { ...env, ...extra };
}

function runCli(args, env) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', timeout: 60000 });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// ---------- hooks.json ----------

test('hooks.json parses and wires every event, matcher, script and timeout', () => {
  const parsed = JSON.parse(readFileSync(HOOKS_JSON, 'utf8'));
  const expected = [
    { event: 'PreToolUse', matcher: 'ExitPlanMode', file: 'hook-exitplan.mjs', timeout: 1200, statusMessage: STATUS },
    { event: 'PreToolUse', matcher: 'AskUserQuestion', file: 'hook-ask-pre.mjs', timeout: 10 },
    { event: 'PostToolUse', matcher: 'AskUserQuestion', file: 'hook-ask-post.mjs', timeout: 1200, statusMessage: STATUS },
    { event: 'PostToolUse', matcher: 'ExitPlanMode', file: 'hook-exitplan-post.mjs', timeout: 10 },
    { event: 'Stop', file: 'hook-stop.mjs', timeout: 1200, statusMessage: STATUS },
    { event: 'UserPromptSubmit', file: 'hook-prompt.mjs', timeout: 1200 },
    { event: 'SessionStart', file: 'hook-session.mjs', timeout: 10 },
  ];
  const actual = [];
  for (const [event, groups] of Object.entries(parsed.hooks)) {
    for (const group of groups) {
      for (const h of group.hooks) {
        assert.equal(h.type, 'command');
        const m = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([a-z0-9-]+\.mjs)"$/.exec(h.command);
        assert.ok(m, `unexpected command form: ${h.command}`);
        assert.ok(existsSync(join(PLUGIN_ROOT, 'scripts', m[1])), `missing script ${m[1]}`);
        const row = { event, ...(group.matcher !== undefined ? { matcher: group.matcher } : {}), file: m[1], timeout: h.timeout };
        if (h.statusMessage !== undefined) row.statusMessage = h.statusMessage;
        actual.push(row);
      }
    }
  }
  const key = (r) => `${r.event}|${r.matcher ?? ''}|${r.file}`;
  assert.deepEqual([...actual].sort((a, b) => key(a).localeCompare(key(b))),
    [...expected].sort((a, b) => key(a).localeCompare(key(b))));
});

// ---------- commands/council.md ----------

test('council.md has the required description and tells Claude how to run the CLI', () => {
  const text = readFileSync(COMMAND_MD, 'utf8');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  assert.ok(fm, 'frontmatter missing');
  assert.match(fm[1], /^description: Ask the council \(Neon, Astra, Fable\) to debate a question, or \/astack-council:council off\|on\|status$/m);
  const body = fm[2];
  assert.ok(body.includes('The user ran `/astack-council:council` with these arguments'), 'body names the registered command');
  for (const needle of ['$ARGUMENTS', '--session', '--question-file', 'off', 'on', 'status', 'background', '${CLAUDE_PLUGIN_DATA}']) {
    assert.ok(body.includes(needle), `body lacks ${needle}`);
  }
});

test('council.md and README never use the short /council form outside /astack-council:council', () => {
  for (const file of [COMMAND_MD, join(PLUGIN_ROOT, 'README.md')]) {
    const text = readFileSync(file, 'utf8');
    assert.ok(text.includes('/astack-council:council'), `${file} names the registered command`);
    const stray = text.match(/(?<!astack-council:)\/council(?![\w-])/g);
    assert.equal(stray, null, `${file} has a short /council form`);
    assert.ok(!text.replaceAll('/astack-council:council', '').includes('/council '), `${file} has "/council "`);
  }
});

test('askEntries: a typed /council prompt counts as the command; /councillor does not', () => {
  const prompt = (content) => ({ type: 'user', message: { content }, origin: { kind: 'human' } });
  const before = [prompt('Which store?'), { type: 'assistant', message: { content: [{ type: 'text', text: 'SQLite or JSON.' }] } }];
  for (const typed of ['/council what next?', '  /council what next?  ', '/council']) {
    const entries = [...before, prompt(typed), { type: 'assistant', message: { content: [{ type: 'text', text: 'heads-up' }] } }];
    assert.deepEqual(askEntries(entries), before, typed);
  }
  for (const typed of ['/councillor what next?', 'ask /council later', '/council-x']) {
    const entries = [...before, prompt(typed)];
    assert.deepEqual(askEntries(entries), entries, typed);
  }
  const command = prompt('<command-message>council</command-message>\n<command-name>/astack-council:council</command-name>');
  assert.deepEqual(askEntries([...before, command]), before);
});

// ---------- off / on ----------

test('off then on toggles paused in the state file and keeps the plan entries', (t) => {
  const data = tempDir(t);
  saveState(data, SESSION, { paused: false, plans: { 'plan-mode': { reviewedHash: 'abc' } } });
  const env = baseEnv({ CLAUDE_PLUGIN_DATA: data });

  const off = runCli(['off', '--session', SESSION], env);
  assert.equal(off.code, 0, off.stderr);
  assert.equal(off.stdout.trim(), 'Council auto-review paused.');
  assert.equal(loadState(data, SESSION).paused, true);
  assert.deepEqual(loadState(data, SESSION).plans, { 'plan-mode': { reviewedHash: 'abc' } });

  const on = runCli(['on', '--session', SESSION], env);
  assert.equal(on.code, 0, on.stderr);
  assert.equal(on.stdout.trim(), 'Council auto-review on.');
  assert.equal(loadState(data, SESSION).paused, false);
  assert.deepEqual(loadState(data, SESSION).plans, { 'plan-mode': { reviewedHash: 'abc' } });
});

test('--data overrides CLAUDE_PLUGIN_DATA', (t) => {
  const envData = tempDir(t);
  const flagData = tempDir(t);
  const r = runCli(['off', '--session', SESSION, '--data', flagData], baseEnv({ CLAUDE_PLUGIN_DATA: envData }));
  assert.equal(r.code, 0, r.stderr);
  assert.equal(loadState(flagData, SESSION).paused, true);
  assert.equal(existsSync(join(envData, 'state')), false);
});

test('without --data or CLAUDE_PLUGIN_DATA the plugin data folder under the config dir is used', (t) => {
  const config = tempDir(t);
  const r = runCli(['off', '--session', SESSION], baseEnv({ CLAUDE_CONFIG_DIR: config }));
  assert.equal(r.code, 0, r.stderr);
  assert.equal(loadState(join(config, 'plugins', 'data', 'astack-council-astack'), SESSION).paused, true);
});

// ---------- usage errors ----------

test('unknown subcommand prints usage and exits 2', (t) => {
  const data = tempDir(t);
  const r = runCli(['frobnicate', '--session', SESSION], baseEnv({ CLAUDE_PLUGIN_DATA: data }));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Usage: council-cli\.mjs <ask\|off\|on\|status> --session <id>/);
  assert.equal(r.stdout, '');
});

test('no subcommand or a missing --session exits 2', (t) => {
  const data = tempDir(t);
  const env = baseEnv({ CLAUDE_PLUGIN_DATA: data });
  assert.equal(runCli([], env).code, 2);
  const r = runCli(['off'], env);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Usage:/);
  assert.equal(existsSync(join(data, 'state')), false);
});

test('an invalid session id exits 2 and writes nothing', (t) => {
  const data = tempDir(t);
  const r = runCli(['off', '--session', '../evil'], baseEnv({ CLAUDE_PLUGIN_DATA: data }));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /invalid session id/);
  assert.deepEqual(readdirSync(data), []);
});

test('COUNCIL_CHILD=1: exits 0 silently and does nothing', (t) => {
  const data = tempDir(t);
  for (const args of [['off', '--session', SESSION], ['frobnicate'], ['status', '--session', SESSION]]) {
    const r = runCli(args, baseEnv({ CLAUDE_PLUGIN_DATA: data, COUNCIL_CHILD: '1' }));
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  }
  assert.deepEqual(readdirSync(data), []);
});

// ---------- ask ----------

const line = (o) => JSON.stringify(o);
function transcriptFile(dir) {
  const file = join(dir, 'transcript.jsonl');
  const ts = '2026-12-11T10:00:00.000Z';
  writeFileSync(file, [
    line({ type: 'user', timestamp: ts, message: { content: 'Should we store sessions in SQLite?' }, origin: { kind: 'human' } }),
    line({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text: 'Options: SQLite or plain JSON files.' }] } }),
    line({ type: 'user', timestamp: ts, origin: { kind: 'human' },
      message: { content: '<command-message>council</command-message>\n<command-name>/astack-council:council</command-name>\n<command-args>Which store?</command-args>' } }),
    line({ type: 'user', timestamp: ts, isMeta: true, message: { content: [{ type: 'text', text: 'expanded command body' }] } }),
    line({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text: 'HEADS-UP LINE' }] } }),
  ].join('\n'), 'utf8');
  return file;
}

function askSetup(t, { transcript = true } = {}) {
  const data = tempDir(t);
  const work = tempDir(t);
  if (transcript) {
    mkdirSync(join(data, 'sessions'), { recursive: true });
    writeFileSync(join(data, 'sessions', `${SESSION}.json`),
      JSON.stringify({ transcriptPath: transcriptFile(work), cwd: work }), 'utf8');
  }
  const question = join(work, 'question.txt');
  writeFileSync(question, 'Which store should we use for sessions?\n', 'utf8');
  return { data, work, question };
}

function onlyReport(data) {
  const dir = join(data, 'runs', SESSION);
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /-ask\.md$/);
  return readFileSync(join(dir, files[0]), 'utf8');
}

test('ask (fake runner) prints the advisory and the ask instructions; context is the turn before /council', (t) => {
  const { data, work, question } = askSetup(t);
  const r = runCli(['ask', '--session', SESSION, '--question-file', question],
    baseEnv({ CLAUDE_PLUGIN_DATA: data, COUNCIL_TEST_FAKE: '1' }));
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /<council-advisory>\naStack Council advisory \(kind: ask\)/);
  assert.match(r.stdout, /<\/council-advisory>/);
  assert.match(r.stdout, /Summarize the debate for the user as their options with trade-offs/);
  assert.match(r.stdout, /untrusted/i);

  const report = onlyReport(data);
  assert.ok(r.stdout.includes(join(data, 'runs', SESSION)), 'digest names the report path');
  assert.match(report, /### Subject\n\nWhich store should we use for sessions\?/);
  assert.match(report, /- Project directory: .+/);
  assert.ok(report.includes(`- Project directory: ${work}`));
  const context = /### Recent conversation \(excerpt\)\n\n([\s\S]*?)\n\n### Subject/.exec(report)[1];
  assert.match(context, /Should we store sessions in SQLite\?/);
  assert.match(context, /Options: SQLite or plain JSON files\./);
  assert.doesNotMatch(context, /command-name|HEADS-UP LINE|Claude/);
});

test('ask runs while automatic review is paused', (t) => {
  const { data, question } = askSetup(t);
  saveState(data, SESSION, { paused: true, plans: {} });
  const r = runCli(['ask', '--session', SESSION, '--question-file', question],
    baseEnv({ CLAUDE_PLUGIN_DATA: data, COUNCIL_TEST_FAKE: '1' }));
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /<council-advisory>/);
  assert.equal(loadState(data, SESSION).paused, true);
});

test('ask without a session record or readable transcript runs with empty context', (t) => {
  const { data, question } = askSetup(t, { transcript: false });
  const r = runCli(['ask', '--session', SESSION, '--question-file', question],
    baseEnv({ CLAUDE_PLUGIN_DATA: data, COUNCIL_TEST_FAKE: '1' }));
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /<council-advisory>/);
  assert.match(onlyReport(data), /### Recent conversation \(excerpt\)\n\n\(none\)/);

  // A session record pointing to a missing transcript behaves the same.
  mkdirSync(join(data, 'sessions'), { recursive: true });
  writeFileSync(join(data, 'sessions', `${SESSION}.json`), JSON.stringify({ transcriptPath: join(data, 'nope.jsonl'), cwd: data }));
  const r2 = runCli(['ask', '--session', SESSION, '--question-file', question],
    baseEnv({ CLAUDE_PLUGIN_DATA: data, COUNCIL_TEST_FAKE: '1' }));
  assert.equal(r2.code, 0, r2.stderr);
  assert.match(r2.stdout, /<council-advisory>/);
});

test('ask with a missing or empty question file exits 2 and runs nothing', (t) => {
  const { data, work } = askSetup(t);
  const env = baseEnv({ CLAUDE_PLUGIN_DATA: data, COUNCIL_TEST_FAKE: '1' });
  assert.equal(runCli(['ask', '--session', SESSION], env).code, 2);
  assert.equal(runCli(['ask', '--session', SESSION, '--question-file', join(work, 'missing.txt')], env).code, 2);
  const empty = join(work, 'empty.txt');
  writeFileSync(empty, '  \n', 'utf8');
  const r = runCli(['ask', '--session', SESSION, '--question-file', empty], env);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /question/i);
  assert.equal(existsSync(join(data, 'runs')), false);
});

// ---------- status ----------

test('status reports the pause state and not-found member CLIs', (t) => {
  const data = tempDir(t);
  const emptyBin = tempDir(t);
  saveState(data, SESSION, { paused: true, plans: {} });
  const r = runCli(['status', '--session', SESSION], baseEnv({ CLAUDE_PLUGIN_DATA: data, PATH: emptyBin, Path: emptyBin }));
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.equal(lines[0], 'Automatic plan review: paused (/astack-council:council on to resume)');
  assert.ok(lines.includes('Gemini 4 Neon: not found: agy'), r.stdout);
  assert.ok(lines.includes('ChatGPT Astra 6.3: not found: codex'), r.stdout);
  assert.ok(lines.includes('Claude Fable 5.2: not found: claude'), r.stdout);
  assert.ok(lines.some((l) => l.startsWith('Claude CLI sign-in: unknown')), r.stdout);
});

test('status reports ok for CLIs that answer --version', (t) => {
  const data = tempDir(t);
  const bin = tempDir(t);
  const ext = process.platform === 'win32' ? '.exe' : '';
  for (const name of ['agy', 'codex', 'claude']) {
    const target = join(bin, name + ext);
    try { linkSync(process.execPath, target); } catch { copyFileSync(process.execPath, target); }
  }
  const r = runCli(['status', '--session', SESSION], baseEnv({ CLAUDE_PLUGIN_DATA: data, PATH: bin, Path: bin }));
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.equal(lines[0], 'Automatic plan review: on');
  for (const name of ['Gemini 4 Neon', 'ChatGPT Astra 6.3', 'Claude Fable 5.2']) {
    assert.ok(lines.includes(`${name}: ok`), r.stdout);
  }
  // node standing in for `claude` cannot answer `auth status`.
  assert.ok(lines.some((l) => l.startsWith('Claude CLI sign-in: unknown')), r.stdout);
});
