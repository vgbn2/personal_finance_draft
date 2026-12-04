const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchAlternativeMeFearGreed } = require('../../../../../backend/data/providers/social_media/alternative_me.ts');

test('Alternative.me maps the first fear-and-greed record', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify({ data: [{ value: '23', value_classification: 'Extreme Fear', timestamp: '1777593600' }] }), { status: 200 });
  };
  try {
    assert.deepEqual(await fetchAlternativeMeFearGreed(), {
      family: 'sentiment', provider: 'alternative_me', symbol: 'fear_and_greed', metric: 'fear_and_greed',
      value: 23, classification: 'Extreme Fear', timestamp: '2026-05-01T00:00:00.000Z',
    });
    assert.equal(request?.searchParams.get('limit'), '1');
  } finally { globalThis.fetch = originalFetch; }
});
