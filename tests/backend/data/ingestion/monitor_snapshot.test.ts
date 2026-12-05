const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveConfiguredMarketUniverse } = require('../../../../backend/data/ingestion/symbols/configured_universe.ts');
const { buildMarketMonitorSnapshot } = require('../../../../backend/data/ingestion/streaming/monitor_snapshot.ts');
const { writeTsIndex } = require('../../../../backend/research/contracts/analysis/validation.ts');

type AnyRecord = Record<string, any>;

function record(instrument: AnyRecord | undefined, timestamp: string, close: number, provider: string) {
  return {
    record: {
      symbol: instrument!.symbol, family: instrument!.family, timeframe: instrument!.base_timeframe!, timestamp,
      close, open: close, high: close, low: close, volume: 1, provider,
    },
    timestamp,
    recordCount: 12,
    sourceMode: 'canonical' as const,
  };
}

test('configured universe deduplicates exact identities and reports unsupported/non-price entries', () => {
  const config = {
    crypto: { enabled: true, symbols: ['btcusdt', 'BTCUSDT'] },
    equities: { enabled: true, symbols: ['SPX', 'VCB'], universe_matrix: { grid: { USA: { indices: ['SPX'], malformed: ['../unsafe'] }, VN: { financials: ['VCB'] } } } },
    indices: { enabled: true, symbols: ['SPX'] }, commodities: { enabled: true, symbols: ['NO_PROVIDER_MAPPING'] },
    fx: { enabled: false, symbols: ['EURUSD'] }, pmi: { enabled: true, series: ['manufacturing', 'services'] },
    weather: { enabled: true, locations: ['north', 'south'], metrics: ['temp', 'rain'] },
  };
  const universe = resolveConfiguredMarketUniverse(config);
  assert.deepEqual(universe.instruments.map((item: AnyRecord) => item.instrument_id), ['crypto:BTCUSDT', 'equities:SPX', 'indices:SPX']);
  assert.equal(universe.counts.price_bearing_total, 3); assert.equal(universe.counts.configured_price_bearing_total, 6);
  assert.equal(universe.counts.excluded_price_bearing_total, 3); assert.equal(universe.counts.not_price_bearing_total, 6);
  assert.ok(universe.exclusions.some((item: AnyRecord) => item.reason === 'unsafe_or_malformed_symbol'));
  assert.ok(universe.exclusions.some((item: AnyRecord) => item.reason === 'unsupported_writer_market'));
  assert.ok(universe.exclusions.some((item: AnyRecord) => item.reason === 'missing_provider_symbol_mapping'));
});

test('configured equity parsing preserves invalid ordering and market conflicts', () => {
  const universe = resolveConfiguredMarketUniverse({ equities: { enabled: true, symbols: ['aapl', '../flat-invalid', 'AAPL'], universe_matrix: { grid: { USA: { technology: ['AAPL', '../grid-invalid'] }, VN: { technology: ['AAPL'] } } } } });
  assert.deepEqual(universe.instruments, []);
  assert.deepEqual(universe.exclusions.map(({ symbol, reason, detail }: AnyRecord) => ({ symbol, reason, detail })), [
    { symbol: '../flat-invalid', reason: 'unsafe_or_malformed_symbol', detail: undefined },
    { symbol: '../grid-invalid', reason: 'unsafe_or_malformed_symbol', detail: undefined },
    { symbol: 'AAPL', reason: 'ambiguous_market_configuration', detail: 'symbol is assigned to multiple markets: USA,VN' },
  ]);
  assert.equal(universe.counts.configured_price_bearing_total, 3); assert.equal(universe.counts.excluded_price_bearing_total, 3);
});

test('snapshot keeps freshness, provider, update, and schedule states independent', () => {
  const now = Date.parse('2026-07-04T14:00:00.000Z');
  const config = { crypto: { enabled: true, symbols: ['BTCUSDT'] }, equities: { enabled: true, symbols: ['AAPL'], universe_matrix: { grid: { USA: { technology: ['AAPL'] } } } } };
  const universe = resolveConfiguredMarketUniverse(config); const byId = new Map<string, AnyRecord>(universe.instruments.map((item: AnyRecord) => [item.instrument_id, item]));
  const latest = new Map([
    ['BTCUSDT', record(byId.get('crypto:BTCUSDT'), new Date(now - 30 * 60 * 1000).toISOString(), 64000, 'binance')],
    ['AAPL', record(byId.get('equities:AAPL'), new Date(now - 100 * 60 * 60 * 1000).toISOString(), 210, 'alpaca')],
  ]);
  const snapshot = buildMarketMonitorSnapshot(config, { tsDir: '/unused/injected-reader', nowMs: now, clockMs: () => now,
    latestReader: (_dir: string, symbol: string) => latest.get(symbol) ?? null, providerStates: { binance: 'reachable', alpaca: 'degraded' },
    updateStates: { 'equities:AAPL': { state: 'running', last_update_attempt_at: '2026-07-04T13:59:00.000Z' } } });
  const btc = snapshot.rows.find((row: AnyRecord) => row.instrument_id === 'crypto:BTCUSDT')!;
  const aapl = snapshot.rows.find((row: AnyRecord) => row.instrument_id === 'equities:AAPL')!;
  assert.equal(btc.freshness_state, 'fresh'); assert.equal(btc.market_state, 'open'); assert.equal(btc.expected_next_at, '2026-07-04T13:31:00.000Z');
  assert.equal(aapl.freshness_state, 'stale'); assert.equal(aapl.update_state, 'running'); assert.equal(aapl.provider_state, 'degraded');
  assert.equal(aapl.market_state, 'closed'); assert.equal(aapl.schedule_basis, 'nyse_regular_weekdays_no_holiday_calendar'); assert.equal(aapl.expected_next_at, null);
  assert.deepEqual(snapshot.counts.freshness, { fresh: 1, delayed: 0, stale: 1, missing: 0, invalid: 0 });
  assert.equal((Object.values(snapshot.counts.freshness) as number[]).reduce((sum, count) => sum + count, 0), snapshot.counts.price_bearing_total);
});

test('snapshot isolates missing, corrupt, future, and malformed status states', () => {
  const now = Date.parse('2026-07-05T00:00:00.000Z'); const symbols = ['MISSUSDT', 'CORRUPTUSDT', 'FUTUREUSDT', 'IDENTITYUSDT'];
  const config = { crypto: { enabled: true, symbols } }; const universe = resolveConfiguredMarketUniverse(config);
  const bySymbol = new Map<string, AnyRecord>(universe.instruments.map((item: AnyRecord) => [item.symbol, item]));
  const snapshot = buildMarketMonitorSnapshot(config, { tsDir: '/unused/injected-reader', nowMs: now, clockMs: () => now,
    latestReader: (_dir: string, symbol: string) => {
      if (symbol === 'MISSUSDT') return null;
      if (symbol === 'CORRUPTUSDT') throw Object.assign(new Error('secret path must not leak'), { reason: 'checksum_mismatch' });
      if (symbol === 'FUTUREUSDT') return record(bySymbol.get(symbol), new Date(now + 10 * 60 * 1000).toISOString(), 1, 'binance');
      const latest = record(bySymbol.get(symbol), new Date(now - 1000).toISOString(), 1, 'binance'); latest.record.family = 'equities'; return latest;
    },
    providerStates: { binance: 'definitely_online' }, updateStates: { 'crypto:MISSUSDT': { state: 'surprise', last_update_error: 'token=secret' } } });
  assert.equal(snapshot.counts.freshness.missing, 1); assert.equal(snapshot.counts.freshness.invalid, 3);
  assert.ok(snapshot.rows.every((row: AnyRecord) => row.provider_state === 'unknown'));
  assert.equal(snapshot.rows.find((row: AnyRecord) => row.symbol === 'MISSUSDT')!.update_state, 'failed');
  assert.equal(snapshot.rows.find((row: AnyRecord) => row.symbol === 'MISSUSDT')!.last_update_error, 'invalid_update_state');
  assert.equal(snapshot.rows.find((row: AnyRecord) => row.symbol === 'CORRUPTUSDT')!.last_update_error, 'checksum_mismatch');
  assert.ok(!JSON.stringify(snapshot).includes('secret path')); assert.ok(!JSON.stringify(snapshot).includes('token=secret'));
});

test('snapshot reads the verified canonical tail and reports its exact count without mutation', () => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-monitor-snapshot-')); const now = Date.parse('2026-07-05T00:02:00.000Z');
  const config = { crypto: { enabled: true, symbols: ['BTCUSDT'] } };
  const sources = [
    { symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1m', timestamp: '2026-07-05T00:00:00.000Z', open: 100, high: 101, low: 99, close: 100, volume: 1 },
    { symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1m', timestamp: '2026-07-05T00:01:00.000Z', open: 100, high: 102, low: 100, close: 101, volume: 2 },
  ];
  try {
    writeTsIndex(tsDir, { sources }); const binPath = path.join(tsDir, 'BTCUSDT_1m.bin'); const before = fs.statSync(binPath);
    const snapshot = buildMarketMonitorSnapshot(config, { tsDir, nowMs: now, clockMs: () => now }); const after = fs.statSync(binPath);
    assert.equal(snapshot.rows[0]!.value, 101); assert.equal(snapshot.rows[0]!.record_count, 2);
    assert.equal(snapshot.rows[0]!.source_mode, 'canonical'); assert.equal(snapshot.rows[0]!.freshness_state, 'fresh');
    assert.equal(after.size, before.size); assert.equal(after.mtimeMs, before.mtimeMs);
  } finally { fs.rmSync(tsDir, { recursive: true, force: true }); }
});

// Source registration deferred: “backfill writer and monitor resolve the same supported configured universe” imports
// buildJobUniverse from frontend/cli-tui/commands/data/backfill_daemon.ts; the target CLI module has no TS implementation.
