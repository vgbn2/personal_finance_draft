const assert = require('node:assert/strict');
const test = require('node:test');
const {
  EXCHANGE_SESSIONS,
  NYSE_CLOSE_MINUTES,
  NYSE_OPEN_MINUTES,
  filterEquitySessionGaps,
  getExchangeSession,
  guardEquitySessionBars,
} = require('../../../../../backend/data/ingestion/validation/equity_session.ts');

function etBar(hour: number, minute: number, date = '2026-06-13') {
  return { timestamp: `${date}T${String(hour + 4).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`, close: 100 };
}

test('keeps NYSE regular-session bars and drops pre/post-market boundaries', () => {
  const bars = [etBar(9, 30), etBar(12, 0), etBar(15, 55), etBar(9, 29), etBar(16, 0)];
  assert.deepEqual(filterEquitySessionGaps(bars), bars.slice(0, 3));
});

test('does not filter gaps within a session and uses New York DST rules', () => {
  const spaced = [etBar(9, 30), etBar(9, 35), etBar(10, 0), etBar(12, 30)];
  assert.equal(filterEquitySessionGaps(spaced).length, 4);
  const winter = [
    { timestamp: '2026-01-13T13:30:00.000Z' },
    { timestamp: '2026-01-13T14:30:00.000Z' },
    { timestamp: '2026-01-13T20:55:00.000Z' },
    { timestamp: '2026-01-13T21:00:00.000Z' },
  ];
  assert.deepEqual(filterEquitySessionGaps(winter), winter.slice(1, 3));
});

test('allows bars across session dates without imposing timestamp-spacing rules', () => {
  const bars = [etBar(15, 55, '2026-06-12'), etBar(9, 30, '2026-06-13')];
  assert.deepEqual(filterEquitySessionGaps(bars), bars);
});

test('preserves source invalid and empty inputs behavior', () => {
  assert.deepEqual(filterEquitySessionGaps([]), []);
  assert.equal(filterEquitySessionGaps(null), null);
  assert.deepEqual(filterEquitySessionGaps([{ timestamp: 'not-a-date' }, {}]), []);
});

test('guards only equity/index sub-daily records and retains missing timestamps', () => {
  const out = guardEquitySessionBars([
    { family: 'equities', timeframe: '5m', timestamp: etBar(4, 0).timestamp },
    { family: 'equities', timeframe: '5m', timestamp: etBar(12, 0).timestamp },
    { family: 'indices', timeframe: '15m', timestamp: etBar(17, 0).timestamp },
    { family: 'crypto', timeframe: '5m', timestamp: etBar(4, 0).timestamp },
    { family: 'fx', timeframe: '1h', timestamp: etBar(2, 0).timestamp },
    { family: 'commodities', timeframe: '30m', timestamp: etBar(3, 0).timestamp },
    { family: 'equities', timeframe: '1d', timestamp: etBar(4, 0).timestamp },
    { family: 'equities', timeframe: '5m' },
  ]);
  assert.equal(out.dropped, 2);
  assert.equal(out.records.length, 6);
  assert.ok(out.records.some((record: Record<string, any>) => record.family === 'crypto'));
  assert.ok(out.records.some((record: Record<string, any>) => record.family === 'equities' && record.timeframe === '1d'));
  assert.ok(out.records.some((record: Record<string, any>) => record.family === 'equities' && !record.timestamp));
});

test('exports canonical NYSE minutes and known exchange sessions', () => {
  assert.equal(NYSE_OPEN_MINUTES, 570);
  assert.equal(NYSE_CLOSE_MINUTES, 960);
  assert.deepEqual(getExchangeSession('SGX'), EXCHANGE_SESSIONS.SGX);
  assert.deepEqual(getExchangeSession('unknown'), EXCHANGE_SESSIONS.NYSE);
});
