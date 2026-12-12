import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRanking, aggregateRankings } from '../lib/rankings.mjs';

const labels = ['Response A', 'Response B', 'Response C'];

test('parseRanking reads the order after FINAL RANKING:', () => {
  assert.deepEqual(
    parseRanking('…FINAL RANKING:\n1. Response C\n2. Response A\n3. Response B', labels),
    ['Response C', 'Response A', 'Response B'],
  );
});

test('parseRanking returns null when there is no ranking', () => {
  assert.equal(parseRanking('no ranking', labels), null);
  assert.equal(parseRanking('FINAL RANKING:\nnothing useful', labels), null);
});

test('parseRanking uses the last FINAL RANKING: and deduplicates', () => {
  const text = 'Response A is weak. FINAL RANKING: Response A, Response B\n'
    + 'Revised.\nFINAL RANKING:\n1. Response B (best; better than Response A)\n2. Response A\n3. Response B\n4. Response C';
  assert.deepEqual(parseRanking(text, labels), ['Response B', 'Response A', 'Response C']);
});

test('parseRanking does not match a label that is a prefix of another word', () => {
  assert.deepEqual(parseRanking('FINAL RANKING: Response AB, Response B', labels), ['Response B']);
});

test('aggregateRankings averages ranks over two reviewers', () => {
  const labelToMember = { 'Response A': 'neon', 'Response B': 'astra', 'Response C': 'fable' };
  const result = aggregateRankings([
    { reviewer: 'neon', order: ['Response C', 'Response A', 'Response B'] },
    { reviewer: 'astra', order: ['Response A', 'Response C', 'Response B'] },
  ], labelToMember);
  assert.deepEqual(result, [
    { member: 'fable', averageRank: 1.5, votes: 2 },
    { member: 'neon', averageRank: 1.5, votes: 2 },
    { member: 'astra', averageRank: 3, votes: 2 },
  ]);
});

test('aggregateRankings counts partial rankings and ignores unknown labels', () => {
  const result = aggregateRankings([
    { reviewer: 'neon', order: ['Response B', 'Response Z'] },
    { reviewer: 'astra', order: ['Response A', 'Response B'] },
  ], { 'Response A': 'neon', 'Response B': 'astra' });
  assert.deepEqual(result, [
    { member: 'neon', averageRank: 1, votes: 1 },
    { member: 'astra', averageRank: 1.5, votes: 2 },
  ]);
});
