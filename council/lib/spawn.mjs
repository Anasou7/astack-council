// Process runner (spec §9): no shell, hidden window, input on stdin only, hard timeout that
// kills the whole process tree. Never rejects.
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

const live = new Set();
const MAX_BYTES = 5 * 1024 * 1024; // per stream; the excess is dropped
const TRUNCATED = '\n[truncated]';

// Collects a stream up to maxBytes; text() decodes once at the end.
function collector(maxBytes) {
  const chunks = [];
  let size = 0;
  let truncated = false;
  return {
    add(buf) {
      if (size >= maxBytes) { truncated = true; return; }
      const take = Math.min(buf.length, maxBytes - size);
      if (take < buf.length) truncated = true;
      chunks.push(take === buf.length ? buf : buf.subarray(0, take));
      size += take;
    },
    text() {
      const t = Buffer.concat(chunks).toString('utf8');
      return truncated ? `${t}${TRUNCATED}` : t;
    },
  };
}

function taskkillPath() {
  const root = process.env.SystemRoot || process.env.windir;
  return root ? join(root, 'System32', 'taskkill.exe') : 'taskkill.exe';
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync(taskkillPath(), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  }
}

export function killAllChildren() {
  for (const child of [...live]) {
    live.delete(child);
    killTree(child);
  }
}

export function runProcess(command, args, { stdin = '', cwd, env, timeoutMs, maxBytes = MAX_BYTES }) {
  const started = Date.now();
  return new Promise((resolve) => {
    const out = collector(maxBytes);
    const err = collector(maxBytes);
    let spawnMessage = '';
    let settled = false;
    let timer = null;
    let child = null;

    const finish = (fields) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (child) live.delete(child);
      const stderr = [spawnMessage, err.text()].filter((s) => s !== '').join('\n');
      resolve({ code: null, stdout: out.text(), stderr, timedOut: false, ms: Date.now() - started, ...fields });
    };
    const spawnFailed = (e) => {
      spawnMessage = String(e?.message ?? e);
      finish({ code: null, spawnError: e?.code ?? 'ESPAWN' });
    };

    try {
      child = spawn(command, args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32', // own process group, so the tree can be killed on POSIX
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      spawnFailed(err);
      return;
    }

    child.on('error', (e) => {
      if (child.pid === undefined) spawnFailed(e); // never started (ENOENT, EACCES, ...)
    });
    if (child.pid !== undefined) live.add(child);

    child.stdout?.on('data', (d) => out.add(d));
    child.stderr?.on('data', (d) => err.add(d));
    child.on('close', (code) => { if (child.pid !== undefined) finish({ code }); });

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        killTree(child);
        finish({ code: null, timedOut: true });
      }, timeoutMs);
    }

    if (child.stdin) {
      child.stdin.on('error', () => { /* child exited before reading all input */ });
      child.stdin.end(stdin, 'utf8');
    }
  });
}
