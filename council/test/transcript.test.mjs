import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readTranscript, lastUserPrompt, lastAssistantText, turnFileWrites,
  matchesPlanGlobs, userFeedbackSince, lastNextStepBox, contextExcerpt, resolveInCwd, wroteSinceToolCall,
} from '../lib/transcript.mjs';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'transcript-sample.jsonl');
const PLAN = 'C:\\Repo\\docs\\superpowers\\plans\\2026-12-11-export.md';
const GLOBS = ['docs/superpowers/plans/**/*.md', 'docs/**/*plan*.md'];
const TURN1_TEXT = [
  'I looked at the reports module.',
  'There are three ways: Client-side export, Server-side export, or Option Gamma: stream rows from a background job and email a link.',
  'Server-side export it is. Writing the plan.',
  'I will add a size limit.',
].join('\n\n');
const TURN2_TEXT = 'Updated the plan with a 50k row cap.\n\nThe plan is ready for review.';

const entries = () => readTranscript(FIXTURE);
const lastPromptIndex = (es) => es.findLastIndex((e) => Array.isArray(e.message?.content)
  && e.message.content[0]?.text === 'Also cap exports at 50k rows.');

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'council-transcript-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const user = (ts, content, extra = {}) => ({ type: 'user', timestamp: ts, message: { role: 'user', content }, ...extra });
const asst = (ts, block) => ({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [block] } });

test('readTranscript returns one object per JSONL line, including non-message types', () => {
  const es = entries();
  const lines = readFileSync(FIXTURE, 'utf8').split('\n').filter((l) => l.trim());
  assert.equal(es.length, lines.length);
  assert.equal(es[0].type, 'queue-operation');
  assert.ok(es.some((e) => e.type === 'attachment'));
});

test('readTranscript skips corrupt lines and parses the rest', () => withTemp((dir) => {
  const p = join(dir, 't.jsonl');
  const good = [user('2026-12-11T10:00:00.000Z', 'one'), asst('2026-12-11T10:00:01.000Z', { type: 'text', text: 'two' }), user('2026-12-11T10:00:02.000Z', 'three')];
  writeFileSync(p, [
    JSON.stringify(good[0]), '{"type":"user", broken', JSON.stringify(good[1]),
    'not json at all', '', JSON.stringify(good[2]), '{"truncated":',
  ].join('\r\n'));
  assert.deepEqual(readTranscript(p), good);
}));

test('lastUserPrompt ignores tool results, isMeta and peer messages; reads array text', () => {
  assert.equal(lastUserPrompt(entries()), 'Also cap exports at 50k rows.');
});

test('lastUserPrompt reads string content and returns empty string when there is none', () => {
  const es = entries();
  assert.equal(lastUserPrompt(es.slice(0, lastPromptIndex(es))), 'Plan the CSV export for the reports page.');
  assert.equal(lastUserPrompt([]), '');
  assert.equal(lastUserPrompt([user('t', 'x', { isMeta: true }), user('t', 'y', { origin: { kind: 'peer' } })]), '');
});

test('lastAssistantText joins all text blocks of the current turn, without thinking', () => {
  assert.equal(lastAssistantText(entries()), TURN2_TEXT);
});

test('lastAssistantText with beforeIndex picks the previous turn, including text-only options', () => {
  const es = entries();
  const text = lastAssistantText(es, { beforeIndex: lastPromptIndex(es) });
  assert.equal(text, TURN1_TEXT);
  assert.match(text, /Option Gamma/);
});

test('lastAssistantText never crosses back past the last genuine prompt', () => {
  const es = [
    user('2026-12-11T10:00:00.000Z', 'first'),
    asst('2026-12-11T10:00:01.000Z', { type: 'text', text: 'answer one' }),
    user('2026-12-11T10:00:02.000Z', 'second'),
    asst('2026-12-11T10:00:03.000Z', { type: 'thinking', thinking: 'hmm' }),
    asst('2026-12-11T10:00:04.000Z', { type: 'tool_use', id: 'a1', name: 'AskUserQuestion', input: {} }),
  ];
  // No text after the last prompt: '' even though the older turn has text.
  assert.equal(lastAssistantText(es), '');
  // Text after the last prompt: that text only.
  const withText = [...es, asst('2026-12-11T10:00:05.000Z', { type: 'text', text: 'answer two' })];
  assert.equal(lastAssistantText(withText), 'answer two');
  // beforeIndex cut: the same rules inside the range.
  assert.equal(lastAssistantText(withText, { beforeIndex: 2 }), 'answer one');
  assert.equal(lastAssistantText(withText, { beforeIndex: 3 }), '', 'range ends right after the second prompt');
  assert.equal(lastAssistantText(withText, { beforeIndex: 5 }), '', 'range holds the second turn before its text');
  assert.equal(lastAssistantText([]), '');
});

test('turnFileWrites lists Write/Edit/MultiEdit paths of the current turn, deduplicated', () => {
  assert.deepEqual(turnFileWrites(entries()), [PLAN, 'C:\\Repo\\src\\export.ts', 'C:\\Repo\\docs\\notes.md']);
});

test('turnFileWrites deduplicates paths that differ only in case or slashes', () => {
  const es = [
    user('t', 'go'),
    asst('t', { type: 'tool_use', id: 'a', name: 'Write', input: { file_path: 'C:\\Repo\\x.md' } }),
    asst('t', { type: 'tool_use', id: 'b', name: 'Edit', input: { file_path: 'c:/repo/X.md' } }),
    asst('t', { type: 'tool_use', id: 'c', name: 'Read', input: { file_path: 'C:\\Repo\\y.md' } }),
  ];
  assert.deepEqual(turnFileWrites(es), ['C:\\Repo\\x.md']);
});

test('matchesPlanGlobs: absolute Windows path under cwd, any case', () => {
  assert.equal(matchesPlanGlobs('C:\\Repo\\docs\\superpowers\\plans\\x.md', 'c:\\repo', GLOBS), true);
  assert.equal(matchesPlanGlobs('C:\\Repo\\docs\\superpowers\\plans\\sub\\y.MD', 'C:\\Repo\\', GLOBS), true);
});

test('matchesPlanGlobs: ** matches any depth including zero, * stays in one segment', () => {
  const cwd = 'C:\\Repo';
  assert.equal(matchesPlanGlobs('docs/notes.md', cwd, GLOBS), false);
  assert.equal(matchesPlanGlobs('docs/plan.md', cwd, GLOBS), true);
  assert.equal(matchesPlanGlobs('docs\\a\\b\\my-Plan-v2.md', cwd, GLOBS), true);
  assert.equal(matchesPlanGlobs('src/plan.md', cwd, GLOBS), false);
  assert.equal(matchesPlanGlobs('docs/superpowers/plans/x.txt', cwd, GLOBS), false);
  assert.equal(matchesPlanGlobs('docs/plans/x.md', cwd, ['docs/*.md']), false);
  assert.equal(matchesPlanGlobs('docs/x.md', cwd, ['docs/*.md']), true);
});

test('matchesPlanGlobs: absolute path outside cwd does not match', () => {
  assert.equal(matchesPlanGlobs('D:\\Other\\docs\\plan.md', 'C:\\Repo', GLOBS), false);
  assert.equal(matchesPlanGlobs('C:\\Repository\\docs\\plan.md', 'C:\\Repo', GLOBS), false);
});

test('userFeedbackSince returns later genuine prompts and ExitPlanMode rejection feedback', () => {
  assert.deepEqual(userFeedbackSince(entries(), '2026-12-11T10:04:00.000Z'),
    ['Add a size limit for large reports.', 'Also cap exports at 50k rows.']);
  assert.deepEqual(userFeedbackSince(entries(), '2026-12-11T10:05:00.000Z'), ['Also cap exports at 50k rows.']);
  assert.deepEqual(userFeedbackSince(entries(), '2026-12-11T09:00:00.000Z'),
    ['Plan the CSV export for the reports page.', 'Add a size limit for large reports.', 'Also cap exports at 50k rows.']);
});

test('userFeedbackSince reads rejection feedback from text-block content and ignores other tools', () => {
  const rej = "The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nUse two phases.";
  const es = [
    asst('2026-12-11T10:00:00.000Z', { type: 'tool_use', id: 'p1', name: 'ExitPlanMode', input: { plan: 'x' } }),
    user('2026-12-11T10:00:01.000Z', [{ type: 'tool_result', tool_use_id: 'p1', is_error: true, content: [{ type: 'text', text: rej }] }]),
    asst('2026-12-11T10:00:02.000Z', { type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'C:\\a' } }),
    user('2026-12-11T10:00:03.000Z', [{ type: 'tool_result', tool_use_id: 'w1', is_error: true, content: rej.replace('two phases', 'other') }]),
  ];
  assert.deepEqual(userFeedbackSince(es, '2026-12-11T09:00:00.000Z'), ['Use two phases.']);
});

test('wroteSinceToolCall (ExitPlanMode): the line must follow both the last prompt and the previous ExitPlanMode call', () => {
  const LINE = 'Heads up line.';
  const prompt = user('t0', 'Plan it', { origin: { kind: 'human' } });
  const said = asst('t1', { type: 'text', text: `Sure. ${LINE}` });
  const exit = (id) => asst('t2', { type: 'tool_use', id, name: 'ExitPlanMode', input: { plan: 'x' } });
  const result = (id) => user('t3', [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'denied' }]);
  const other = asst('t4', { type: 'text', text: 'Revised the plan.' });
  const thinking = asst('t5', { type: 'thinking', thinking: LINE });

  // Text then the current (unanswered) ExitPlanMode call as the last entry: counts.
  assert.equal(wroteSinceToolCall([prompt, said, exit('e1')], 'ExitPlanMode', LINE), true);
  assert.equal(wroteSinceToolCall([prompt, said], 'ExitPlanMode', LINE), true);
  // Not written at all, or only in a thinking block.
  assert.equal(wroteSinceToolCall([prompt, other, exit('e1')], 'ExitPlanMode', LINE), false);
  assert.equal(wroteSinceToolCall([prompt, thinking, exit('e1')], 'ExitPlanMode', LINE), false);
  // Written before the last genuine prompt only.
  assert.equal(wroteSinceToolCall([said, prompt, other, exit('e1')], 'ExitPlanMode', LINE), false);
  // Written before the previous ExitPlanMode call only.
  assert.equal(wroteSinceToolCall([prompt, said, exit('e1'), result('e1'), other, exit('e2')], 'ExitPlanMode', LINE), false);
  // Written again after the previous call.
  assert.equal(wroteSinceToolCall([prompt, said, exit('e1'), result('e1'), said, exit('e2')], 'ExitPlanMode', LINE), true);
  // Same entry: text block after the tool_use block does not count past an earlier answered call.
  const both = { type: 'assistant', timestamp: 't6', message: { content: [{ type: 'text', text: LINE }, { type: 'tool_use', id: 'e3', name: 'ExitPlanMode', input: {} }] } };
  assert.equal(wroteSinceToolCall([prompt, both], 'ExitPlanMode', LINE), true);
  assert.equal(wroteSinceToolCall([], 'ExitPlanMode', LINE), false);
});

test('wroteSinceToolCall (AskUserQuestion, no needle): any non-blank text after the prompt and the previous card', () => {
  const prompt = user('t0', 'Pick one', { origin: { kind: 'human' } });
  const text = asst('t1', { type: 'text', text: 'Options: A, B, or C.' });
  const blank = asst('t1', { type: 'text', text: '  \n ' });
  const ask = (id) => asst('t2', { type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [] } });
  const exit = asst('t2', { type: 'tool_use', id: 'x1', name: 'ExitPlanMode', input: {} });
  const result = (id) => user('t3', [{ type: 'tool_result', tool_use_id: id, content: 'answered' }]);
  const has = (es) => wroteSinceToolCall(es, 'AskUserQuestion');

  assert.equal(has([prompt, text, ask('a1')]), true, 'text, then the current card as the last entry');
  assert.equal(has([prompt, ask('a1')]), false, 'no text');
  assert.equal(has([prompt, blank, ask('a1')]), false, 'blank text does not count');
  assert.equal(has([text, prompt, ask('a1')]), false, 'text only before the last prompt');
  assert.equal(has([prompt, text, ask('a1'), result('a1'), ask('a2')]), false, 'text only before the previous card');
  assert.equal(has([prompt, text, ask('a1'), result('a1'), text, ask('a2')]), true, 'text again after the previous card');
  assert.equal(has([prompt, text, exit, result('x1'), ask('a1')]), true, 'another tool is not a boundary');
});

test('lastNextStepBox reads ask and labels from the last wrap_up', () => {
  assert.deepEqual(lastNextStepBox(entries()), { ask: 'Start implementing the export plan?', labels: ['Start implementing', 'Ask the council'] });
});

test('lastNextStepBox returns null without a wrap_up, and omits a missing ask', () => {
  assert.equal(lastNextStepBox([user('t', 'hi')]), null);
  const es = [asst('t', { type: 'tool_use', id: 'w', name: 'mcp__ccd_turn__wrap_up', input: { recap: 'r', actions: [{ action: 'x' }, { label: 'Go' }] } })];
  assert.deepEqual(lastNextStepBox(es), { labels: ['Go'] });
});

test('contextExcerpt holds the last prompt and the last assistant text', () => {
  const text = contextExcerpt(entries());
  assert.ok(text.includes('Also cap exports at 50k rows.'));
  assert.ok(text.includes(TURN2_TEXT));
  assert.ok(text.length <= 4000);
});

test('contextExcerpt truncates to cap with a marker', () => {
  const es = [user('t', 'q'), asst('t', { type: 'text', text: 'z'.repeat(10000) })];
  const text = contextExcerpt(es, 500);
  assert.ok(text.length <= 500, `length ${text.length}`);
  assert.match(text, /truncated/);
  assert.equal(contextExcerpt(es).length <= 4000, true);
});

test('a 20 MB transcript is read and turnFileWrites finishes in under 3000 ms', () => withTemp((dir) => {
  const p = join(dir, 'big.jsonl');
  const filler = 'x'.repeat(2000);
  const lines = [];
  let size = 0;
  let i = 0;
  while (size < 20 * 1024 * 1024) {
    const line = i % 3 === 0
      ? JSON.stringify(user(`2026-12-11T10:00:00.000Z`, `prompt ${i} ${filler}`, { origin: { kind: 'human' } }))
      : i % 3 === 1
        ? JSON.stringify(asst('2026-12-11T10:00:01.000Z', { type: 'text', text: `reply ${i} ${filler}` }))
        : JSON.stringify(asst('2026-12-11T10:00:02.000Z', { type: 'tool_use', id: `t${i}`, name: 'Write', input: { file_path: `C:\\Repo\\f${i}.md`, content: filler } }));
    lines.push(line);
    size += line.length + 1;
    i++;
  }
  lines.push(JSON.stringify(user('2026-12-11T11:00:00.000Z', 'last')));
  lines.push(JSON.stringify(asst('2026-12-11T11:00:01.000Z', { type: 'tool_use', id: 'tz', name: 'Edit', input: { file_path: 'C:\\Repo\\docs\\plan.md' } })));
  writeFileSync(p, lines.join('\n'));
  const start = performance.now();
  const writes = turnFileWrites(readTranscript(p));
  const ms = performance.now() - start;
  assert.deepEqual(writes, ['C:\\Repo\\docs\\plan.md']);
  assert.ok(ms < 3000, `took ${ms.toFixed(0)} ms`);
}));

test('matchesPlanGlobs: a path with a ".." segment never matches, even if it would stay inside cwd', () => {
  const cwd = 'C:\\Repo';
  assert.equal(matchesPlanGlobs('C:\\Repo\\docs\\..\\..\\Elsewhere\\docs\\plan.md', cwd, GLOBS), false);
  assert.equal(matchesPlanGlobs('C:/Repo/docs/../../elsewhere/plan.md', cwd, GLOBS), false);
  assert.equal(matchesPlanGlobs('docs/../../elsewhere/docs/plan.md', cwd, GLOBS), false);
  assert.equal(matchesPlanGlobs('docs/sub/../plan.md', cwd, GLOBS), false);
});

test('matchesPlanGlobs: a sibling directory sharing the cwd prefix does not match', () => {
  assert.equal(matchesPlanGlobs('C:\\Repo2\\docs\\plan.md', 'C:\\Repo', GLOBS), false);
  assert.equal(matchesPlanGlobs('C:/repo-old/docs/plan.md', 'C:/Repo/', GLOBS), false);
});

test('resolveInCwd: absolute path inside cwd, refuses "..", outside and sibling paths', () => {
  assert.equal(resolveInCwd('docs/plan.md', 'C:\\Repo'), 'C:\\Repo\\docs\\plan.md');
  assert.equal(resolveInCwd('c:/repo/docs/plan.md', 'C:\\Repo'), 'c:\\repo\\docs\\plan.md');
  assert.equal(resolveInCwd('./docs/plan.md', 'C:\\Repo'), 'C:\\Repo\\docs\\plan.md');
  assert.equal(resolveInCwd('docs/../plan.md', 'C:\\Repo'), null);
  assert.equal(resolveInCwd('C:\\Repo2\\plan.md', 'C:\\Repo'), null);
  assert.equal(resolveInCwd('D:\\Repo\\plan.md', 'C:\\Repo'), null);
  assert.equal(resolveInCwd('C:\\Repo', 'C:\\Repo'), null);
  assert.equal(resolveInCwd('', 'C:\\Repo'), null);
  assert.equal(resolveInCwd('docs/plan.md', undefined), null);
});

// ---------- Ruling 19, real paths: a symlink or junction inside cwd must not lead outside it ----------

// Directory junctions need no admin rights on Windows; where creation still fails, the test is skipped.
function makeJunction(t, target, link) {
  try {
    symlinkSync(target, link, 'junction');
    return true;
  } catch (err) {
    t.skip(`cannot create a directory junction here (${err.code ?? err.message}); real-path check not exercised`);
    return false;
  }
}

test('resolveInCwd and matchesPlanGlobs: a junction inside cwd pointing outside it is refused', (t) => withTemp((root) => {
  const cwd = join(root, 'project');
  const outside = join(root, 'outside');
  mkdirSync(cwd);
  mkdirSync(outside);
  writeFileSync(join(outside, 'plan.md'), 'SECRET', 'utf8');
  if (!makeJunction(t, outside, join(cwd, 'docs'))) return;
  const viaLink = join(cwd, 'docs', 'plan.md');
  assert.equal(resolveInCwd(viaLink, cwd), null);
  assert.equal(resolveInCwd('docs/plan.md', cwd), null);
  assert.equal(matchesPlanGlobs(viaLink, cwd, GLOBS), false);
  assert.equal(matchesPlanGlobs('docs/plan.md', cwd, GLOBS), false);
  // A file not yet written through the junction would still land outside: refused too.
  assert.equal(resolveInCwd('docs/new-plan.md', cwd), null);
  assert.equal(matchesPlanGlobs('docs/sub/new-plan.md', cwd, GLOBS), false);
}));

test('resolveInCwd and matchesPlanGlobs: a real nested file, and a missing one under a real directory, are accepted', () => withTemp((root) => {
  const cwd = join(root, 'project');
  const plans = join(cwd, 'docs', 'superpowers', 'plans');
  mkdirSync(plans, { recursive: true });
  const file = join(plans, 'a.md');
  writeFileSync(file, '# Plan\n', 'utf8');
  assert.equal(resolveInCwd(file, cwd), file);
  assert.equal(resolveInCwd('docs/superpowers/plans/a.md', cwd), file);
  assert.equal(matchesPlanGlobs(file, cwd, GLOBS), true);
  assert.equal(resolveInCwd('docs/missing/plan.md', cwd), join(cwd, 'docs', 'missing', 'plan.md'));
  assert.equal(matchesPlanGlobs('docs/missing/plan.md', cwd, GLOBS), true);
}));

test('resolveInCwd and matchesPlanGlobs: cwd given through a junction still accepts its own files', (t) => withTemp((root) => {
  const real = join(root, 'project');
  mkdirSync(join(real, 'docs'), { recursive: true });
  writeFileSync(join(real, 'docs', 'plan.md'), '# Plan\n', 'utf8');
  const cwd = join(root, 'project-link');
  if (!makeJunction(t, real, cwd)) return;
  assert.equal(resolveInCwd('docs/plan.md', cwd), join(cwd, 'docs', 'plan.md'));
  assert.equal(matchesPlanGlobs(join(cwd, 'docs', 'plan.md'), cwd, GLOBS), true);
  assert.equal(matchesPlanGlobs('docs/new-plan.md', cwd, GLOBS), true);
}));
