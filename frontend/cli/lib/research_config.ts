const fs = require('node:fs');
const path = require('node:path');
const { parseYamlRecursive } = require('../../../backend/services/runtime/config_loader.ts');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const RESEARCH_CONFIG_PATH = path.join(REPO_ROOT, 'configs', 'trading', 'research.yaml');

function coerceNumbers(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(coerceNumbers);
  if (obj === null || typeof obj !== 'object') {
    if (typeof obj === 'string' && obj !== '' && !Number.isNaN(Number(obj))) return Number(obj);
    return obj;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = coerceNumbers(v);
  }
  return out;
}

function loadResearchConfig(): Record<string, unknown> {
  try {
    if (!fs.existsSync(RESEARCH_CONFIG_PATH)) {
      return {};
    }
    const lines = fs.readFileSync(RESEARCH_CONFIG_PATH, 'utf8').split(/\r?\n/);
    const [config] = parseYamlRecursive(lines);
    return (coerceNumbers(config) || {}) as Record<string, unknown>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[WARN] Failed to load research config: ${msg}`);
    return {};
  }
}

module.exports = {
  loadResearchConfig,
};
