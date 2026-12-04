const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchNasaPowerWeather, WEATHER_LOCATION_COORDS } = require('../../../../../backend/data/providers/general_providers/weather.ts');

test('NASA POWER selects the newest usable T2M date and maps actual JSON measurements and request coordinates', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify({ properties: { parameter: {
      T2M: { '20260501': '-999', '20260502': '21.5' },
      T2M_MAX: { '20260502': '28' },
      T2M_MIN: { '20260502': '14' },
      PRECTOTCORR: { '20260502': '0' },
      WS10M: { '20260502': '3.2' },
      ALLSKY_SFC_SW_DWN: { '20260502': '-999' },
    } } }), { status: 200 });
  };
  try {
    const record = await fetchNasaPowerWeather('us_gulf');
    assert.deepEqual(record, {
      family: 'weather', provider: 'nasa_power', location: 'us_gulf', timestamp: '2026-05-02T00:00:00.000Z',
      temperature: 21.5, temperature_max: 28, temperature_min: 14, precipitation: 0, wind_speed: 3.2,
      solar_radiation: null, source: 'nasa_power', source_url: request?.toString(),
    });
    assert.deepEqual(WEATHER_LOCATION_COORDS.us_gulf, { latitude: 29.7604, longitude: -95.3698 });
    assert.equal(request?.searchParams.get('latitude'), '29.7604');
    assert.equal(request?.searchParams.get('longitude'), '-95.3698');
    assert.equal(request?.searchParams.get('parameters'), 'T2M,T2M_MAX,T2M_MIN,PRECTOTCORR,WS10M,ALLSKY_SFC_SW_DWN');
    assert.equal(request?.searchParams.get('community'), 'ag');
    assert.equal(request?.searchParams.get('format'), 'JSON');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('NASA POWER rejects unknown locations and payloads without a usable T2M date', async () => {
  await assert.rejects(fetchNasaPowerWeather('unknown'), /No NASA POWER coordinates configured for unknown/);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ properties: { parameter: { T2M: { '20260502': '-999' } } } }), { status: 200 });
  try {
    await assert.rejects(fetchNasaPowerWeather('us_midwest'), /NASA POWER returned no usable daily weather for us_midwest/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
