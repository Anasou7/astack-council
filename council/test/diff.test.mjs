import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff } from '../lib/diff.mjs';

test('lineDiff marks a changed line with - and +', () => {
  const d = lineDiff('a\nb\nc', 'a\nB\nc');
  const lines = d.split('\n');
  assert.ok(lines.includes('-b'), d);
  assert.ok(lines.includes('+B'), d);
  assert.ok(lines.includes('  a'), d);
  assert.ok(lines.includes('  c'), d);
  assert.ok(lines.indexOf('-b') < lines.indexOf('+B'), d);
});

test('lineDiff of identical texts is empty', () => {
  assert.equal(lineDiff('a\nb', 'a\nb'), '');
});

test('lineDiff handles pure additions and deletions', () => {
  assert.deepEqual(lineDiff('a\nc', 'a\nb\nc').split('\n'), ['  a', '+b', '  c']);
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nc').split('\n'), ['  a', '-b', '  c']);
});

test('lineDiff omits unchanged lines farther than context and separates hunks with @@', () => {
  const old = Array.from({ length: 20 }, (_, i) => `L${i}`);
  const neu = [...old];
  neu[3] = 'X3';
  neu[16] = 'X16';
  const lines = lineDiff(old.join('\n'), neu.join('\n'), 2).split('\n');
  assert.deepEqual(lines, [
    '  L1', '  L2', '-L3', '+X3', '  L4', '  L5',
    '@@',
    '  L14', '  L15', '-L16', '+X16', '  L17', '  L18',
  ]);
});

test('lineDiff respects a custom context and merges close hunks', () => {
  const old = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const neu = ['a', 'B', 'c', 'd', 'E', 'f', 'g'];
  assert.deepEqual(lineDiff(old.join('\n'), neu.join('\n'), 0).split('\n'),
    ['-b', '+B', '@@', '-e', '+E']);
  assert.ok(!lineDiff(old.join('\n'), neu.join('\n'), 1).includes('@@'));
});

test('lineDiff treats CRLF like LF', () => {
  assert.equal(lineDiff('a\r\nb', 'a\nb'), '');
});
