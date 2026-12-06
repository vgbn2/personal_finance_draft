import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  buildEquityDeepBackfillPlan,
  commandCryptoDeepBackfill,
  estimateEquity5mApiCalls,
} = require('../../../../../frontend/cli/commands/data/data_deep_backfill.ts');
const {
  DEFAULT_HISTORY,
  hasFlag,
  numericOption,
  optionValue,
  printPayload,
  withLoadingAnimation,
} = require('../../../../../frontend/cli/lib/utils.ts');

test('equity deep-backfill plan filters supported US symbols and reports exclusions', () => {
  const plan = buildEquityDeepBackfillPlan({
    equities: {
      symbols: ['AAPL', 'VCB', 'BABA'],
      universe_matrix: {
        grid: {
          USA: { technology: ['MSFT'], indices: ['SPY'] },
          VN: { financials: ['VCB'] },
          UK: { energy: ['BP'] },
        },
      },
    },
  });
  assert.deepEqual(plan.symbols, ['AAPL', 'BABA', 'MSFT', 'SPY']);
  assert.deepEqual(plan.skipped_symbols.map((item: Record<string, any>) => item.symbol).sort(), ['BP', 'VCB']);
  assert.equal(plan.provider, 'alpaca');
  assert.equal(plan.timeframe, '5m');
  assert.equal(plan.configured_symbols, 6);
  assert.equal(plan.requested_symbol_found, true);
});

test('equity deep-backfill plan normalizes requested symbols and distinguishes absent symbols', () => {
  const config = { equities: { symbols: ['AAPL', 'VCB'] } };
  assert.deepEqual(buildEquityDeepBackfillPlan(config, { symbol: ' aapl ' }).symbols, ['AAPL']);
  assert.equal(buildEquityDeepBackfillPlan(config, { symbol: 'MISSING' }).requested_symbol_found, false);
});

test('equity 5m estimate uses the provider 10,000-bar chunk limit', () => {
  assert.equal(estimateEquity5mApiCalls(4, 128), 4);
  assert.equal(estimateEquity5mApiCalls(4, 129), 8);
  assert.equal(estimateEquity5mApiCalls(0, 1825), 0);
});

test('CLI utility options and machine payload preserve source behavior', async () => {
  assert.equal(optionValue(['--days', '30'], '--days'), '30');
  assert.equal(optionValue([], '--days', '1825'), '1825');
  assert.equal(numericOption(['--days', 'not-a-number'], '--days', 1825), 1825);
  assert.equal(numericOption(['--days', '0'], '--days', 1825), 0);
  assert.equal(hasFlag(['--dry-run'], '--dry-run'), true);
  assert.match(DEFAULT_HISTORY, /storage[\/]data[\/]cache$/);
  const lines: string[] = [];
  const originalLog = console.log;
  console.log = message => lines.push(String(message));
  try {
    printPayload({ ok: true }, ['--json']);
    assert.equal(await withLoadingAnimation('offline', async () => 7, ['--json']), 7);
  } finally {
    console.log = originalLog;
  }
  assert.equal(lines[0], '{\n  "ok": true\n}');
});

test('deep-backfill command emits dry-run plan via coordinator and fails visibly on unknown symbols', async () => {
  const lines: string[] = [];
  const originalLog = console.log;
  console.log = message => lines.push(String(message));
  try {
    assert.equal(await commandCryptoDeepBackfill(['--days', '1825', '--dry-run', '--json']), 0);
    assert.equal(await commandCryptoDeepBackfill(['--symbol', 'MISSING_SYMBOL', '--days', '1825', '--dry-run', '--json']), 1);
  } finally {
    console.log = originalLog;
  }
  assert.equal(lines.length, 2);
  const dryRunPayload = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(dryRunPayload.ok, true);
  assert.equal(dryRunPayload.dry_run, true);
  const errorPayload = JSON.parse(lines[1]!) as Record<string, unknown>;
  assert.equal(errorPayload.ok, false);
  assert.equal(typeof errorPayload.error, 'string');
  assert.match(errorPayload.error as string, /not found in crypto universe/);
});
