const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// What: Direct TypeScript entrypoint import for the market data ingestion config loader.
// Does: Resolves backend/scripts/data_ops/ingest_market_data/index.ts and runtime paths/YAML helpers.
// Why: Node native TypeScript stripping does not resolve directory index.ts without the explicit file path.
const { loadConfig } = require('../../backend/scripts/data_ops/ingest_market_data/index.ts');
const { DEFAULT_DATA_SOURCES_CONFIG } = require('../../backend/services/runtime/paths.ts');
const { parseYamlRecursive } = require('../../backend/services/runtime/config_loader.ts');

const REPO_ROOT = path.resolve(__dirname, '../..');
const CONFIGS_DIR = path.join(REPO_ROOT, 'configs');

function walkFiles(dirPath) {
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

test('ingestion config loader prioritizes canonical configs/markets/data_sources.yaml', async () => {
  const expectedPath = path.join(CONFIGS_DIR, 'markets', 'data_sources.yaml');
  assert.equal(DEFAULT_DATA_SOURCES_CONFIG, expectedPath, 'DEFAULT_DATA_SOURCES_CONFIG must point to configs/markets/data_sources.yaml');
  assert.equal(fs.existsSync(expectedPath), true, 'configs/markets/data_sources.yaml must exist');
  assert.equal(fs.existsSync(path.join(CONFIGS_DIR, 'data_sources.yaml')), false, 'Duplicate configs/data_sources.yaml must not exist');

  const config = await loadConfig();
  assert.ok(config.equities, 'Equities section should exist');
  assert.ok(config.breadth, 'Breadth section should exist');
});

test('all core runtime config files exist and are non-empty', () => {
  const requiredConfigs = [
    'configs/system/indicator_manifest.yaml',
    'configs/system/tools.yaml',
    'configs/system/broker_capabilities.json',
    'configs/system/alerts.yaml',
    'configs/system/app_config.yaml',
    'configs/system/feature_flags.yaml',
    'configs/system/environment_manifest.json',
    'configs/trading/indicator_config.yaml',
    'configs/trading/research.yaml',
    'configs/trading/risk_management.yaml',
    'configs/trading/prop_firms.json',
    'configs/trading/feature_engineering.yaml',
    'configs/trading/strategies.yaml',
    'configs/markets/data_sources.yaml',
    'configs/markets/asset_mapping.yaml',
    'configs/asset_mapping.json',
    'configs/analysis/combined_assets.json',
    'configs/research/creators.yaml',
  ];

  for (const relPath of requiredConfigs) {
    const absPath = path.join(REPO_ROOT, relPath);
    assert.equal(fs.existsSync(absPath), true, `Required config missing: ${relPath}`);
    const stat = fs.statSync(absPath);
    assert.ok(stat.size > 0, `Required config must be non-empty: ${relPath}`);
  }
});

test('every entry in configs/trading/strategies.yaml registry.files exists on disk', () => {
  const strategiesPath = path.join(CONFIGS_DIR, 'trading', 'strategies.yaml');
  const lines = fs.readFileSync(strategiesPath, 'utf8').split(/\r?\n/);
  const [parsed] = parseYamlRecursive(lines);
  const files = parsed?.registry?.files;

  assert.ok(Array.isArray(files) && files.length > 0, 'registry.files must be a non-empty array');
  for (const relPath of files) {
    const absPath = path.join(REPO_ROOT, relPath);
    assert.equal(fs.existsSync(absPath), true, `Registered strategy file does not exist: ${relPath}`);
    assert.ok(fs.statSync(absPath).size > 0, `Registered strategy file must be non-empty: ${relPath}`);
  }
});

test('no empty 0-byte YAML files exist under configs/', () => {
  const allFiles = walkFiles(CONFIGS_DIR);
  const emptyYamlFiles = allFiles
    .filter((filePath) => /\.(ya?ml)$/i.test(filePath) && fs.statSync(filePath).size === 0)
    .map((filePath) => path.relative(REPO_ROOT, filePath));

  assert.deepEqual(emptyYamlFiles, [], `Found empty 0-byte YAML files under configs/: ${emptyYamlFiles.join(', ')}`);
});
