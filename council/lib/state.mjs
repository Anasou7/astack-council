import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// Plan text with checkbox markers dropped and whitespace runs collapsed (spec 8.0).
export function normalizePlan(text) {
  return String(text).replace(/- \[[ xX]\] /g, '- ').replace(/\s+/g, ' ').trim();
}

export function planHash(text) {
  return createHash('sha256').update(normalizePlan(text), 'utf8').digest('hex');
}

const SESSION_ID = /^[A-Za-z0-9_-]+$/;

function stateFile(dataDir, sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
    throw new Error(`invalid session id: ${JSON.stringify(sessionId)}`);
  }
  return join(dataDir, 'state', `${sessionId}.json`);
}

export function loadState(dataDir, sessionId) {
  const file = stateFile(dataDir, sessionId);
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { paused: false, plans: {} };
    throw err;
  }
  const parsed = JSON.parse(raw);
  return { ...parsed, paused: parsed.paused === true, plans: parsed.plans ?? {} };
}

// Atomic: write a temp file in the same directory, then rename over the target.
export function saveState(dataDir, sessionId, state) {
  const file = stateFile(dataDir, sessionId);
  mkdirSync(join(dataDir, 'state'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function decidePlan(entry, text) {
  if (entry?.awaitingRevision) return { action: 'record-revised' };
  const hash = planHash(text);
  if (hash === entry?.reviewedHash || hash === entry?.revisedHash) return { action: 'allow' };
  return { action: 'debate', kind: typeof entry?.revisedText === 'string' ? 'plan-change' : 'plan' };
}

export function recordReviewed(entry, text) {
  return { ...entry, reviewedHash: planHash(text), awaitingRevision: true };
}

export function recordRevised(entry, text, nowIso) {
  return {
    ...entry,
    revisedHash: planHash(text),
    revisedText: text,
    revisedAt: nowIso,
    awaitingRevision: false,
  };
}
