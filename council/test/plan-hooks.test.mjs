import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, copyFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadState, saveState, planHash } from '../lib/state.mjs';
import { runBrief } from '../lib/run-brief.mjs';
import { handle as exitPlan } from '../scripts/hook-exitplan.mjs';
import { handle as stopHook } from '../scripts/hook-stop.mjs';
import { handle as exitPlanPost } from '../scripts/hook-exitplan-post.mjs';
import { HEADS_UP } from '../scripts/hook-session.mjs';

const EXITPLAN_SCRIPT = fileURLToPath(new URL('../scripts/hook-exitplan.mjs', import.meta.url));
const STOP_SCRIPT = fileURLToPath(new URL('../scripts/hook-stop.mjs', import.meta.url));
const EXITPLAN_POST_SCRIPT = fileURLToPath(new URL('../scripts/hook-exitplan-post.mjs', import.meta.url));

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

function okResult(kind) {
  return {
    kind,
    stage1: MEMBERS.map((m) => ({
      id: m.id, displayName: m.displayName, ok: true, ms: 1,
      text: `Looks fine.\nKEY POINTS:\n- point from ${m.id}\nVERDICT: sound with changes`,
    })),
    stage2: [],
    labelToMember: {},
    aggregate: [],
    missing: [],
    allFailed: false,
    stage2Skipped: 'Stage 2 (cross-review) skipped in this fake.',
  };
}

function failedResult(kind) {
  return {
    kind,
    stage1: MEMBERS.map((m) => ({ id: m.id, displayName: m.displayName, ok: false, ms: 1, text: '', error: `${m.id} offline` })),
    stage2: [],
    labelToMember: {},
    aggregate: [],
    missing: MEMBERS.map((m) => m.displayName),
    allFailed: true,
    stage2Skipped: 'Stage 2 (cross-review) skipped: only 0 of 3 members succeeded in stage 1; it needs at least 2.',
  };
}

function fakeDebate({ fail = false, delayMs = 0 } = {}) {
  const calls = [];
  const fake = { calls, maxInFlight: 0 };
  let inFlight = 0;
  fake.runDebate = async (brief, opts) => {
    calls.push({ brief, opts });
    inFlight += 1;
    fake.maxInFlight = Math.max(fake.maxInFlight, inFlight);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    inFlight -= 1;
    return fail ? failedResult(brief.kind) : okResult(brief.kind);
  };
  return fake;
}

const EXIT_FAILED_NEXT = 'Tell the user the council could not run, then call ExitPlanMode again with the same plan; '
  + 'it will not be blocked.';
const HEADS_UP_REASON = 'aStack Council: before this plan goes to the council, write exactly this one line to the user:\n'
  + `${HEADS_UP}\nThen call ExitPlanMode again with the same plan.`;
const STOP_FAILED_NEXT ='Tell the user the council could not run, then present the plan for approval as usual.';

const neverRunMember = async () => {
  throw new Error('runMember must not be called in these tests');
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'council-plan-hooks-'));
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
const rejection = (toolUseId, feedback, timestamp) => ({
  type: 'user',
  timestamp,
  message: {
    content: [{
      type: 'tool_result',
      tool_use_id: toolUseId,
      is_error: true,
      content: 'The user doesn\'t want to proceed with this tool use. The tool use was rejected (eg. if it was a file '
        + 'edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n' + feedback,
    }],
  },
});

const PLAN_V1 = '# Plan\n\n1. Add a cache\n2. Ship it\n';
const PLAN_V2 = '# Plan\n\n1. Add a cache\n2. Add metrics\n3. Ship it\n';
const PLAN_V3 = '# Plan\n\n1. Add a cache\n2. Add metrics\n3. Add a rollback step\n4. Ship it\n';

function exitInput(ctx, plan, transcriptPath) {
  return {
    session_id: SESSION,
    transcript_path: transcriptPath,
    cwd: ctx.cwd,
    hook_event_name: 'PreToolUse',
    permission_mode: 'plan',
    tool_name: 'ExitPlanMode',
    tool_input: { plan, planFilePath: join(ctx.cwd, 'plan.md') },
  };
}

function deps(ctx, fake, extra = {}) {
  return { dataDir: ctx.dataDir, config: CONFIG, runDebate: fake.runDebate, runMember: neverRunMember, now: () => NOW, ...extra };
}

function assertDeny(out) {
  assert.ok(out, 'expected a deny, got null');
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(typeof out.hookSpecificOutput.permissionDecisionReason, 'string');
  return out.hookSpecificOutput.permissionDecisionReason;
}

// ---------- runBrief ----------

test('runBrief saves the report and returns digest plus stage-3 instructions', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const brief = { kind: 'plan', subject: PLAN_V1, context: 'ctx', cwd: ctx.cwd };
    const out = await runBrief(brief, { sessionId: SESSION, dataDir: ctx.dataDir, config: CONFIG, runDebate: fake.runDebate, runMember: neverRunMember });
    assert.equal(out.allFailed, false);
    assert.match(out.text, /<council-advisory>/);
    assert.match(out.text, /Council review/);
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(fake.calls[0].opts.members, MEMBERS);
    assert.equal(fake.calls[0].opts.timeoutMs, 240000);
    assert.equal(fake.calls[0].opts.runMember, neverRunMember);
    const runs = readdirSync(join(ctx.dataDir, 'runs', SESSION));
    assert.equal(runs.length, 1);
    assert.match(runs[0], /-plan\.md$/);
    assert.ok(out.text.includes(join(ctx.dataDir, 'runs', SESSION, runs[0])));
  } finally { ctx.cleanup(); }
});

test('runBrief returns the failure notice when all members fail', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate({ fail: true });
    const brief = { kind: 'plan', subject: PLAN_V1, context: '', cwd: ctx.cwd };
    const out = await runBrief(brief, { sessionId: SESSION, dataDir: ctx.dataDir, config: CONFIG, runDebate: fake.runDebate, runMember: neverRunMember });
    assert.equal(out.allFailed, true);
    assert.match(out.text, /aStack Council could not run/);
    assert.ok(!out.text.includes('<council-advisory>'));
  } finally { ctx.cleanup(); }
});

// ---------- ExitPlanMode ----------

test('ExitPlanMode: debate, then record revised, then allow; plan-change after feedback', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t1 = writeTranscript(ctx.root, [userPrompt('Plan a faster page, Claude'), assistantText('Here is my plan.'), assistantText(HEADS_UP)], 't1.jsonl');

    // 1. first presentation: debated, denied, reviewedHash saved
    const reason1 = assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t1), deps(ctx, fake)));
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].brief.kind, 'plan');
    assert.equal(fake.calls[0].brief.subject, PLAN_V1);
    assert.equal(fake.calls[0].brief.cwd, ctx.cwd);
    assert.match(reason1, /<council-advisory>/);
    let entry = loadState(ctx.dataDir, SESSION).plans['plan-mode'];
    assert.equal(entry.reviewedHash, planHash(PLAN_V1));
    assert.equal(entry.awaitingRevision, true);

    // 2. revised plan: null, recorded as revised
    assert.equal(await exitPlan(exitInput(ctx, PLAN_V2, t1), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 1);
    entry = loadState(ctx.dataDir, SESSION).plans['plan-mode'];
    assert.equal(entry.revisedHash, planHash(PLAN_V2));
    assert.equal(entry.revisedText, PLAN_V2);
    assert.equal(entry.revisedAt, NOW);
    assert.equal(entry.awaitingRevision, false);

    // 3. same text again: null, no debate
    assert.equal(await exitPlan(exitInput(ctx, PLAN_V2, t1), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 1);

    // 4. user rejected with feedback, new plan: plan-change debate
    const t2 = writeTranscript(ctx.root, [
      userPrompt('Plan a faster page'),
      assistantText('Here is my plan.'),
      toolUse('exit-1', 'ExitPlanMode', { plan: PLAN_V2 }, '2026-12-11T10:01:00.000Z'),
      rejection('exit-1', 'Please add a rollback step', '2026-12-11T10:02:00.000Z'),
      assistantText('I will add a rollback step.', '2026-12-11T10:03:00.000Z'),
      assistantText(HEADS_UP, '2026-12-11T10:03:01.000Z'),
    ], 't2.jsonl');
    const reason4 = assertDeny(await exitPlan(exitInput(ctx, PLAN_V3, t2), deps(ctx, fake)));
    assert.equal(fake.calls.length, 2);
    const brief = fake.calls[1].brief;
    assert.equal(brief.kind, 'plan-change');
    assert.equal(brief.subject, PLAN_V3);
    assert.match(brief.diff, /^\+3\. Add a rollback step$/m);
    assert.match(brief.changeRequest, /Please add a rollback step/);
    assert.match(reason4, /<council-advisory>/);
    entry = loadState(ctx.dataDir, SESSION).plans['plan-mode'];
    assert.equal(entry.reviewedHash, planHash(PLAN_V3));
    assert.equal(entry.awaitingRevision, true);
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode: brief context and subject framing never name members or Claude', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('Make it faster'), assistantText('Plan follows.'), assistantText(HEADS_UP)]);
    await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake));
    const { context } = fake.calls[0].brief;
    assert.match(context, /Make it faster/);
    assert.match(context, /Plan follows\./);
    for (const word of NAME_WORDS) assert.ok(!context.includes(word), `context names ${word}`);
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode: paused gives null and no debate', async () => {
  const ctx = setup();
  try {
    saveState(ctx.dataDir, SESSION, { paused: true, plans: {} });
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('x')]);
    assert.equal(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode: missing transcript is treated as empty', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const missing = join(ctx.root, 'missing.jsonl');
    assert.equal(assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, missing), deps(ctx, fake))), HEADS_UP_REASON);
    assert.equal(fake.calls.length, 0);
    const reason = assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, missing), deps(ctx, fake)));
    assert.match(reason, /<council-advisory>/);
    assert.equal(fake.calls[0].brief.context, '');
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode: all members failed gives a deny with the failure notice, then null on retry', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate({ fail: true });
    const t = writeTranscript(ctx.root, [userPrompt('x'), assistantText(HEADS_UP)]);
    const reason = assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake)));
    assert.match(reason, /aStack Council could not run/);
    assert.ok(reason.endsWith(`\n${EXIT_FAILED_NEXT}`), 'reason ends with the re-call sentence');
    let entry = loadState(ctx.dataDir, SESSION).plans['plan-mode'];
    assert.equal(entry.failedHash, planHash(PLAN_V1));
    assert.equal(entry.reviewedHash, undefined);
    assert.equal(entry.awaitingRevision, undefined);

    assert.equal(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 1);
    entry = loadState(ctx.dataDir, SESSION).plans['plan-mode'];
    assert.equal(entry.failedHash, planHash(PLAN_V1));
  } finally { ctx.cleanup(); }
});

// ---------- heads-up gate ----------

test('ExitPlanMode gate: no heads-up line gives an immediate deny, no debate, and saves headsUpHash', async () => {
  const ctx = setup();
  try {
    saveState(ctx.dataDir, SESSION, { paused: false, plans: { 'plan-mode': { revisedText: PLAN_V1, revisedHash: planHash(PLAN_V1), awaitingRevision: false } } });
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('Plan it'), assistantText('Plan follows.'), toolUse('exit-1', 'ExitPlanMode', { plan: PLAN_V2 })]);
    assert.equal(assertDeny(await exitPlan(exitInput(ctx, PLAN_V2, t), deps(ctx, fake))), HEADS_UP_REASON);
    assert.equal(fake.calls.length, 0);
    assert.equal(readdirSafe(join(ctx.dataDir, 'runs')).length, 0, 'no report written');
    const entry = loadState(ctx.dataDir, SESSION).plans['plan-mode'];
    assert.deepEqual(entry, { revisedText: PLAN_V1, revisedHash: planHash(PLAN_V1), awaitingRevision: false, headsUpHash: planHash(PLAN_V2) });
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode gate: the line after the last user prompt lets the debate run', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [
      assistantText('Earlier turn.'), userPrompt('Plan it'), assistantText(HEADS_UP), toolUse('exit-1', 'ExitPlanMode', { plan: PLAN_V1 }),
    ]);
    assert.match(assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake))), /<council-advisory>/);
    assert.equal(fake.calls.length, 1);
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode gate: the line only before the previous ExitPlanMode call gives the heads-up deny', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [
      userPrompt('Plan it'),
      assistantText(HEADS_UP),
      toolUse('exit-1', 'ExitPlanMode', { plan: PLAN_V1 }),
      { type: 'user', timestamp: '2026-12-11T09:00:03.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'exit-1', is_error: true, content: 'council said' }] } },
      assistantText('Revised plan.'),
      toolUse('exit-2', 'ExitPlanMode', { plan: PLAN_V1 }),
    ]);
    assert.equal(assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake))), HEADS_UP_REASON);
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode gate: headsUpHash equal to the hash and the line absent lets the debate run (loop guard)', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('Plan it'), assistantText('Plan follows.')]);
    assert.equal(assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake))), HEADS_UP_REASON);
    assert.equal(fake.calls.length, 0);
    assert.match(assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake))), /<council-advisory>/);
    assert.equal(fake.calls.length, 1);
    // A different plan without the line is turned down once again.
    const s = loadState(ctx.dataDir, SESSION);
    s.plans['plan-mode'].awaitingRevision = false;
    saveState(ctx.dataDir, SESSION, s);
    assert.equal(assertDeny(await exitPlan(exitInput(ctx, PLAN_V3, t), deps(ctx, fake))), HEADS_UP_REASON);
    assert.equal(fake.calls.length, 1);
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode gate: paused, record-revised, allow and failedHash paths never consult it', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('Plan it'), assistantText('Plan follows.')]);
    const cases = [
      { paused: true, plans: {} },
      { paused: false, plans: { 'plan-mode': { reviewedHash: planHash(PLAN_V1), awaitingRevision: true } } },
      { paused: false, plans: { 'plan-mode': { reviewedHash: planHash(PLAN_V2), awaitingRevision: false } } },
      { paused: false, plans: { 'plan-mode': { failedHash: planHash(PLAN_V2) } } },
    ];
    for (const state of cases) {
      saveState(ctx.dataDir, SESSION, state);
      assert.equal(await exitPlan(exitInput(ctx, PLAN_V2, t), deps(ctx, fake)), null, JSON.stringify(state));
      assert.equal(loadState(ctx.dataDir, SESSION).plans['plan-mode']?.headsUpHash, undefined, JSON.stringify(state));
    }
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

function readdirSafe(dir) {
  try { return readdirSync(dir); } catch { return []; }
}

// ---------- subprocess behavior ----------

function runScript(script, input, env) {
  return spawnSync(process.execPath, [script], { input: JSON.stringify(input), env, encoding: 'utf8', timeout: 30000 });
}

// A state that a real run would change without any debate (awaiting revision -> record revised):
// COUNCIL_CHILD=1 must leave it untouched, which the control run without it proves is discriminating.
function childFixture(ctx, kind) {
  copyFileSync(fileURLToPath(new URL('../config.json', import.meta.url)), join(ctx.root, 'config.json'));
  if (kind === 'exitplan') {
    saveState(ctx.dataDir, SESSION, { paused: false, plans: { 'plan-mode': { reviewedHash: planHash(PLAN_V1), awaitingRevision: true } } });
    return { input: exitInput(ctx, PLAN_V2, join(ctx.root, 'none.jsonl')), key: 'plan-mode' };
  }
  const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'a.md');
  mkdirSync(join(ctx.cwd, 'docs', 'superpowers', 'plans'), { recursive: true });
  writeFileSync(file, PLAN_V2, 'utf8');
  const key = planFileKey(file);
  saveState(ctx.dataDir, SESSION, { paused: false, plans: { [key]: { reviewedHash: planHash(PLAN_V1), awaitingRevision: true } } });
  const t = writeTranscript(ctx.root, [userPrompt('Write the plan'), toolUse('w1', 'Write', { file_path: file, content: PLAN_V2 })]);
  return { input: stopInput(ctx, t), key };
}

for (const [name, script, kind] of [['hook-exitplan', EXITPLAN_SCRIPT, 'exitplan'], ['hook-stop', STOP_SCRIPT, 'stop']]) {
  test(`${name}: COUNCIL_CHILD=1 subprocess gives empty stdout and changes nothing`, () => {
    const ctx = setup();
    try {
      const { input, key } = childFixture(ctx, kind);
      const env = { ...process.env, CLAUDE_PLUGIN_ROOT: ctx.root, CLAUDE_PLUGIN_DATA: ctx.dataDir };
      const child = runScript(script, input, { ...env, COUNCIL_CHILD: '1' });
      assert.equal(child.status, 0);
      assert.equal(child.stdout, '');
      assert.equal(child.stderr, '');
      assert.equal(loadState(ctx.dataDir, SESSION).plans[key].awaitingRevision, true);

      delete env.COUNCIL_CHILD;
      const control = runScript(script, input, env);
      assert.equal(control.status, 0, control.stderr);
      assert.equal(control.stdout, '');
      assert.equal(loadState(ctx.dataDir, SESSION).plans[key].awaitingRevision, false, 'control run records the revision');
    } finally { ctx.cleanup(); }
  });

  test(`${name}: unexpected error writes nothing to stdout, one line to stderr, exits 0`, () => {
    const ctx = setup();
    try {
      const env = { ...process.env };
      delete env.COUNCIL_CHILD;
      delete env.CLAUDE_PLUGIN_ROOT;
      delete env.CLAUDE_PLUGIN_DATA;
      const r = runScript(script, exitInput(ctx, PLAN_V1, join(ctx.root, 'none.jsonl')), env);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr.trim().split('\n').length, 1);
      assert.match(r.stderr, /CLAUDE_PLUGIN_ROOT/);
    } finally { ctx.cleanup(); }
  });
}

// ---------- Stop ----------

function stopInput(ctx, transcriptPath) {
  return { session_id: SESSION, transcript_path: transcriptPath, cwd: ctx.cwd, hook_event_name: 'Stop', stop_hook_active: false };
}

function planFileKey(abs) {
  return abs.replace(/\\/g, '/').toLowerCase();
}

test('Stop: a written plan file is debated and blocks with the path in the reason; next stop records revised', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'a.md');
    mkdirSync(join(ctx.cwd, 'docs', 'superpowers', 'plans'), { recursive: true });
    writeFileSync(file, PLAN_V1, 'utf8');
    const t = writeTranscript(ctx.root, [
      userPrompt('Write the plan'),
      toolUse('w1', 'Write', { file_path: file, content: PLAN_V1 }),
      assistantText('Plan written.'),
    ]);
    const fake = fakeDebate();
    const out = await stopHook(stopInput(ctx, t), deps(ctx, fake));
    assert.ok(out, 'expected a block');
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.includes(file), 'reason names the file path');
    assert.match(out.reason, /<council-advisory>/);
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].brief.kind, 'plan');
    assert.equal(fake.calls[0].brief.subject, PLAN_V1);
    assert.equal(fake.calls[0].brief.cwd, ctx.cwd);
    let entry = loadState(ctx.dataDir, SESSION).plans[planFileKey(file)];
    assert.equal(entry.reviewedHash, planHash(PLAN_V1));
    assert.equal(entry.awaitingRevision, true);

    // Claude revises the file and stops again: recorded as revised, no new debate
    writeFileSync(file, PLAN_V2, 'utf8');
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 1);
    entry = loadState(ctx.dataDir, SESSION).plans[planFileKey(file)];
    assert.equal(entry.revisedHash, planHash(PLAN_V2));
    assert.equal(entry.revisedText, PLAN_V2);
    assert.equal(entry.awaitingRevision, false);
  } finally { ctx.cleanup(); }
});

test('Stop: only a checkbox tick on a reviewed file gives null', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'a.md');
    mkdirSync(join(ctx.cwd, 'docs', 'superpowers', 'plans'), { recursive: true });
    const original = '# Plan\n\n- [ ] Task one\n- [ ] Task two\n';
    const ticked = '# Plan\n\n- [x] Task one\n- [ ] Task two\n';
    writeFileSync(file, ticked, 'utf8');
    saveState(ctx.dataDir, SESSION, {
      paused: false,
      plans: {
        [planFileKey(file)]: {
          reviewedHash: planHash('# Plan\n\n- [ ] Task one\n'),
          revisedHash: planHash(original),
          revisedText: original,
          revisedAt: NOW,
          awaitingRevision: false,
        },
      },
    });
    const t = writeTranscript(ctx.root, [
      userPrompt('Do task one'),
      toolUse('e1', 'Edit', { file_path: file, old_string: '- [ ] Task one', new_string: '- [x] Task one' }),
    ]);
    const fake = fakeDebate();
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

test('Stop: a non-plan file gives null', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'src', 'index.js');
    mkdirSync(join(ctx.cwd, 'src'), { recursive: true });
    writeFileSync(file, 'console.log(1);\n', 'utf8');
    const t = writeTranscript(ctx.root, [userPrompt('Fix it'), toolUse('w1', 'Write', { file_path: file, content: 'x' })]);
    const fake = fakeDebate();
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

test('Stop: paused gives null and no debate', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'a.md');
    mkdirSync(join(ctx.cwd, 'docs', 'superpowers', 'plans'), { recursive: true });
    writeFileSync(file, PLAN_V1, 'utf8');
    saveState(ctx.dataDir, SESSION, { paused: true, plans: {} });
    const t = writeTranscript(ctx.root, [userPrompt('Write the plan'), toolUse('w1', 'Write', { file_path: file, content: PLAN_V1 })]);
    const fake = fakeDebate();
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
  } finally { ctx.cleanup(); }
});

test('Stop: plan-change after user feedback debates only the requested change', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'a.md');
    mkdirSync(join(ctx.cwd, 'docs', 'superpowers', 'plans'), { recursive: true });
    writeFileSync(file, PLAN_V3, 'utf8');
    saveState(ctx.dataDir, SESSION, {
      paused: false,
      plans: {
        [planFileKey(file)]: {
          reviewedHash: planHash(PLAN_V1), revisedHash: planHash(PLAN_V2), revisedText: PLAN_V2, revisedAt: NOW, awaitingRevision: false,
        },
      },
    });
    const t = writeTranscript(ctx.root, [
      userPrompt('Please add a rollback step', '2026-12-11T10:05:00.000Z'),
      toolUse('e1', 'Edit', { file_path: file, old_string: 'x', new_string: 'y' }, '2026-12-11T10:06:00.000Z'),
    ]);
    const fake = fakeDebate();
    const out = await stopHook(stopInput(ctx, t), deps(ctx, fake));
    assert.equal(out.decision, 'block');
    const brief = fake.calls[0].brief;
    assert.equal(brief.kind, 'plan-change');
    assert.match(brief.diff, /^\+3\. Add a rollback step$/m);
    assert.match(brief.changeRequest, /Please add a rollback step/);
  } finally { ctx.cleanup(); }
});

test('Stop: all members failed blocks with the failure notice, then null on the next stop', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'a.md');
    mkdirSync(join(ctx.cwd, 'docs', 'superpowers', 'plans'), { recursive: true });
    writeFileSync(file, PLAN_V1, 'utf8');
    const t = writeTranscript(ctx.root, [userPrompt('Write the plan'), toolUse('w1', 'Write', { file_path: file, content: PLAN_V1 })]);
    const fake = fakeDebate({ fail: true });
    const out = await stopHook(stopInput(ctx, t), deps(ctx, fake));
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.includes(file));
    assert.match(out.reason, /aStack Council could not run/);
    assert.ok(out.reason.endsWith(`\n${STOP_FAILED_NEXT}`), 'reason ends with the present-as-usual sentence');
    const entry = loadState(ctx.dataDir, SESSION).plans[planFileKey(file)];
    assert.equal(entry.failedHash, planHash(PLAN_V1));
    assert.equal(entry.reviewedHash, undefined);

    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 1);
  } finally { ctx.cleanup(); }
});

test('Stop: several unreviewed plan files are debated in parallel, each with its own section', async () => {
  const ctx = setup();
  try {
    const dir = join(ctx.cwd, 'docs', 'superpowers', 'plans');
    mkdirSync(dir, { recursive: true });
    const a = join(dir, 'a.md');
    const b = join(dir, 'b.md');
    writeFileSync(a, PLAN_V1, 'utf8');
    writeFileSync(b, PLAN_V2, 'utf8');
    const t = writeTranscript(ctx.root, [
      userPrompt('Write both plans'),
      toolUse('w1', 'Write', { file_path: a, content: PLAN_V1 }),
      toolUse('w2', 'Write', { file_path: b, content: PLAN_V2 }),
    ]);
    const fake = fakeDebate({ delayMs: 30 });
    const out = await stopHook(stopInput(ctx, t), deps(ctx, fake));
    assert.equal(out.decision, 'block');
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.maxInFlight, 2, 'both debates ran at the same time');
    const ia = out.reason.indexOf(`Plan file: ${a}`);
    const ib = out.reason.indexOf(`Plan file: ${b}`);
    assert.ok(ia >= 0 && ib > ia, 'one section per file, in write order');
    assert.equal(out.reason.match(/<council-advisory>/g).length, 2);
    const plans = loadState(ctx.dataDir, SESSION).plans;
    assert.equal(plans[planFileKey(a)].reviewedHash, planHash(PLAN_V1));
    assert.equal(plans[planFileKey(b)].reviewedHash, planHash(PLAN_V2));
  } finally { ctx.cleanup(); }
});

test('Stop: a file presented without rewrite is settled, so a later requested change gets a plan-change debate', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'a.md');
    mkdirSync(join(ctx.cwd, 'docs', 'superpowers', 'plans'), { recursive: true });
    writeFileSync(file, PLAN_V2, 'utf8');
    const fake = fakeDebate();
    const key = planFileKey(file);

    // 1. block on F
    const t1 = writeTranscript(ctx.root, [userPrompt('Write the plan'), toolUse('w1', 'Write', { file_path: file, content: PLAN_V2 })], 't1.jsonl');
    assert.equal((await stopHook(stopInput(ctx, t1), deps(ctx, fake))).decision, 'block');
    assert.equal(loadState(ctx.dataDir, SESSION).plans[key].awaitingRevision, true);

    // 2. Claude presents F without rewriting it; the next Stop has no writes in its turn and settles F
    const t2 = writeTranscript(ctx.root, [userPrompt('[council block reason]'), assistantText('Here is the plan for approval.')], 't2.jsonl');
    assert.equal(await stopHook(stopInput(ctx, t2), deps(ctx, fake)), null);
    let entry = loadState(ctx.dataDir, SESSION).plans[key];
    assert.equal(entry.awaitingRevision, false);
    assert.equal(entry.revisedHash, planHash(PLAN_V2));
    assert.equal(entry.revisedText, PLAN_V2);
    assert.equal(entry.revisedAt, NOW);
    assert.equal(fake.calls.length, 1);

    // 3. user asks for a change, Claude edits F: plan-change debate, not a silent "revised"
    writeFileSync(file, PLAN_V3, 'utf8');
    const t3 = writeTranscript(ctx.root, [
      userPrompt('Please add a rollback step', '2026-12-11T10:05:00.000Z'),
      toolUse('e1', 'Edit', { file_path: file, old_string: 'x', new_string: 'y' }, '2026-12-11T10:06:00.000Z'),
    ], 't3.jsonl');
    const out = await stopHook(stopInput(ctx, t3), deps(ctx, fake));
    assert.ok(out, 'expected a block');
    assert.equal(out.decision, 'block');
    assert.equal(fake.calls.length, 2);
    const brief = fake.calls[1].brief;
    assert.equal(brief.kind, 'plan-change');
    assert.match(brief.diff, /^\+3\. Add a rollback step$/m);
    assert.match(brief.changeRequest, /Please add a rollback step/);
    entry = loadState(ctx.dataDir, SESSION).plans[key];
    assert.equal(entry.reviewedHash, planHash(PLAN_V3));
    assert.equal(entry.awaitingRevision, true);
  } finally { ctx.cleanup(); }
});

test('Stop: a settled plan file that is gone only loses awaitingRevision', async () => {
  const ctx = setup();
  try {
    const file = join(ctx.cwd, 'docs', 'superpowers', 'plans', 'gone.md');
    const key = planFileKey(file);
    saveState(ctx.dataDir, SESSION, { paused: false, plans: { [key]: { reviewedHash: planHash(PLAN_V1), awaitingRevision: true, path: file } } });
    const t = writeTranscript(ctx.root, [userPrompt('next')]);
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fakeDebate())), null);
    assert.deepEqual(loadState(ctx.dataDir, SESSION).plans[key], { reviewedHash: planHash(PLAN_V1), awaitingRevision: false, path: file });
  } finally { ctx.cleanup(); }
});

test('Plan mode: a turn that ends after the deny without re-presenting settles; the next changed plan is debated', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('Plan it'), assistantText('Plan follows.'), assistantText(HEADS_UP)]);
    assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake)));
    assert.equal(loadState(ctx.dataDir, SESSION).plans['plan-mode'].awaitingRevision, true);

    // Claude ends its turn (e.g. asks the user about a council disagreement) instead of calling ExitPlanMode again.
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    const entry = loadState(ctx.dataDir, SESSION).plans['plan-mode'];
    assert.equal(entry.awaitingRevision, false);
    assert.equal(entry.reviewedHash, planHash(PLAN_V1));

    // The user asks for changes; the changed plan is debated instead of being recorded as the revision.
    assertDeny(await exitPlan(exitInput(ctx, PLAN_V3, t), deps(ctx, fake)));
    assert.equal(fake.calls.length, 2);
    // The debated plan itself, re-presented unchanged, is still cleared.
    const fake2 = fakeDebate();
    await stopHook(stopInput(ctx, t), deps(ctx, fake2));
    assert.equal(await exitPlan(exitInput(ctx, PLAN_V3, t), deps(ctx, fake2)), null);
    assert.equal(fake2.calls.length, 0);
  } finally { ctx.cleanup(); }
});

// ---------- Ruling 18: approved plan clears plan-mode state; no feedback means a full plan debate ----------

function postExitInput(ctx, plan) {
  return {
    session_id: SESSION, transcript_path: join(ctx.root, 'none.jsonl'), cwd: ctx.cwd, hook_event_name: 'PostToolUse',
    tool_name: 'ExitPlanMode', tool_input: { plan }, tool_response: {},
  };
}

test('ExitPlanMode PostToolUse (approved): plan-mode state is cleared; the next plan gets a full plan debate', async () => {
  const ctx = setup();
  try {
    const fake = fakeDebate();
    const t = writeTranscript(ctx.root, [userPrompt('Plan it'), assistantText('Plan follows.'), assistantText(HEADS_UP)]);
    assertDeny(await exitPlan(exitInput(ctx, PLAN_V1, t), deps(ctx, fake)));
    assert.equal(await exitPlan(exitInput(ctx, PLAN_V2, t), deps(ctx, fake)), null);
    const fileKey = 'c:/somewhere/docs/plan.md';
    const s = loadState(ctx.dataDir, SESSION);
    s.plans[fileKey] = { reviewedHash: 'h', awaitingRevision: false };
    saveState(ctx.dataDir, SESSION, s);

    assert.equal(exitPlanPost(postExitInput(ctx, PLAN_V2), { dataDir: ctx.dataDir }), null);
    const plans = loadState(ctx.dataDir, SESSION).plans;
    assert.equal(plans['plan-mode'], undefined);
    assert.deepEqual(plans[fileKey], { reviewedHash: 'h', awaitingRevision: false }, 'other plans untouched');

    assertDeny(await exitPlan(exitInput(ctx, PLAN_V3, t), deps(ctx, fake)));
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.calls[1].brief.kind, 'plan');
    assert.equal(fake.calls[1].brief.diff, undefined);
  } finally { ctx.cleanup(); }
});

test('ExitPlanMode PostToolUse: clears even when paused; no state file stays absent', () => {
  const ctx = setup();
  try {
    assert.equal(exitPlanPost(postExitInput(ctx, PLAN_V1), { dataDir: ctx.dataDir }), null);
    assert.deepEqual(loadState(ctx.dataDir, SESSION), { paused: false, plans: {} });
    saveState(ctx.dataDir, SESSION, { paused: true, plans: { 'plan-mode': { reviewedHash: 'h' } } });
    assert.equal(exitPlanPost(postExitInput(ctx, PLAN_V1), { dataDir: ctx.dataDir }), null);
    assert.deepEqual(loadState(ctx.dataDir, SESSION), { paused: true, plans: {} });
  } finally { ctx.cleanup(); }
});

test('hook-exitplan-post: COUNCIL_CHILD=1 subprocess gives empty stdout and changes nothing', () => {
  const ctx = setup();
  try {
    saveState(ctx.dataDir, SESSION, { paused: false, plans: { 'plan-mode': { reviewedHash: 'h' } } });
    const env = { ...process.env, CLAUDE_PLUGIN_ROOT: ctx.root, CLAUDE_PLUGIN_DATA: ctx.dataDir };
    const child = runScript(EXITPLAN_POST_SCRIPT, postExitInput(ctx, PLAN_V1), { ...env, COUNCIL_CHILD: '1' });
    assert.equal(child.status, 0);
    assert.equal(child.stdout, '');
    assert.equal(child.stderr, '');
    assert.ok(loadState(ctx.dataDir, SESSION).plans['plan-mode'], 'child run keeps the state');
    delete env.COUNCIL_CHILD;
    const control = runScript(EXITPLAN_POST_SCRIPT, postExitInput(ctx, PLAN_V1), env);
    assert.equal(control.status, 0, control.stderr);
    assert.equal(control.stdout, '');
    assert.equal(loadState(ctx.dataDir, SESSION).plans['plan-mode'], undefined, 'control run clears it');
  } finally { ctx.cleanup(); }
});

test('Plan mode: a changed plan after a presented version but no user feedback gets a full plan debate', async () => {
  const ctx = setup();
  try {
    saveState(ctx.dataDir, SESSION, {
      paused: false,
      plans: { 'plan-mode': { reviewedHash: planHash(PLAN_V1), revisedHash: planHash(PLAN_V2), revisedText: PLAN_V2, revisedAt: NOW, awaitingRevision: false } },
    });
    const t = writeTranscript(ctx.root, [userPrompt('Plan it', '2026-12-11T09:00:00.000Z'), assistantText('Plan follows.'), assistantText(HEADS_UP)]);
    const fake = fakeDebate();
    assertDeny(await exitPlan(exitInput(ctx, PLAN_V3, t), deps(ctx, fake)));
    const brief = fake.calls[0].brief;
    assert.equal(brief.kind, 'plan');
    assert.equal(brief.subject, PLAN_V3);
    assert.equal(brief.diff, undefined);
    assert.equal(brief.changeRequest, undefined);
  } finally { ctx.cleanup(); }
});

// ---------- Ruling 19: plan-file paths must stay inside the project directory ----------

test('Stop: a ".." path that would match the globs is ignored: no debate, no state', async () => {
  const ctx = setup();
  try {
    const outsideDir = join(ctx.root, 'elsewhere', 'docs');
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'plan.md'), PLAN_V1, 'utf8');
    const dotted = `${ctx.cwd}/docs/../../elsewhere/docs/plan.md`;
    const t = writeTranscript(ctx.root, [
      userPrompt('Write the plan'),
      toolUse('w1', 'Write', { file_path: dotted, content: PLAN_V1 }),
      toolUse('w2', 'Write', { file_path: 'docs/../../elsewhere/docs/plan.md', content: PLAN_V1 }),
    ]);
    const fake = fakeDebate();
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
    assert.deepEqual(loadState(ctx.dataDir, SESSION).plans, {});
  } finally { ctx.cleanup(); }
});

test('Stop: a sibling directory sharing the project prefix is ignored', async () => {
  const ctx = setup();
  try {
    const siblingDir = join(`${ctx.cwd}2`, 'docs');
    mkdirSync(siblingDir, { recursive: true });
    const file = join(siblingDir, 'plan.md');
    writeFileSync(file, PLAN_V1, 'utf8');
    const t = writeTranscript(ctx.root, [userPrompt('Write the plan'), toolUse('w1', 'Write', { file_path: file, content: PLAN_V1 })]);
    const fake = fakeDebate();
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
    assert.deepEqual(loadState(ctx.dataDir, SESSION).plans, {});
  } finally { ctx.cleanup(); }
});

test('Stop: settle does not read a state path outside the project directory', async () => {
  const ctx = setup();
  try {
    const outside = join(ctx.root, 'elsewhere', 'plan.md');
    mkdirSync(join(ctx.root, 'elsewhere'), { recursive: true });
    writeFileSync(outside, 'SECRET', 'utf8');
    saveState(ctx.dataDir, SESSION, { paused: false, plans: { x: { reviewedHash: 'h', awaitingRevision: true, path: outside } } });
    const t = writeTranscript(ctx.root, [userPrompt('next')]);
    assert.equal(await stopHook(stopInput(ctx, t), deps(ctx, fakeDebate())), null);
    assert.deepEqual(loadState(ctx.dataDir, SESSION).plans.x, { reviewedHash: 'h', awaitingRevision: false, path: outside });
  } finally { ctx.cleanup(); }
});

test('Stop: a plan file reached through a junction pointing outside the project is not debated', async (t) => {
  const ctx = setup();
  try {
    const outsideDir = join(ctx.root, 'elsewhere');
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'plan.md'), PLAN_V1, 'utf8');
    try {
      symlinkSync(outsideDir, join(ctx.cwd, 'docs'), 'junction');
    } catch (err) {
      t.skip(`cannot create a directory junction here (${err.code ?? err.message}); real-path check not exercised`);
      return;
    }
    const file = join(ctx.cwd, 'docs', 'plan.md');
    const t2 = writeTranscript(ctx.root, [
      userPrompt('Write the plan'),
      toolUse('w1', 'Write', { file_path: file, content: PLAN_V1 }),
      toolUse('w2', 'Write', { file_path: 'docs/plan.md', content: PLAN_V1 }),
    ]);
    const fake = fakeDebate();
    assert.equal(await stopHook(stopInput(ctx, t2), deps(ctx, fake)), null);
    assert.equal(fake.calls.length, 0);
    assert.deepEqual(loadState(ctx.dataDir, SESSION).plans, {});
  } finally { ctx.cleanup(); }
});
