'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { normalizeAlpacaPosition } = require('../../../shared/lib/brokers/alpaca_env');

const {
  generateOrderSignature,
  parseOrderSignature,
  saveSubPositionsLedger,
  loadAccountLedger,
  beginPendingOrder,
  attachPendingOrder,
  applyPendingOrderReceipt,
  reconcilePositions
} = require('../../../shared/lib/runtime/sub_positions_ledger');

const getTempLedgerPath = () => path.join(os.tmpdir(), `test_sub_positions_${Date.now()}_${Math.random().toString(36).slice(2)}.json`);
const accountNamespace = 'alpaca:paper:ledger-test-account';
const alpacaPositionsFixture = JSON.parse(fs.readFileSync(
  path.join(__dirname, '../../fixtures/alpaca_positions_pending_exit.json'),
  'utf8'
));

function applyConfirmedReceipt(filePath, clientOrderId, side, symbol, quantity, strategyId, filledAvgPrice) {
  const order = {
    accountNamespace,
    clientOrderId,
    instrumentId: symbol,
    side,
    quantity,
    allocations: [{ strategyId, quantity }],
    providerPaper: true,
    source: 'bot',
  };
  beginPendingOrder(order, filePath);
  attachPendingOrder(clientOrderId, `order-${clientOrderId}`, filePath, accountNamespace);
  return applyPendingOrderReceipt(clientOrderId, {
    accountNamespace,
    orderId: `order-${clientOrderId}`,
    symbol,
    side,
    quantity,
    filledQty: quantity,
    filledAvgPrice,
    status: 'filled',
  }, filePath, accountNamespace);
}

test('generateOrderSignature and parseOrderSignature roundtrip bot signatures', () => {
  const ts = 1756148200000;
  const sig = generateOrderSignature({
    strategyId: 'trend_follow',
    timeframe: '5m',
    confidence: 0.85,
    source: 'bot',
    symbol: 'AAPL',
    timestamp: ts
  });

  assert.match(sig, /^strat_trend_follow_5m_1756148200000_[a-f0-9]{6}$/);

  const parsed = parseOrderSignature(sig);
  assert.equal(parsed.source, 'bot');
  assert.equal(parsed.strategy_id, 'trend_follow');
  assert.equal(parsed.timeframe, '5m');
  assert.equal(parsed.timestamp, ts);
  assert.equal(parsed.submitted_at, new Date(ts).toISOString());
});

test('generateOrderSignature and parseOrderSignature roundtrip manual signatures', () => {
  const ts = 1756148200000;
  const sig = generateOrderSignature({
    source: 'manual',
    symbol: 'TSLA',
    timestamp: ts
  });

  assert.match(sig, /^manual_cli_TSLA_1756148200000_[a-f0-9]{6}$/);

  const parsed = parseOrderSignature(sig);
  assert.equal(parsed.source, 'manual');
  assert.equal(parsed.strategy_id, 'manual');
  assert.equal(parsed.symbol, 'TSLA');
  assert.equal(parsed.timestamp, ts);
  assert.equal(parsed.submitted_at, new Date(ts).toISOString());
});

test('parseOrderSignature safely handles symbols with underscores and malformed input', () => {
  const ts = 1756148200000;
  const sig = `manual_cli_BTC_USDT_${ts}_abcdef`;
  const parsed = parseOrderSignature(sig);
  assert.equal(parsed.source, 'manual');
  assert.equal(parsed.symbol, 'BTC_USDT');
  assert.equal(parsed.timestamp, ts);

  assert.equal(parseOrderSignature(null), null);
  assert.equal(parseOrderSignature(''), null);
  assert.equal(parseOrderSignature('invalid_sig_format'), null);
  assert.equal(parseOrderSignature('manual_cli_AAPL_notanumber_abcdef').timestamp, null);
  assert.equal(parseOrderSignature('manual_cli_AAPL_notanumber_abcdef').submitted_at, null);
});

test('recordSubPositionEntry records new entries and saves atomically with lock', () => {
  const tempPath = getTempLedgerPath();
  try {
    const receipt = applyConfirmedReceipt(tempPath, 'entry-123', 'buy', 'AAPL', 10, 'rsi_reversal', 150);
    assert.equal(receipt.client_id, 'entry-123');
    assert.equal(receipt.filled_qty, 10);
    assert.equal(receipt.allocations[0].filled_qty, 10);

    const ledger = loadAccountLedger(tempPath, accountNamespace);
    assert.equal(ledger.positions.AAPL.length, 1);
    assert.equal(ledger.positions.AAPL[0].quantity, 10);
    assert.equal(ledger.positions.AAPL[0].strategy_id, 'rsi_reversal');
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    if (fs.existsSync(`${tempPath}.lock`)) fs.unlinkSync(`${tempPath}.lock`);
  }
});

test('recordSubPositionExit performs partial and full exits with history logging', () => {
  const tempPath = getTempLedgerPath();
  try {
    applyConfirmedReceipt(tempPath, 'entry-msft', 'buy', 'MSFT', 20, 'macd_cross', 300);
    const partialReceipt = applyConfirmedReceipt(tempPath, 'exit-msft-partial', 'sell', 'MSFT', 8, 'macd_cross', 310);
    assert.equal(partialReceipt.filled_qty, 8);
    assert.equal(partialReceipt.status, 'filled');

    let ledger = loadAccountLedger(tempPath, accountNamespace);
    assert.equal(ledger.positions.MSFT[0].quantity, 12);
    assert.equal(ledger.history.length, 1);
    assert.equal(ledger.history[0].status, 'partially_closed');

    const finalReceipt = applyConfirmedReceipt(tempPath, 'exit-msft-final', 'sell', 'MSFT', 12, 'macd_cross', 320);
    assert.equal(finalReceipt.filled_qty, 12);
    assert.equal(finalReceipt.allocations[0].filled_qty, 12);

    ledger = loadAccountLedger(tempPath, accountNamespace);
    assert.equal(ledger.positions.MSFT, undefined);
    assert.equal(ledger.history.length, 2);
    assert.equal(ledger.history[1].status, 'closed');
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    if (fs.existsSync(`${tempPath}.lock`)) fs.unlinkSync(`${tempPath}.lock`);
  }
});

test('reconcilePositions attributes bot allocations and auto-computes manual residual', () => {
  const tempPath = getTempLedgerPath();
  try {
    const receipt = applyConfirmedReceipt(tempPath, 'entry-nvda', 'buy', 'NVDA', 15, 'momentum_v1', 100);
    assert.equal(receipt.filled_qty, 15);

    // Broker has 25 total shares (15 bot + 10 manual residual)
    const brokerPositions = [{
      symbol: 'NVDA',
      quantity: 25,
      averagePrice: 105,
      marketValue: 2750, // $110 / share
      unrealizedPl: 125
    }];

    const reconciled = reconcilePositions(brokerPositions, tempPath, accountNamespace);
    assert.equal(reconciled.length, 1);
    assert.equal(reconciled[0].quantity, 25);
    assert.equal(reconciled[0].subPositions.length, 2);

    const manualSub = reconciled[0].subPositions.find(s => s.source === 'manual');
    const botSub = reconciled[0].subPositions.find(s => s.source === 'bot');

    assert.ok(manualSub, 'Residual manual position should exist');
    assert.equal(manualSub.quantity, 10);
    assert.equal(manualSub.strategy_id, 'manual');

    assert.ok(botSub, 'Bot position should exist');
    assert.equal(botSub.quantity, 15);
    assert.equal(botSub.strategy_id, 'momentum_v1');
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    if (fs.existsSync(`${tempPath}.lock`)) fs.unlinkSync(`${tempPath}.lock`);
  }
});

test('reconcilePositions preserves broker qty_available or falls back to gross quantity', () => {
  const brokerPositions = alpacaPositionsFixture.positions.map((position) => normalizeAlpacaPosition(position));
  const tempPath = getTempLedgerPath();
  try {
    const reconciled = reconcilePositions(brokerPositions, tempPath, accountNamespace);
    assert.equal(reconciled.length, 2);
    assert.equal(reconciled[0].symbol, 'AAPL');
    assert.equal(reconciled[0].quantity, 30.182);
    assert.equal(reconciled[0].qty_available, 0);
    assert.equal(reconciled[1].symbol, 'MSFT');
    assert.equal(reconciled[1].quantity, 15);
    assert.equal(reconciled[1].qty_available, 15, 'missing qty_available must fall back to quantity');
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    if (fs.existsSync(`${tempPath}.lock`)) fs.unlinkSync(`${tempPath}.lock`);
  }
});
