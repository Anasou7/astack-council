import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function fail(msg) {
  throw new Error(`council config: ${msg}`);
}

export function loadConfig(pluginRoot) {
  const file = join(pluginRoot, 'config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(config.members) || config.members.length === 0) fail('members must be a non-empty array');
  config.members.forEach((m, i) => {
    for (const key of ['id', 'displayName', 'command', 'model']) {
      if (typeof m?.[key] !== 'string' || m[key] === '') fail(`members[${i}].${key} must be a non-empty string`);
    }
    if (m.effort !== undefined && typeof m.effort !== 'string') fail(`members[${i}].effort must be a string`);
  });
  for (const key of ['perCallTimeoutMs', 'digestCap']) {
    if (!Number.isFinite(config[key]) || config[key] <= 0) fail(`${key} must be a positive number`);
  }
  if (!Array.isArray(config.planGlobs) || !config.planGlobs.every((g) => typeof g === 'string')) {
    fail('planGlobs must be an array of strings');
  }
  return config;
}
