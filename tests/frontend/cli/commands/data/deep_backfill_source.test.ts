import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  commandCryptoDeepBackfill,
  commandEquityDeepBackfill,
} = require('../../../../../frontend/cli/commands/data/data_deep_backfill.ts');

async function capturePayload(run: () => Promise<number>): Promise<{ code: number; payload: Record<string, unknown> }> {
  const lines: string[] = [];
  const originalLog = console.log;
  console.log = (...values: unknown[]) => lines.push(values.map(String).join(' '));
  try {
    const code = await run();
    assert.equal(lines.length, 1);
    return { code, payload: JSON.parse(lines[0]!) as Record<string, unknown> };
  } finally {
    console.log = originalLog;
  }
}

test('crypto dry-run uses parsed config, source defaults, and no live ingest', async () => {
  const { code, payload } = await capturePayload(() => commandCryptoDeepBackfill(['--dry-run', '--json']));
  assert.equal(code, 0);
  assert.deepEqual(Object.keys(payload), [
    'ok', 'dry_run', 'symbols', 'symbol_list', 'timeframe', 'days', 'delay_ms',
    'estimated_api_calls', 'auto_rollup', 'message',
  ]);
  assert.equal(payload.ok, true);
  assert.equal(payload.dry_run, true);
  assert.equal(payload.timeframe, '1m');
  assert.equal(payload.days, 1825);
  assert.equal(payload.delay_ms, 0);
  assert.equal(payload.symbols, (payload.symbol_list as string[]).length);
  assert.deepEqual(payload.auto_rollup, ['5m', '15m', '30m', '1h', '4h', '1d', '1w', '1mo']);
  assert.match(String(payload.message), /crypto symbols over 1825 days/);
});

test('equity dry-run preserves provider limits, chunk delay, exclusions, and no-rollup option', async () => {
  const { code, payload } = await capturePayload(() => commandEquityDeepBackfill([
    '--dry-run', '--json', '--symbol', 'aapl', '--days', '129', '--chunk-delay-ms', '0', '--no-rollup',
  ]));
  assert.equal(code, 0);
  assert.equal(payload.ok, true);
  assert.equal(payload.dry_run, true);
  assert.equal(payload.provider, 'alpaca');
  assert.equal(payload.symbols, 1);
  assert.deepEqual(payload.symbol_list, ['AAPL']);
  assert.equal(payload.timeframe, '1m');
  assert.equal(payload.days, 129);
  assert.equal(payload.delay_ms, 0);
  assert.equal(payload.chunk_delay_ms, 0);
  assert.equal(payload.estimated_api_calls, 2);
  assert.equal(payload.auto_rollup, false);
});

test('an explicitly empty base timeframe is not replaced by the default', async () => {
  const { code, payload } = await capturePayload(() => commandCryptoDeepBackfill([
    '--dry-run', '--json', '--base-tf', '',
  ]));
  assert.equal(code, 0);
  assert.equal(payload.timeframe, '');
});

test('deep-backfill validation keeps source ordering and JSON error payloads', async () => {
  const shortWindow = await capturePayload(() => commandCryptoDeepBackfill(['--days', '5', '--dry-run', '--json']));
  assert.equal(shortWindow.code, 1);
  assert.equal(shortWindow.payload.error, 'crypto-deep-backfill requires --days > 5 (native intraday fetch); use plain ingest for short windows');

  const unsupported = await capturePayload(() => commandEquityDeepBackfill([
    '--symbol', 'VCB', '--days', '5', '--dry-run', '--json',
  ]));
  assert.equal(unsupported.code, 1);
  assert.equal(unsupported.payload.error, 'equity-deep-backfill requires --days > 5 (native intraday fetch); use plain ingest for short windows');
});
