import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve as resolvePath, join as joinPath, dirname, basename } from 'node:path';

// Shapes from docs/findings.md, "Transcript JSONL shapes" and V1.
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);
const WRAP_UP = 'mcp__ccd_turn__wrap_up';
const FEEDBACK_MARKER = 'the user said:\n';
const TRUNCATION_MARKER = '\n[... truncated]';

export function readTranscript(path) {
  const entries = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let value;
    try { value = JSON.parse(trimmed); } catch { continue; }
    if (value && typeof value === 'object' && !Array.isArray(value)) entries.push(value);
  }
  return entries;
}

function blocks(entry) {
  const content = entry?.message?.content;
  return Array.isArray(content) ? content : [];
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n\n');
}

// Genuine user prompt rule from findings: not meta, not only tool results, origin absent or human.
export function isUserPrompt(entry) {
  if (entry?.type !== 'user' || entry.isMeta) return false;
  if (entry.origin && entry.origin.kind !== 'human') return false;
  const content = entry.message?.content;
  if (typeof content === 'string') return true;
  return Array.isArray(content) && content.some((b) => b?.type !== 'tool_result');
}

function lastPromptIndex(entries, end = entries.length) {
  for (let i = end - 1; i >= 0; i--) if (isUserPrompt(entries[i])) return i;
  return -1;
}

function toolUses(entry) {
  if (entry?.type !== 'assistant') return [];
  return blocks(entry).filter((b) => b?.type === 'tool_use');
}

export function lastUserPrompt(entries) {
  const i = lastPromptIndex(entries);
  return i < 0 ? '' : contentText(entries[i].message.content);
}

// Text of the assistant's message after the last genuine prompt in the range; '' when there is none. Never crosses
// back past that prompt, so a turn without text never borrows an older turn's message.
export function lastAssistantText(entries, { beforeIndex } = {}) {
  const end = Math.min(beforeIndex ?? entries.length, entries.length);
  const texts = [];
  for (let i = end - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isUserPrompt(entry)) break;
    if (entry?.type !== 'assistant') continue;
    const blockTexts = blocks(entry)
      .filter((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim())
      .map((b) => b.text);
    texts.unshift(...blockTexts);
  }
  return texts.join('\n\n');
}

const pathKey = (p) => p.replace(/\\/g, '/').toLowerCase();

export function turnFileWrites(entries) {
  const seen = new Set();
  const paths = [];
  for (let i = lastPromptIndex(entries) + 1; i < entries.length; i++) {
    for (const use of toolUses(entries[i])) {
      const filePath = use.input?.file_path;
      if (!WRITE_TOOLS.has(use.name) || typeof filePath !== 'string' || !filePath) continue;
      const key = pathKey(filePath);
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push(filePath);
    }
  }
  return paths;
}

function globToRegExp(glob) {
  let src = '';
  const g = pathKey(glob);
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { src += '(?:[^/]*/)*'; i += 2; } else { src += '.*'; i += 1; }
    } else if (c === '*') {
      src += '[^/]*';
    } else {
      src += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${src}$`);
}

// Ruling 19: a path from the transcript or from state is used only when it is inside the project directory.
// A path with a ".." segment is refused outright; otherwise it is resolved against cwd and must lie strictly
// inside it (whole-segment comparison, so C:/repo2 is not inside C:/repo; case-insensitive on Windows). The same
// comparison is then repeated on real paths, so a symlink or junction inside cwd cannot point outside it.
const foldPath = (p) => {
  const s = p.replace(/\\/g, '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};

function insideCwd(filePath, cwd) {
  if (typeof filePath !== 'string' || !filePath || typeof cwd !== 'string' || !cwd) return null;
  if (filePath.split(/[\\/]+/).includes('..')) return null;
  const abs = resolvePath(cwd, filePath);
  const base = foldPath(resolvePath(cwd)).replace(/\/+$/, '');
  const folded = foldPath(abs);
  if (!folded.startsWith(`${base}/`)) return null;
  // The lexical check alone lets a symlink or junction inside cwd lead outside it, so repeat it on real paths.
  const realAbs = realPathOrAncestor(abs);
  const realBase = realPathOrAncestor(resolvePath(cwd));
  if (realAbs === null || realBase === null) return null;
  const realBaseKey = foldPath(realBase).replace(/\/+$/, '');
  if (!foldPath(realAbs).startsWith(`${realBaseKey}/`)) return null;
  return { abs, rel: folded.slice(base.length + 1) };
}

// Real path of p; when p does not exist, the real path of its nearest existing ancestor joined with the missing
// segments. Null when nothing exists up to the root or an existing entry cannot be resolved (e.g. a dangling link).
function realPathOrAncestor(p) {
  const missing = [];
  let current = p;
  for (;;) {
    let exists = true;
    try {
      lstatSync(current);
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return null;
      exists = false;
    }
    if (exists) {
      try {
        return joinPath(realpathSync.native(current), ...missing.reverse());
      } catch {
        return null;
      }
    }
    const parent = dirname(current);
    if (parent === current) return null;
    missing.push(basename(current));
    current = parent;
  }
}

export function resolveInCwd(filePath, cwd) {
  return insideCwd(filePath, cwd)?.abs ?? null;
}

export function matchesPlanGlobs(filePath, cwd, globs) {
  const inside = insideCwd(filePath, cwd);
  if (!inside) return false;
  const rel = pathKey(inside.rel);
  return globs.some((glob) => globToRegExp(glob).test(rel));
}

export function userFeedbackSince(entries, sinceIso) {
  const since = Date.parse(sinceIso);
  const exitPlanIds = new Set();
  const feedback = [];
  for (const entry of entries) {
    for (const use of toolUses(entry)) if (use.name === 'ExitPlanMode') exitPlanIds.add(use.id);
    if (entry?.type !== 'user' || !(Date.parse(entry.timestamp) > since)) continue;
    if (isUserPrompt(entry)) {
      const text = contentText(entry.message.content).trim();
      if (text) feedback.push(text);
      continue;
    }
    for (const b of blocks(entry)) {
      if (b?.type !== 'tool_result' || b.is_error !== true || !exitPlanIds.has(b.tool_use_id)) continue;
      const text = contentText(b.content);
      const at = text.indexOf(FEEDBACK_MARKER);
      if (at < 0) continue;
      const said = text.slice(at + FEEDBACK_MARKER.length).trim();
      if (said) feedback.push(said);
    }
  }
  return feedback;
}

// True when an assistant text block, non-blank and containing `text` (any text when omitted), comes after both the
// last genuine user prompt and the previous `toolName` call. The last `toolName` call is the current one (its
// PreToolUse hook is running, and it may already be the last entry) while it has no tool_result yet, so it is not a
// previous call. Blocks are read in order, also within one entry.
export function wroteSinceToolCall(entries, toolName, text = '') {
  const answered = new Set();
  for (const entry of entries) {
    if (entry?.type !== 'user') continue;
    for (const b of blocks(entry)) if (b?.type === 'tool_result') answered.add(b.tool_use_id);
  }
  let current = null;
  for (let i = entries.length - 1; i >= 0 && !current; i--) {
    current = toolUses(entries[i]).findLast((b) => b.name === toolName) ?? null;
  }
  if (current && answered.has(current.id)) current = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isUserPrompt(entry)) return false;
    if (entry?.type !== 'assistant') continue;
    for (const b of blocks(entry).toReversed()) {
      if (b?.type === 'tool_use' && b.name === toolName && b !== current) return false;
      if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim() && b.text.includes(text)) return true;
    }
  }
  return false;
}

export function lastNextStepBox(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const use = toolUses(entries[i]).findLast((b) => b.name === WRAP_UP);
    if (!use) continue;
    const input = use.input ?? {};
    const box = {};
    if (typeof input.ask === 'string' && input.ask) box.ask = input.ask;
    box.labels = (Array.isArray(input.actions) ? input.actions : [])
      .map((a) => a?.label)
      .filter((label) => typeof label === 'string' && label);
    return box;
  }
  return null;
}

export function contextExcerpt(entries, cap = 4000) {
  const parts = [];
  const prompt = lastUserPrompt(entries);
  const reply = lastAssistantText(entries);
  if (prompt) parts.push(`Last user request:\n${prompt}`);
  if (reply) parts.push(`Claude's last message:\n${reply}`);
  const text = parts.join('\n\n');
  if (text.length <= cap) return text;
  return text.slice(0, Math.max(0, cap - TRUNCATION_MARKER.length)) + TRUNCATION_MARKER;
}
