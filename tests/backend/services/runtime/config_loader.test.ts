const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadMarketConfig, parseYamlList, parseYamlRecursive } = require('../../../../backend/services/runtime/config_loader.ts');

test('source YAML parser preserves nested objects, block/inline lists, scalar types, and colons', async () => {
  assert.deepEqual(parseYamlList('["a", b, , c]'), ['a', 'b', 'c']);
  const [parsed] = parseYamlRecursive([
    'outer:', '  enabled: true', '  number: 12', '  ratio: 1.5', '  endpoint: https://example.invalid/a:b',
    '  inline: [one, "two"]', '  block:', '    - first', '    - "second"', 'ignored: false',
  ]);
  assert.deepEqual(parsed, {
    outer: {
      enabled: true,
      number: 12,
      ratio: 1.5,
      endpoint: 'https://example.invalid/a:b',
      inline: ['one', 'two'],
      block: ['first', 'second'],
    },
    ignored: false,
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-loader-'));
  try {
    const file = path.join(dir, 'config.yaml');
    fs.writeFileSync(file, 'sources:\n  equities:\n    enabled: true\nquality:\n  minimum: 2\n');
    const config = await loadMarketConfig(file);
    assert.deepEqual(config.equities, { enabled: true });
    assert.deepEqual(config.crypto, { enabled: false, providers: [], symbols: [], timeframes: [] });
    assert.deepEqual(config.quality, { minimum: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
