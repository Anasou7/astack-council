import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  normalizePlan, planHash, loadState, saveState,
  decidePlan, recordReviewed, recordRevised,
} from '../lib/state.mjs';

test('normalizePlan ignores checkbox ticks and whitespace runs', () => {
  assert.equal(normalizePlan('- [x] A\n\n- [ ]  B'), normalizePlan('- [ ] A\n- [x] B'));
  assert.equal(normalizePlan('- [X] A'), '- A');
  assert.equal(normalizePlan('  a\t\r\n  b  '), 'a b');
});

test('planHash is sha256 hex of the normalized text', () => {
  const expected = createHash('sha256').update(normalizePlan('- [x] A\n B')).digest('hex');
  assert.equal(planHash('- [x] A\n B'), expected);
  assert.match(planHash('x'), /^[0-9a-f]{64}$/);
  assert.notEqual(planHash('a'), planHash('b'));
});

test('decidePlan with no entry debates as kind plan', () => {
  assert.deepEqual(decidePlan(undefined, 'p'), { action: 'debate', kind: 'plan' });
});

test('after recordReviewed the next call records the revision', () => {
  const e = recordReviewed(undefined, 'v1');
  assert.equal(e.awaitingRevision, true);
  assert.equal(e.reviewedHash, planHash('v1'));
  assert.equal(decidePlan(e, 'anything').action, 'record-revised');
});

test('after recordRevised: revised and reviewed allow, other text is a plan-change', () => {
  const t = '2026-12-11T18:00:00.000Z';
  const e = recordRevised(recordReviewed(undefined, 'v1'), 'v2', t);
  assert.equal(e.awaitingRevision, false);
  assert.equal(e.revisedHash, planHash('v2'));
  assert.equal(e.revisedText, 'v2');
  assert.equal(e.revisedAt, t);
  assert.equal(decidePlan(e, 'v2').action, 'allow');
  assert.equal(decidePlan(e, 'v1').action, 'allow');
  assert.deepEqual(decidePlan(e, 'v3'), { action: 'debate', kind: 'plan-change' });
});

test('only checkbox ticks changed: allow', () => {
  const t = '2026-12-11T18:00:00.000Z';
  const e = recordRevised(recordReviewed(undefined, 'draft'), '- [ ] Task 1\n- [ ] Task 2', t);
  assert.equal(decidePlan(e, '- [x] Task 1\n- [ ] Task 2').action, 'allow');
  assert.equal(decidePlan(e, '- [X] Task 1\n- [x] Task 2\n').action, 'allow');
});

test('recordReviewed and recordRevised preserve unknown fields and do not mutate input', () => {
  const input = { failedHash: 'abc', revisedText: 'old', revisedHash: 'h0' };
  const snapshot = structuredClone(input);
  const r = recordReviewed(input, 'v1');
  assert.equal(r.failedHash, 'abc');
  assert.equal(r.revisedText, 'old');
  assert.deepEqual(input, snapshot);
  const snapshot2 = structuredClone(r);
  const v = recordRevised(r, 'v2', 't');
  assert.equal(v.failedHash, 'abc');
  assert.equal(v.reviewedHash, planHash('v1'));
  assert.deepEqual(r, snapshot2);
  assert.notEqual(v, r);
});

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'council-state-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('loadState on a missing file gives the default', () => {
  withTempDir((dir) => {
    assert.deepEqual(loadState(dir, 'sess-1'), { paused: false, plans: {} });
  });
});

test('saveState then loadState round-trips; two session ids give two files', () => {
  withTempDir((dir) => {
    const a = { paused: true, plans: { 'plan-mode': recordReviewed(undefined, 'x') } };
    const b = { paused: false, plans: { 'docs/p.md': { revisedHash: 'h', revisedText: 't' } } };
    saveState(dir, 'aaaa-1111', a);
    saveState(dir, 'bbbb-2222', b);
    assert.deepEqual(loadState(dir, 'aaaa-1111'), a);
    assert.deepEqual(loadState(dir, 'bbbb-2222'), b);
    const files = readdirSync(join(dir, 'state')).sort();
    assert.deepEqual(files, ['aaaa-1111.json', 'bbbb-2222.json']);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'state', 'aaaa-1111.json'), 'utf8')), a);
  });
});

test('saveState overwrites an existing file and leaves no temp files', () => {
  withTempDir((dir) => {
    saveState(dir, 's1', { paused: false, plans: {} });
    saveState(dir, 's1', { paused: true, plans: {} });
    assert.deepEqual(loadState(dir, 's1'), { paused: true, plans: {} });
    assert.deepEqual(readdirSync(join(dir, 'state')), ['s1.json']);
  });
});

test('session ids that could escape the state dir are rejected', () => {
  withTempDir((dir) => {
    for (const bad of ['../evil', 'a/b', 'a\\b', '', '..']) {
      assert.throws(() => saveState(dir, bad, { paused: false, plans: {} }), /session id/i);
      assert.throws(() => loadState(dir, bad), /session id/i);
    }
    assert.equal(existsSync(join(dir, 'evil.json')), false);
  });
});
