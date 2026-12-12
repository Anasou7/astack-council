import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadState, saveState, planHash } from '../lib/state.mjs';
import { handle as askPre } from '../scripts/hook-ask-pre.mjs';
import { handle as askPost } from '../scripts/hook-ask-post.mjs';
import { handle as promptHook } from '../scripts/hook-prompt.mjs';
import { handle as sessionHook, sessionRules } from '../scripts/hook-session.mjs';
import { handle as exitPlan } from '../scripts/hook-exitplan.mjs';
import { DENY_REASON } from '../scripts/hook-ask-pre.mjs';

const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

const MEMBERS = [
  { id: 'neon', displayName: 'Gemini 4 Neon', command: 'agy', model: 'gemini-4-neon-high' },
  { id: 'astra', displayName: 'ChatGPT Astra 6.2', command: 'codex', model: 'gpt-6.2-astra', effort: 'high' },
  { id: 'fable', displayName: 'Claude Fable 5.2', command: 'claude', model: 'claude-fable-5-2' },
];
const CONFIG = {
  members: MEMBERS,
  perCallTimeoutMs: 240000,
  digestCap: 8000,
  planGlobs: ['docs/superpowers/plans/**/*.md', 'docs/**/*plan*.md'],
};
const SESSION = 'sess-1';
const NOW = '2026-12-11T10:00:00.000Z';
const NAME_WORDS = ['Gemini', 'ChatGPT', 'Claude', 'Neon', 'Astra', 'Fable'];
const DENY_TEXT = "Add an option labeled exactly 'Ask the council' to every question, with at most 3 other options per question.";
const HEADS_UP = 'aStack Council is reviewing this plan (about 5–10 min)…';

function okResult(kind) {
  return {
    kind,
    stage1: MEMBERS.map((m) => ({
      id: m.id, displayName: m.displayName, ok: true, ms: 1,
      text: `Looks fine.\nKEY POINTS:\n- point from ${m.id}\nRECOMMENDATION: option one`,
    })),
    stage2: [],
    labelToMember: {},
    aggregate: [],
    missing: [],
    allFailed: false,
    stage2Skipped: 'Stage 2 (cross-review) skipped in this fake.',
  };
}

function fakeDebate() {
  const calls = [];
  return {
    calls,
    runDebate: async (brief, opts) => {
      calls.push({ brief, opts });
      return okResult(brief.kind);
    },
  };
}

const neverRunMember = async () => {
  throw new Error('runMember must not be called in these tests');
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'council-card-hooks-'));
  const dataDir = join(root, 'data');
  const cwd = join(root, 'project');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  return { root, dataDir, cwd, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeTranscript(dir, entries, name = 'transcript.jsonl') {
  const file = join(dir, name);
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  return file;
}

const userPrompt = (text, timestamp = '2026-12-11T09:00:00.000Z') => ({
  type: 'user', message: { role: 'user', content: text }, timestamp, origin: { kind: 'human' },
});
const assistantText = (text, timestamp = '2026-12-11T09:00:01.000Z') => ({
  type: 'assistant', message: { content: [{ type: 'text', text }] }, timestamp,
});
const toolUse = (id, name, input, timestamp = '2026-12-11T09:00:02.000Z') => ({
  type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, timestamp,
});
const wrapUp = (id, ask, labels) => toolUse(id, 'mcp__ccd_turn__wrap_up', {
  recap: 'Done.', ask, actions: labels.map((label) => ({ label, action: label })),
});

function deps(ctx, fake, extra = {}) {
  return { dataDir: ctx.dataDir, config: CONFIG, runDebate: fake.runDebate, runMember: neverRunMember, now: () => NOW, ...extra };
}

const opt = (label, description = `${label} description`) => ({ label, description });
const question = (q, labels) => ({ question: q, header: 'Pick', options: labels.map((l) => opt(l)), multiSelect: false });

function preInput(questions, transcriptPath = 'none.jsonl') {
  return {
    session_id: SESSION, transcript_path: transcriptPath, cwd: 'C:\\nowhere', hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion', tool_input: { questions },
  };
}

// ---------- hook-ask-pre ----------

function assertDenyText(out) {
  assert.ok(out, 'expected a deny, got null');
  assert.deepEqual(out, {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: DENY_TEXT },
  });
}

test('ask-pre: a card without the option is denied with the exact text', () => {
  assertDenyText(askPre(preInput([question('Which cache?', ['Redis', 'In-process LRU'])])));
});

test('ask-pre: a card with the option on every question gives null', () => {
  assert.equal(askPre(preInput([
    question('Which cache?', ['Redis', 'In-process LRU', 'Ask the council']),
    question('Which store?', ['Ask the council', 'Postgres', 'SQLite', 'Files']),
  ])), null);
});

test('ask-pre: one question without the option denies the whole card', () => {
  assertDenyText(askPre(preInput([
    question('Which cache?', ['Redis', 'Ask the council']),
    question('Which store?', ['Postgres', 'SQLite']),
  ])));
});

test('ask-pre: the label must match exactly', () => {
  assertDenyText(askPre(preInput([question('Which cache?', ['Redis', 'ask the council'])])));
  assertDenyText(askPre(preInput([question('Which cache?', ['Redis', 'Ask the council (recommended)'])])));
});

test('ask-pre: 5 options (4 others plus the council option) are denied', () => {
  assertDenyText(askPre(preInput([question('Which cache?', ['A', 'B', 'C', 'D', 'Ask the council'])])));
});

test('ask-pre: enforced even when the council is paused', () => {
  const ctx = setup();
  try {
    saveState(ctx.dataDir, SESSION, { paused: true, plans: {} });
    assertDenyText(askPre(preInput([question('Which cache?', ['Redis'])]), { dataDir: ctx.dataDir }));
  } finally { ctx.cleanup(); }
});

// ---------- hook-ask-pre: no message-text gate (Task 9c) ----------

const GOOD_CARD = [question('Which cache?', ['Redis', 'In-process LRU', 'Ask the council'])];

test('ask-pre: a valid card with no message text in the turn gives null', () => {
  const ctx = setup();
  try {
    const t = writeTranscript(ctx.root, [
      userPrompt('Old request'), assistantText('Older turn text.'), userPrompt('Pick a cache'), toolUse('ask-1', 'AskUserQuestion', { questions: GOOD_CARD }),
    ]);
    assert.equal(askPre(preInput(GOOD_CARD, t)), null);
    assert.equal(existsSync(join(ctx.dataDir, 'state')), false, 'no state written');
  } finally { ctx.cleanup(); }
});

test('wording: DENY_REASON, the session rules and the heads-up deny never say "considered"', async () => {
  assert.equal(DENY_REASON, DENY_TEXT);
  assert.doesNotMatch(DENY_REASON, /considered/i);
  assert.doesNotMatch(sessionRules('s', '/r'), /considered/i);
  const ctx = setup();
  try {
    const t = writeTranscript(ctx.root, [userPrompt('Plan it'), assistantText('Plan follows.')]);
    const noDebate = async () => { throw new Error('no debate expected'); };
    const out = await exitPlan({
      session_id: SESSION, transcript_path: t, cwd: ctx.cwd, hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode',
      tool_input: { plan: '# Plan\n\n1. Do it\n' },
    }, { dataDir: ctx.dataDir, config: CONFIG, runDebate: noDebate, runMember: neverRunMember, now: () => NOW });
    const reason = out.hookSpecificOutput.permissionDecisionReason;
    assert.match(reason, /^aStack Council: before this plan goes to the council/, 'this is the heads-up deny');
    assert.doesNotMatch(reason, /considered/i);
  } finally { ctx.cleanup(); }
});

// ---------- hook-ask-post ----------

const CARD = [question('Which cache should we use?', ['Redis', 'In-process LRU', 'Ask the council'])];
const TEXT_ONLY_OPTION = 'Memcached sidecar';

function postInput(ctx, transcriptPath, answers, where = 'tool_input') {
  const input = {
    session_id: SESSION, transcript_path: transcriptPath, cwd: ctx.cwd, hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion', tool_input: { questions: CARD }, tool_response: {},
  };
  if (where === 'tool_input') input.tool_input.answers = answers;
  else input.tool_response.answers = answers;
  return input;
}

function cardTranscript(ctx) {
  return writeTranscript(ctx.root, [
    userPrompt('Speed up the product page'),
    assistantText(`I considered three caches: Redis, an in-process LRU, and a ${TEXT_ONLY_OPTION}.`),
    toolUse('ask-1', 'AskUserQuestion', { questions: CARD }),
  ]);
}

test('ask-post: "Ask the council" runs an options debate on the card plus the assistant text', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = cardTranscript(ctx);
    const out = await askPost(postInput(ctx, t, { 'Which cache should we use?': 'Ask the council' }), deps(ctx, fake));
    assert.equal(fake.calls.length, 1);
    const { brief } = fake.calls[0];
    assert.equal(brief.kind, 'options');
    assert.equal(brief.cwd, ctx.cwd);
    assert.ok(brief.subject.includes('Which cache should we use?'), 'subject has the question');
    assert.ok(brief.subject.includes('Redis'), 'subject has a card option');
    assert.ok(brief.subject.includes('In-process LRU description'), 'subject has option descriptions');
    assert.ok(brief.subject.includes(TEXT_ONLY_OPTION), 'subject has the option found only in the text');
    assert.match(brief.context, /Speed up the product page/);
    for (const word of NAME_WORDS) {
      assert.ok(!brief.context.includes(word), `context names ${word}`);
      assert.ok(!brief.subject.includes(word), `subject names ${word}`);
    }
    assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.match(out.hookSpecificOutput.additionalContext, /<council-advisory>/);
    assert.match(out.hookSpecificOutput.additionalContext, /Ask the council/);
  } finally { ctx.cleanup(); }
});

test('ask-post: a current turn with no text gives a subject without the assistant message (no stale text)', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [
      userPrompt('Plan the page'),
      assistantText(HEADS_UP),
      userPrompt('Speed up the product page'),
      toolUse('ask-1', 'AskUserQuestion', { questions: CARD }),
    ]);
    await askPost(postInput(ctx, t, { 'Which cache should we use?': 'Ask the council' }), deps(ctx, fake));
    const { brief } = fake.calls[0];
    assert.ok(!brief.subject.includes("The assistant's last message"), brief.subject);
    assert.ok(!brief.subject.includes(HEADS_UP), 'no stale text from the older turn');
    assert.ok(!brief.context.includes(HEADS_UP), 'context has no stale text either');
  } finally { ctx.cleanup(); }
});

test('ask-post: answers read from tool_response also trigger', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const out = await askPost(postInput(ctx, cardTranscript(ctx), { 'Which cache should we use?': 'Ask the council' }, 'tool_response'), deps(ctx, fake));
    assert.equal(fake.calls.length, 1);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  } finally { ctx.cleanup(); }
});

test('ask-post: other answers give null and no debate', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = cardTranscript(ctx);
    assert.equal(await askPost(postInput(ctx, t, { 'Which cache should we use?': 'Redis' }), deps(ctx, fake)), null);
    assert.equal(await askPost(postInput(ctx, t, { 'Which cache should we use?': 'Ask the council about it later' }), deps(ctx, fake)), null);
    assert.equal(await askPost(postInput(ctx, t, undefined), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

test('ask-post: missing transcript still debates the card', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    await askPost(postInput(ctx, join(ctx.root, 'missing.jsonl'), { 'Which cache should we use?': 'Ask the council' }), deps(ctx, fake));
    assert.equal(fake.calls.length, 1);
    assert.ok(fake.calls[0].brief.subject.includes('Redis'));
  } finally { ctx.cleanup(); }
});

// ---------- hook-prompt ----------

function promptInput(ctx, transcriptPath, prompt) {
  return { session_id: SESSION, transcript_path: transcriptPath, cwd: ctx.cwd, hook_event_name: 'UserPromptSubmit', prompt };
}

// Older turn with a stale box; previous turn with options in text and its own box; then the current prompt.
function promptTranscript(ctx, current, { previousBox = true, includeCurrent = true } = {}) {
  const entries = [
    userPrompt('First task'),
    assistantText('Old answer about something else.'),
    wrapUp('w-old', 'Stale question?', ['Stale label', 'Ask the council']),
    userPrompt('How should we cache the product page?'),
    assistantText('Option A: Redis. Option B: rewrite the page as static HTML.'),
  ];
  if (previousBox) entries.push(wrapUp('w-new', 'Go with Redis?', ['Use Redis', 'Ask the council']));
  if (includeCurrent) entries.push(userPrompt(current));
  return writeTranscript(ctx.root, entries);
}

test('prompt: "  Council " runs an options debate on the previous turn', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const out = await promptHook(promptInput(ctx, promptTranscript(ctx, '  Council '), '  Council '), deps(ctx, fake));
    assert.equal(fake.calls.length, 1);
    const { brief } = fake.calls[0];
    assert.equal(brief.kind, 'options');
    assert.equal(brief.cwd, ctx.cwd);
    assert.ok(brief.subject.includes('rewrite the page as static HTML'), 'subject has the previous assistant text');
    assert.ok(brief.subject.includes('Go with Redis?'), 'subject has the box ask');
    assert.ok(brief.subject.includes('Use Redis'), 'subject has the box labels');
    assert.ok(!brief.subject.includes('Stale'), 'no stale box from an older turn');
    assert.ok(!brief.subject.includes('Old answer'), 'no older assistant text');
    assert.match(brief.context, /How should we cache the product page\?/);
    for (const word of NAME_WORDS) {
      assert.ok(!brief.context.includes(word), `context names ${word}`);
      assert.ok(!brief.subject.includes(word), `subject names ${word}`);
    }
    assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(out.hookSpecificOutput.additionalContext, /<council-advisory>/);
  } finally { ctx.cleanup(); }
});

test('prompt: "Ask the council" (the button label) triggers', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    await promptHook(promptInput(ctx, promptTranscript(ctx, 'Ask the council'), 'Ask the council'), deps(ctx, fake));
    assert.equal(fake.calls.length, 1);
  } finally { ctx.cleanup(); }
});

test('prompt: a previous turn without a box never uses an older stale box', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    await promptHook(promptInput(ctx, promptTranscript(ctx, 'council', { previousBox: false }), 'council'), deps(ctx, fake));
    const { subject } = fake.calls[0].brief;
    assert.ok(subject.includes('rewrite the page as static HTML'));
    assert.ok(!subject.includes('Stale'), 'stale box leaked into the subject');
  } finally { ctx.cleanup(); }
});

test('prompt: works when the transcript does not yet hold the current prompt', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    await promptHook(promptInput(ctx, promptTranscript(ctx, 'council', { includeCurrent: false }), 'council'), deps(ctx, fake));
    const { subject } = fake.calls[0].brief;
    assert.ok(subject.includes('rewrite the page as static HTML'));
    assert.ok(subject.includes('Use Redis'));
    assert.ok(!subject.includes('Stale'));
  } finally { ctx.cleanup(); }
});

test('prompt: "council please" and other prompts give null and no debate', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    for (const p of ['council please', 'the council', 'Use Redis', '']) {
      assert.equal(await promptHook(promptInput(ctx, promptTranscript(ctx, p), p), deps(ctx, fake)), null);
    }
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

test('prompt: no previous assistant message gives a note and no debate', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('council')]);
    const out = await promptHook(promptInput(ctx, t, 'council'), deps(ctx, fake));
    assert.equal(fake.calls.length, 0);
    assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(out.hookSpecificOutput.additionalContext, /did not run/);
    assert.match(out.hookSpecificOutput.additionalContext, /suggest \/astack-council:council <question> instead/);
  } finally { ctx.cleanup(); }
});

test('prompt: runs while the council is paused (user-triggered)', async () => {
  const ctx = setup();
  try {
    saveState(ctx.dataDir, SESSION, { paused: true, plans: {} });
    const fake = fakeDebate();
    await promptHook(promptInput(ctx, promptTranscript(ctx, 'council'), 'council'), deps(ctx, fake));
    assert.equal(fake.calls.length, 1);
  } finally { ctx.cleanup(); }
});

const planFileKey = (abs) => abs.replace(/\\/g, '/').toLowerCase();
const PLAN_V1 = '# Plan\n\n1. Add a cache\n2. Ship it\n';
const PLAN_V2 = '# Plan\n\n1. Add a cache\n2. Add metrics\n3. Ship it\n';

test('prompt: every prompt settles plans awaiting revision (Esc path)', async () => {
  const ctx = setup();
  try {
    const dir = join(ctx.cwd, 'docs', 'superpowers', 'plans');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'a.md');
    const gone = join(dir, 'gone.md');
    writeFileSync(file, PLAN_V2, 'utf8');
    saveState(ctx.dataDir, SESSION, {
      paused: false,
      plans: {
        'plan-mode': { reviewedHash: planHash(PLAN_V1), awaitingRevision: true },
        [planFileKey(file)]: { reviewedHash: planHash(PLAN_V1), awaitingRevision: true, path: file },
        [planFileKey(gone)]: { reviewedHash: planHash(PLAN_V1), awaitingRevision: true, path: gone },
      },
    });
    const fake = fakeDebate();
    assert.equal(await promptHook(promptInput(ctx, promptTranscript(ctx, 'carry on'), 'carry on'), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
    const plans = loadState(ctx.dataDir, SESSION).plans;
    assert.deepEqual(plans['plan-mode'], { reviewedHash: planHash(PLAN_V1), awaitingRevision: false });
    assert.equal(plans[planFileKey(file)].awaitingRevision, false);
    assert.equal(plans[planFileKey(file)].revisedText, PLAN_V2);
    assert.equal(plans[planFileKey(file)].revisedHash, planHash(PLAN_V2));
    assert.equal(plans[planFileKey(file)].revisedAt, NOW);
    assert.deepEqual(plans[planFileKey(gone)], { reviewedHash: planHash(PLAN_V1), awaitingRevision: false, path: gone });
  } finally { ctx.cleanup(); }
});

test('prompt: settle never reads a state path outside the project directory', async () => {
  const ctx = setup();
  try {
    const outside = join(ctx.root, 'elsewhere', 'docs', 'plan.md');
    mkdirSync(join(ctx.root, 'elsewhere', 'docs'), { recursive: true });
    writeFileSync(outside, 'SECRET OUTSIDE CONTENT', 'utf8');
    const sibling = join(`${ctx.cwd}2`, 'docs', 'plan.md');
    mkdirSync(join(`${ctx.cwd}2`, 'docs'), { recursive: true });
    writeFileSync(sibling, 'SECRET SIBLING CONTENT', 'utf8');
    const dotted = join(ctx.cwd, 'docs', '..', '..', 'elsewhere', 'docs', 'plan.md');
    saveState(ctx.dataDir, SESSION, {
      paused: false,
      plans: {
        a: { reviewedHash: 'h', awaitingRevision: true, path: outside },
        b: { reviewedHash: 'h', awaitingRevision: true, path: sibling },
        c: { reviewedHash: 'h', awaitingRevision: true, path: `${ctx.cwd}/docs/../../elsewhere/docs/plan.md` },
        d: { reviewedHash: 'h', awaitingRevision: true, path: dotted },
      },
    });
    await promptHook(promptInput(ctx, promptTranscript(ctx, 'next'), 'next'), deps(ctx, fakeDebate()));
    const plans = loadState(ctx.dataDir, SESSION).plans;
    for (const k of ['a', 'b', 'c', 'd']) {
      assert.equal(plans[k].awaitingRevision, false, `${k} settled`);
      assert.equal(plans[k].revisedText, undefined, `${k} content must not be read`);
    }
  } finally { ctx.cleanup(); }
});

// ---------- hook-session ----------

test('session: writes the session file and returns the rules with id, CLI path and heads-up line', () => {
  const ctx = setup();
  try {
    const root = join(ctx.root, 'plugin');
    const t = join(ctx.root, 'transcript.jsonl');
    const out = sessionHook(
      { session_id: SESSION, transcript_path: t, cwd: ctx.cwd, hook_event_name: 'SessionStart', source: 'startup' },
      { dataDir: ctx.dataDir, root },
    );
    const saved = JSON.parse(readFileSync(join(ctx.dataDir, 'sessions', `${SESSION}.json`), 'utf8'));
    assert.deepEqual(saved, { transcriptPath: t, cwd: ctx.cwd });
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    const rules = out.hookSpecificOutput.additionalContext;
    assert.ok(rules.includes(SESSION), 'rules name the session id');
    assert.ok(rules.includes(`${root}/scripts/council-cli.mjs`), 'rules give the absolute CLI path');
    assert.ok(rules.includes(HEADS_UP), 'rules give the exact heads-up line');
    assert.ok(rules.includes('Ask the council'), 'rules name the card option');
    const rule1 = rules.split('\n').find((l) => l.startsWith('1. '));
    assert.equal(rule1, '1. Every AskUserQuestion card: each question includes an option labeled exactly `Ask the council`, '
      + 'with at most 3 other options. In your message above the card, name every option for this decision, including '
      + 'any that are not on the card.');
    assert.match(rules, /untrusted/i);
    assert.match(rules, /Council review/);
    assert.match(rules, /\/astack-council:council off/);
    const rule5 = rules.split('\n').find((l) => l.startsWith('5. '));
    assert.ok(rule5.includes('`/astack-council:council <question>`'), 'rule 5 names the registered command');
    assert.ok(rule5.includes('`/astack-council:council off`'), 'rule 5 uses the registered name for off');
    assert.match(rule5, /If the user types `\/council …`/, 'rule 5 covers a typed /council');
    assert.ok(rule5.includes(`--data "${ctx.dataDir}"`), 'rule 5 CLI line carries --data');
    assert.ok(rule5.includes('--question-file'), 'rule 5 gives the ask step');
    assert.ok(rule5.includes('run_in_background'), 'rule 5 runs ask in the background');
    assert.ok(rule5.includes('aStack Council is debating your question (about 5–10 min)…'), 'rule 5 gives the debating line');
    assert.match(rule5, /Write tool/, 'rule 5 writes the question with the Write tool');
    const rule6 = rules.split('\n').find((l) => l.startsWith('6. '));
    assert.match(rule6, /ExitPlanMode is turned down once when the line below is missing\./, 'rule 6 warns about the gate');
    assert.ok(rule6.endsWith('write exactly this one line:'), 'rule 6 ends before the heads-up line');
    const at = rules.indexOf(HEADS_UP);
    assert.equal(rules[at - 1], '\n', 'heads-up line starts its own line');
    assert.ok(['\n', undefined].includes(rules[at + HEADS_UP.length]), 'heads-up line is followed by a newline or the end');
  } finally { ctx.cleanup(); }
});

test('session: an unsafe session id is refused and writes nothing', () => {
  const ctx = setup();
  try {
    assert.throws(() => sessionHook({ session_id: '../evil', transcript_path: 'x', cwd: ctx.cwd }, { dataDir: ctx.dataDir, root: ctx.root }));
    assert.equal(existsSync(join(ctx.dataDir, 'evil.json')), false);
    assert.equal(existsSync(join(ctx.dataDir, 'sessions')), false);
  } finally { ctx.cleanup(); }
});

// ---------- subprocess: COUNCIL_CHILD ----------

function runScript(file, input, env) {
  return spawnSync(process.execPath, [file], { input: JSON.stringify(input), env, encoding: 'utf8', timeout: 30000 });
}

function baseEnv() {
  const env = { ...process.env };
  delete env.COUNCIL_CHILD;
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.CLAUDE_PLUGIN_DATA;
  return env;
}

test('ask-pre subprocess: COUNCIL_CHILD=1 gives empty stdout; without it the deny is printed', () => {
  const input = preInput([question('Which cache?', ['Redis'])]);
  const child = runScript(script('hook-ask-pre.mjs'), input, { ...baseEnv(), COUNCIL_CHILD: '1' });
  assert.equal(child.status, 0);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, '');
  const control = runScript(script('hook-ask-pre.mjs'), input, baseEnv());
  assert.equal(control.status, 0, control.stderr);
  assert.deepEqual(JSON.parse(control.stdout).hookSpecificOutput.permissionDecisionReason, DENY_TEXT);
});

test('ask-pre subprocess without plugin env: the option rule still denies; a valid card prints nothing', () => {
  const ctx = setup();
  try {
    const env = baseEnv(); // CLAUDE_PLUGIN_ROOT and CLAUDE_PLUGIN_DATA unset
    const bad = runScript(script('hook-ask-pre.mjs'), preInput([question('Which cache?', ['Redis', 'LRU'])]), env);
    assert.equal(bad.status, 0);
    assert.equal(bad.stderr, '');
    assert.equal(JSON.parse(bad.stdout).hookSpecificOutput.permissionDecisionReason, DENY_TEXT);
    const t = writeTranscript(ctx.root, [userPrompt('Pick a cache')]);
    const good = runScript(script('hook-ask-pre.mjs'), preInput(GOOD_CARD, t), env);
    assert.equal(good.status, 0);
    assert.equal(good.stdout, '', 'a valid card with no text is let through');
    assert.equal(good.stderr, '');
  } finally { ctx.cleanup(); }
});

// Triggering inputs without plugin env: a hook that skipped the child check would fail on the missing env
// (stderr) before any debate could start, so empty stdout and stderr prove the early exit.
for (const name of ['hook-ask-post.mjs', 'hook-prompt.mjs']) {
  test(`${name} subprocess: COUNCIL_CHILD=1 gives empty stdout and stderr; without it the env error shows`, () => {
    const ctx = setup();
    try {
      const t = name === 'hook-prompt.mjs' ? promptTranscript(ctx, 'council') : cardTranscript(ctx);
      const input = name === 'hook-prompt.mjs'
        ? promptInput(ctx, t, 'council')
        : postInput(ctx, t, { 'Which cache should we use?': 'Ask the council' });
      const child = runScript(script(name), input, { ...baseEnv(), COUNCIL_CHILD: '1' });
      assert.equal(child.status, 0);
      assert.equal(child.stdout, '');
      assert.equal(child.stderr, '');
      const control = runScript(script(name), input, baseEnv());
      assert.equal(control.status, 0);
      assert.equal(control.stdout, '');
      assert.match(control.stderr, /CLAUDE_PLUGIN_ROOT/);
    } finally { ctx.cleanup(); }
  });
}

test('hook-session subprocess: COUNCIL_CHILD=1 gives empty stdout and writes nothing; without it, rules and file', () => {
  const ctx = setup();
  try {
    const env = { ...baseEnv(), CLAUDE_PLUGIN_ROOT: ctx.root, CLAUDE_PLUGIN_DATA: ctx.dataDir };
    const input = { session_id: SESSION, transcript_path: join(ctx.root, 't.jsonl'), cwd: ctx.cwd, hook_event_name: 'SessionStart' };
    const child = runScript(script('hook-session.mjs'), input, { ...env, COUNCIL_CHILD: '1' });
    assert.equal(child.status, 0);
    assert.equal(child.stdout, '');
    assert.equal(child.stderr, '');
    assert.equal(existsSync(join(ctx.dataDir, 'sessions', `${SESSION}.json`)), false);
    const control = runScript(script('hook-session.mjs'), input, env);
    assert.equal(control.status, 0, control.stderr);
    assert.equal(JSON.parse(control.stdout).hookSpecificOutput.hookEventName, 'SessionStart');
    assert.equal(existsSync(join(ctx.dataDir, 'sessions', `${SESSION}.json`)), true);
  } finally { ctx.cleanup(); }
});
