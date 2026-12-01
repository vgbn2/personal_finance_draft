'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ledger = require('../../../shared/lib/runtime/sub_positions_ledger');
const { recordAlpacaEntry } = require('../../../shared/lib/runtime/alpaca_bot_cycle');
const { executeOrderForTrade } = require('../../../frontend/cli-tui/commands/strategies/strategy');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpaca-order-entry-'));
  const state = { config: {}, positions: [], entryIntents: [], cycleHistory: [] };
  const stateStore = {
    LOCK_PATH: path.join(dir, 'bot.lock'),
    loadState: () => structuredClone(state),
    saveState: (next) => Object.assign(state, structuredClone(next)),
  };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'ledger.json'), state, stateStore, namespace: 'alpaca:paper:fixture-account' };
}

function order(clientOrderId, quantity = 0.006) {
  return {
    accountNamespace: 'alpaca:paper:fixture-account',
    clientOrderId,
    instrumentId: 'SPY',
    side: 'buy',
    quantity,
    allocations: [{ strategyId: 'alpha', quantity }],
    providerPaper: true,
  };
}

function receipt(input, orderId, filledQty, filledAvgPrice, status = 'filled') {
  return {
    accountNamespace: input.accountNamespace,
    orderId,
    symbol: 'SPY',
    side: input.side,
    quantity: input.quantity,
    filledQty,
    filledAvgPrice,
    status,
  };
}

function apply(file, input, orderId, filledQty, filledAvgPrice, status = 'filled') {
  ledger.beginPendingOrder(input, file);
  ledger.attachPendingOrder(input.clientOrderId, orderId, file, input.accountNamespace);
  ledger.applyPendingOrderReceipt(input.clientOrderId, receipt(input, orderId, filledQty, filledAvgPrice, status), file, input.accountNamespace);
}

function update(file, input, orderId, filledQty, filledAvgPrice, status = 'filled') {
  ledger.applyPendingOrderReceipt(input.clientOrderId, receipt(input, orderId, filledQty, filledAvgPrice, status), file, input.accountNamespace);
}

function record(f, orderReceipt) {
  return recordAlpacaEntry({
    symbol: 'SPY',
    qty: 0.006,
    strategy: { name: 'alpha', risk: {} },
    requestedPrice: 5,
    live: false,
    orderReceipt,
  }, {
    paperProvider: true,
    ledgerPath: f.file,
    stateStore: f.stateStore,
    acquireLock: () => true,
    releaseLock: () => {},
    runGatewayCommand: () => ({
      ok: true,
      accountNamespace: f.namespace,
      positions: [{ symbol: 'SPY', quantity: 0.024, averagePrice: 500 }],
    }),
  });
}

function callerParams(f, commandTrade, signalId) {
  return {
    tradeType: 'buy',
    lastTrade: { symbol: 'SPY' },
    qty: 0.006,
    broker: null,
    isLive: false,
    providerPaper: true,
    perOrderMaxNotional: 5,
    strategy: { name: 'alpha', risk: {} },
    signature: signalId,
    strategyTimeframe: '1m',
    trust: { score: 90 },
    reservation: null,
    signalId,
    currentPrice: 5,
    commandTrade,
    runtimeOptions: {
      ledgerPath: f.file,
      stateStore: f.stateStore,
      acquireLock: () => true,
      releaseLock: () => {},
      runGatewayCommand: () => ({
        ok: true,
        accountNamespace: f.namespace,
        positions: [{ symbol: 'SPY', quantity: 0.024, averagePrice: 500 }],
      }),
    },
  };
}

test('three order-specific receipts preserve basis, partial fill updates, restart replay, and missing receipt', async (t) => {
  const f = fixture(t);
  const first = order('signal-1');
  apply(f.file, first, 'order-1', 0.003, 500, 'partially_filled');
  const partialReceipt = { ...receipt(first, 'order-1', 0.003, 500, 'partially_filled'), clientOrderId: first.clientOrderId };
  assert.equal(record(f, partialReceipt).fillPrice, 500);
  update(f.file, first, 'order-1', 0.006, 501);
  const firstReceipt = { ...receipt(first, 'order-1', 0.006, 501), clientOrderId: first.clientOrderId };
  assert.equal(record(f, firstReceipt).fillPrice, 501);

  const second = order('signal-2');
  apply(f.file, second, 'order-2', 0.006, 502);
  assert.equal(record(f, { ...receipt(second, 'order-2', 0.006, 502), clientOrderId: second.clientOrderId }).fillPrice, 502);

  const third = order('signal-3');
  apply(f.file, third, 'order-3', 0.006, 503);
  assert.ok(Math.abs(record(f, { ...receipt(third, 'order-3', 0.006, 503), clientOrderId: third.clientOrderId }).fillPrice - 503) < 1e-9);

  const beforeReplay = f.state.positions.length;
  delete require.cache[require.resolve('../../../shared/lib/runtime/sub_positions_ledger')];
  const restartedLedger = require('../../../shared/lib/runtime/sub_positions_ledger');
  const account = restartedLedger.loadAccountLedger(f.file, f.namespace);
  assert.deepEqual(account.positions.SPY.map((row) => [row.order_id, row.quantity]), [
    ['order-1', 0.006],
    ['order-2', 0.006],
    ['order-3', 0.006],
  ]);
  assert.deepEqual(account.positions.SPY.map((row) => row.entry_price).map((price) => Math.round(price)), [501, 502, 503]);
  const replay = record(f, firstReceipt);
  assert.equal(replay.brokerOrderId, 'order-1');
  assert.equal(f.state.positions.length, beforeReplay);

  const sale = order('sale', 0.018);
  sale.side = 'sell';
  sale.allocations = [{ strategyId: 'alpha', quantity: 0.018 }];
  ledger.beginPendingOrder(sale, f.file);
  ledger.attachPendingOrder('sale', 'sale-order-1', f.file, f.namespace);
  ledger.applyPendingOrderReceipt('sale', receipt(sale, 'sale-order-1', 0.018, 510), f.file, f.namespace);
  assert.throws(() => record(f, firstReceipt), /ledger allocation/);

  assert.throws(() => record(f, {
    ...receipt(order('ambiguous'), 'order-ambiguous', 0, null, 'accepted'),
    clientOrderId: 'ambiguous',
  }), /matching order-specific/);
  assert.equal(f.state.positions.length, beforeReplay);

  const callerOrder = order('caller-order');
  const callerReceipt = { ...receipt(callerOrder, 'caller-broker-order', 0.006, 504), clientOrderId: callerOrder.clientOrderId };
  const callerResult = await executeOrderForTrade(callerParams(f, async () => {
    apply(f.file, callerOrder, 'caller-broker-order', 0.006, 504);
    return { ok: true, order: callerReceipt };
  }, 'caller-order'));
  assert.equal(callerResult.addedPositions, 1);
  assert.equal(f.state.positions.at(-1).brokerOrderId, 'caller-broker-order');
  assert.equal(f.state.positions.at(-1).fillPrice, 504);

  const noReceiptResult = await executeOrderForTrade(callerParams(f, async () => ({
    ok: true,
  }), 'no-receipt'));
  assert.equal(noReceiptResult.pending, true);
  assert.equal(f.state.positions.at(-1).brokerOrderId, 'caller-broker-order');
});
