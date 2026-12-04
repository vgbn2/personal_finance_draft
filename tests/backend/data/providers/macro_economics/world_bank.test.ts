const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchWorldBankHistory, fetchWorldBankLatest } = require('../../../../../backend/data/providers/macro_economics/world_bank.ts');

test('World Bank latest maps the first non-null observation and keeps request defaults', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify([null, [{ date: '2025', value: null }, { date: '2024', value: '1.75' }]]), { status: 200 });
  };
  try {
    assert.deepEqual(await fetchWorldBankLatest('US', 'GDP.TEST'), {
      provider: 'world_bank', country: 'US', indicator: 'GDP.TEST', timestamp: '2024-01-01T00:00:00.000Z', value: 1.75, source: 'worldbank',
    });
    assert.equal(request?.searchParams.get('format'), 'json');
    assert.equal(request?.searchParams.get('per_page'), '60');
  } finally { globalThis.fetch = originalFetch; }
});

test('World Bank history maps annual and monthly dates and drops null values', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify([null, [
      { date: '2025', value: '1.5' }, { date: '2024', value: null }, { date: '2023M12', value: '1.25' },
    ]]), { status: 200 });
  };
  try {
    const rows = await fetchWorldBankHistory('US', 'NY.GDP.MKTP.KD.ZG', 3650);
    assert.deepEqual(rows.map(({ timestamp, value, source }: Record<string, any>) => ({ timestamp, value, source })), [
      { timestamp: '2025-01-01T00:00:00.000Z', value: 1.5, source: 'worldbank' },
      { timestamp: '2023-12-01T00:00:00.000Z', value: 1.25, source: 'worldbank' },
    ]);
    assert.match(request?.searchParams.get('date') ?? '', /^\d{4}:\d{4}$/);
  } finally { globalThis.fetch = originalFetch; }
});
