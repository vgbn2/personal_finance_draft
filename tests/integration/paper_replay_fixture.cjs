'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const [root, storageDir, mode] = process.argv.slice(2);
const now = '2026-10-08T10:00:00.000Z';
const restart = '2026-10-08T10:11:00.000Z';
const load = (...files) => {
  for (const file of files) {
    const candidate = path.join(root, file);
    if (fs.existsSync(candidate)) return require(candidate);
  }
  return require(path.join(root, files[0]));
};
const ledger = load('backend/execution/src/paper_ledger.js', 'backend/execution/src/polymarket/paper_ledger.ts');
const { appendLedgerEvents, initializeLedger, ledgerPaths, loadLedgerProjection, readLedger } = ledger;
const money = { now, startingBalance: 100 };

function verified(result) {
  assert.equal(result.ok, true, result.error);
  return result;
}

function state(asOf = now) {
  return {
    events: verified(readLedger(storageDir)).events,
    projection: verified(loadLedgerProjection(storageDir, 100, { asOf })).projection,
  };
}

async function replay() {
  const { runPolymarketPaperRun, checkAndCloseResolvedPositions } = load(
    'backend/execution/src/polymarket_paper.js',
    'backend/execution/src/polymarket/paper.ts',
  );
  const settlementAt = '2026-10-09T10:00:00.000Z';
  const NativeDate = Date;
  global.Date = class extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [settlementAt])); }
    static now() { return NativeDate.parse(settlementAt); }
  };
  const markets = ['yes-fill', 'too-expensive'].map((token_id) => ({
    id: token_id, question: token_id, data_as_of: now, tokens: [{ token_id, outcome: 'Yes' }],
  }));
  const entries = { 'yes-fill': [0.24, 0.26], 'too-expensive': [0.49, 0.51] };
  const result = verified(await runPolymarketPaperRun({
    storageDir, markets, now, virtualBalance: 100, maxPositionUsd: 10, maxEntryPrice: 0.30,
    cycleId: 'deterministic-entry', quantityStep: 1, env: {},
    fetchOrderBook: async (id) => {
      const [bid, ask] = entries[id];
      return { bids: [{ price: bid, size: 100 }], asks: [{ price: ask, size: 100 }] };
    },
  }));
  const opened = state();
  verified(appendLedgerEvents(storageDir, [{
    event_type: 'funding_fee', idempotency_key: 'funding', event_time: now, cash_delta: -0.5, fees: 0.5,
  }], money));
  const fixtureRequests = [];
  global.fetch = async (input) => {
    const url = new URL(input);
    fixtureRequests.push(url.searchParams.get('condition_id'));
    return Response.json([{ id: 'yes-fill', active: false, closed: true, resolution_price: 1 }]);
  };
  const settlement = verified(await checkAndCloseResolvedPositions(storageDir));
  return { dryRun: result.dry_run, fills: result.fills, skipped: result.skipped, opened,
    settlement, fixtureRequests, closed: state(settlementAt) };
}

function crashReplay() {
  const fill = {
    event_type: 'paper_fill', idempotency_key: 'same-order:buy:yes-fill', event_time: now,
    token_id: 'yes-fill', position: { token_id: 'yes-fill', shares: 40, avg_price: 0.25 },
    paper_fill: { token_id: 'yes-fill', side: 'buy', shares: 40, price: 0.25 },
    cash_delta: -10.5, fees: 0.5,
  };
  if (mode === 'normal' || mode === 'kill') verified(initializeLedger(storageDir, 100, money));
  const config = { ...money, now: mode === 'retry' ? restart : now };
  if (mode === 'kill') {
    Object.defineProperty(config, 'injectCrashAfterAppend', { get() {
      const fd = fs.openSync(ledgerPaths(storageDir).ledger, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      process.kill(process.pid, 'SIGKILL');
    } });
  }
  const result = appendLedgerEvents(storageDir, [fill], config);
  if (mode === 'early-retry') return result;
  const { accepted, duplicates, recovered_stale_lock } = verified(result);
  return { accepted: accepted.length, duplicates, recovered_stale_lock, ...state() };
}

function lookahead(futureChange) {
  const { calculateRollingFeatureFrame } = load('backend/research/analytics/indicators/indicators.ts', 'backend/research/analytics/indicators/indicators.ts');
  const { resolveModel } = load('backend/research/analytics/ML_models/models.ts', 'backend/research/analytics/ML_models/models.ts');
  const { runBacktest } = load('backend/research/backtest/backtest.ts', 'backend/research/backtest/backtest.ts');
  const model = 'cnn_window_v0';
  const bars = Array.from({ length: 52 }, (_, i) => {
    const close = 100 + i * 2 + (futureChange && i > 38 ? (i - 38) * 10 : 0);
    return {
      timestamp: new Date(Date.UTC(2026, 0, i + 1)).toISOString(), symbol: 'TEST', family: 'crypto',
      timeframe: '1d', open: close - 0.5, high: close + 1, low: close - 1, close, volume: 1000,
    };
  });
  const cutoff = bars[38].timestamp;
  const frame = calculateRollingFeatureFrame(bars, 22);
  const { features } = frame;
  const { trades } = runBacktest(frame, { engine: 'js', model, horizon: 1, threshold: 0.55, monteCarloRuns: 0 });
  assert.ok(Array.isArray(trades));
  return {
    cutoff, bars: bars.length, featureCount: features.length,
    signals: features.filter((row) => row.as_of <= cutoff).map((row) => ({
      at: row.as_of, ...resolveModel(model).predict(row),
    })),
    orders: trades.filter((trade) => trade.entry_time <= cutoff).map((trade) => ({
      at: trade.entry_time, entry: trade.entry, confidence: trade.confidence,
    })),
    crossingTrade: trades.find((trade) => trade.entry_time === cutoff && trade.exit_time > cutoff),
  };
}

(async () => {
  global.fetch = () => { throw new Error('Unexpected network call in paper replay fixture'); };
  const result = mode === 'parity' ? await replay()
    : mode === 'lookahead' ? [lookahead(false), lookahead(true)]
      : mode === 'inspect' ? { ...state(), snapshot: JSON.parse(fs.readFileSync(ledgerPaths(storageDir).snapshot, 'utf8')) }
      : crashReplay();
  process.stdout.write(JSON.stringify(result));
})().catch((error) => { console.error(error); process.exitCode = 1; });
