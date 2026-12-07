const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchFredHistory, fetchFredLatest } = require('../../../../../backend/data/providers/macro_economics/macro.ts');

test('FRED latest maps observations and requests descending single result', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.FRED_API_KEY;
  let request: URL | undefined;
  process.env.FRED_API_KEY = 'offline-fixture';
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify({ observations: [{ date: '2026-05-01', value: '2.5', realtime_start: '2026-05-02' }] }), { status: 200 });
  };
  try {
    assert.deepEqual(await fetchFredLatest('CPI'), {
      provider: 'fred', series_id: 'CPI', timestamp: '2026-05-01T00:00:00.000Z', value: 2.5, source: 'fred',
      available_at: '2026-05-02T00:00:00.000Z', released_at: '2026-05-02T00:00:00.000Z',
    });
    assert.equal(request?.searchParams.get('sort_order'), 'desc');
    assert.equal(request?.searchParams.get('limit'), '1');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.FRED_API_KEY;
    else process.env.FRED_API_KEY = originalKey;
  }
});

test('FRED history maps observations and requires a key', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.FRED_API_KEY;
  process.env.FRED_API_KEY = 'offline-fixture';
  globalThis.fetch = async () => new Response(JSON.stringify({ observations: [
    { date: '2026-05-01', value: '2.5' }, { date: '2026-05-08', value: '2.75' },
  ] }), { status: 200 });
  try {
    const rows = await fetchFredHistory('GDP', 30);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.timestamp, '2026-05-01T00:00:00.000Z');
    assert.equal(rows[1]?.value, 2.75);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.FRED_API_KEY;
    else process.env.FRED_API_KEY = originalKey;
  }
});
