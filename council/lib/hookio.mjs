export function isCouncilChild(env = process.env) {
  return env.COUNCIL_CHILD === '1';
}

export async function readStdinJson(stream = process.stdin) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function emit(obj, out = process.stdout) {
  if (obj === null || obj === undefined) return;
  out.write(JSON.stringify(obj));
}

// Variables verified in findings V8.
export function pluginDirs(env = process.env) {
  for (const name of ['CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA']) {
    if (!env[name]) throw new Error(`${name} is not set`);
  }
  return { root: env.CLAUDE_PLUGIN_ROOT, data: env.CLAUDE_PLUGIN_DATA };
}
