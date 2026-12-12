import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { isCouncilChild, readStdinJson, emit, pluginDirs } from '../lib/hookio.mjs';

test('isCouncilChild', () => {
  assert.equal(isCouncilChild({ COUNCIL_CHILD: '1' }), true);
  assert.equal(isCouncilChild({}), false);
  assert.equal(isCouncilChild({ COUNCIL_CHILD: '0' }), false);
});

test('readStdinJson parses JSON from a stream, including chunked UTF-8', async () => {
  const bytes = Buffer.from(JSON.stringify({ session_id: 's1', plan: 'é ✓' }), 'utf8');
  const chunks = [bytes.subarray(0, 25), bytes.subarray(25)];
  assert.deepEqual(await readStdinJson(Readable.from(chunks)), { session_id: 's1', plan: 'é ✓' });
});

test('readStdinJson rejects on invalid JSON', async () => {
  await assert.rejects(readStdinJson(Readable.from([Buffer.from('{nope')])));
});

function sink() {
  const out = { text: '' };
  out.stream = new Writable({ write(chunk, _enc, cb) { out.text += chunk.toString(); cb(); } });
  return out;
}

test('emit writes JSON, and null writes nothing', () => {
  const a = sink();
  emit({ decision: 'block', reason: 'r' }, a.stream);
  assert.deepEqual(JSON.parse(a.text), { decision: 'block', reason: 'r' });
  const b = sink();
  emit(null, b.stream);
  assert.equal(b.text, '');
});

test('pluginDirs returns root and data from the plugin env vars', () => {
  assert.deepEqual(
    pluginDirs({ CLAUDE_PLUGIN_ROOT: 'C:/r', CLAUDE_PLUGIN_DATA: 'C:/d' }),
    { root: 'C:/r', data: 'C:/d' },
  );
});

test('pluginDirs throws naming the missing variable', () => {
  assert.throws(() => pluginDirs({ CLAUDE_PLUGIN_DATA: 'C:/d' }), /CLAUDE_PLUGIN_ROOT/);
  assert.throws(() => pluginDirs({ CLAUDE_PLUGIN_ROOT: 'C:/r' }), /CLAUDE_PLUGIN_DATA/);
  assert.throws(() => pluginDirs({ CLAUDE_PLUGIN_ROOT: '', CLAUDE_PLUGIN_DATA: 'C:/d' }), /CLAUDE_PLUGIN_ROOT/);
});
