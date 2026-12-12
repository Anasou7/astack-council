// Fake member CLI for tests. Behavior is chosen by env:
//   FAKE_MODE   = echo (default) | env | cwd | sleep | exit1 | fail | failexit | empty | big
//   FAKE_FORMAT = raw (default) | agy | codex | claude
// echo: answer = the prompt read from stdin (the agy stream-json envelope is unwrapped).
// env: answer = JSON of {COUNCIL_CHILD, leaked: names of env vars starting with ANTHROPIC_/CLAUDE}.
// cwd: answer = process.cwd().
// sleep: prints "PID <pid> CHILD <grandchild pid>" (also to FAKE_PIDFILE if set) and never exits;
//        the grandchild sleeps too.
// exit1: writes two stderr lines and exits 1.
// fail: exit 0, but the CLI's own failure output. failexit: same output, a warning on stderr, exit 1.
// empty: exit 0, success output with an empty answer. big: FAKE_BYTES 'x' bytes on stdout and stderr.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const mode = process.env.FAKE_MODE ?? 'echo';
const format = process.env.FAKE_FORMAT ?? 'raw';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
  });
}

function promptFrom(stdin) {
  if (format !== 'agy') return stdin;
  const line = stdin.split('\n').find((l) => l.trim() !== '');
  return JSON.parse(line).message.content;
}

function success(answer) {
  switch (format) {
    case 'agy':
      return [
        JSON.stringify({ event: 'init', conversation_id: 'c1', init: { model: 'fake' } }),
        JSON.stringify({ event: 'step_update', step_update: { text_delta: 'thinking' } }),
        JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: `${answer}\n` } }),
      ].join('\n');
    case 'codex':
      return [
        JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
        JSON.stringify({ type: 'turn.started' }),
        JSON.stringify({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'progress note' } }),
        JSON.stringify({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: answer } }),
        JSON.stringify({ type: 'turn.completed', usage: {} }),
      ].join('\n');
    case 'claude':
      return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: answer, num_turns: 1 });
    default:
      return answer;
  }
}

function failure() {
  switch (format) {
    case 'agy':
      return JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'quota exhausted', response: '' } });
    case 'codex':
      return [
        JSON.stringify({ type: 'turn.started' }),
        JSON.stringify({ type: 'turn.failed', error: { message: 'quota exhausted' } }),
      ].join('\n');
    case 'claude':
      return JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate' });
    default:
      return '';
  }
}

if (mode === 'sleep') {
  // detached: on Windows a non-detached grandchild dies with its parent (libuv job object),
  // which would hide a missing tree kill; a detached one only dies if the tree is killed.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true, detached: true });
  child.unref();
  const line = `PID ${process.pid} CHILD ${child.pid}\n`;
  if (process.env.FAKE_PIDFILE) writeFileSync(process.env.FAKE_PIDFILE, line);
  process.stdout.write(line);
  setInterval(() => {}, 1000);
} else if (mode === 'big') {
  const n = Number(process.env.FAKE_BYTES);
  process.stderr.write('y'.repeat(n));
  process.stdout.write('x'.repeat(n));
} else if (mode === 'exit1') {
  process.stderr.write('boom: fake failure\nsecond stderr line\n');
  process.exit(1);
} else {
  const stdin = await readStdin();
  let out;
  if (mode === 'fail') out = failure();
  else if (mode === 'failexit') {
    process.stderr.write('[warning] something unrelated\n');
    process.stdout.write(`${failure()}\n`);
    process.exit(1);
  }
  else if (mode === 'empty') out = success('');
  else if (mode === 'env') {
    const leaked = Object.keys(process.env).filter((k) => /^(ANTHROPIC_|CLAUDE)/i.test(k));
    out = success(JSON.stringify({ COUNCIL_CHILD: process.env.COUNCIL_CHILD ?? null, leaked }));
  } else if (mode === 'cwd') out = success(process.cwd());
  else out = success(promptFrom(stdin));
  process.stdout.write(`${out}\n`);
}
