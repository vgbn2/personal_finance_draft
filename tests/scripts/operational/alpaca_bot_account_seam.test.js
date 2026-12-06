'use strict';

const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { once } = require('node:events');

const repo = path.resolve(__dirname, '../../..');
const cycle = require(path.join(repo, 'shared/lib/runtime/alpaca_bot_cycle.js'));
const gatewayDist = path.join(repo, 'backend/execution/dist/index.js');

test('bot account seam forwards the provider-paper positions selector', () => {
  const calls = [];
  const inventory = cycle.fetchAlpacaPositions(false, {
    paperProvider: true,
    runGatewayCommand(args) {
      calls.push(args);
      return {
        ok: true,
        accountNamespace: 'alpaca:paper:fixture-account',
        positions: [],
      };
    },
  });

  assert.deepEqual(calls, [['positions', '--paper-provider', '--json']]);
  assert.equal(inventory.status, 'confirmed_empty');
  assert.equal(inventory.accountNamespace, 'alpaca:paper:fixture-account');
});

test('real bot -> CLI -> compiled gateway -> SDK loopback seam', async (t) => {
  assert.ok(fs.existsSync(gatewayDist), 'compiled gateway is required; run npm run test:prepare:alpaca-contract');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpaca-bot-cli-seam-'));
  const ledgerPath = path.join(dir, 'account-ledger.json');
  const requestPath = path.join(dir, 'broker-requests.json');
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    let requests = [];
    try { requests = JSON.parse(fs.readFileSync(requestPath, 'utf8')); } catch {}
    requests.push({ method: req.method, url: req.url, body });
    fs.writeFileSync(requestPath, JSON.stringify(requests));
    let payload;
    if (req.method === 'GET' && req.url === '/v2/account') {
      payload = { id: 'account-loopback', cash: '10000', equity: '10000', buying_power: '10000' };
    } else if (req.method === 'GET' && req.url === '/v2/orders?status=all&limit=500&direction=desc&nested=false') {
      payload = [];
    } else if (req.method === 'GET' && req.url === '/v2/positions') {
      payload = [{
        symbol: 'SPY',
        qty: '2',
        qty_available: '2',
        market_value: '220',
        avg_entry_price: '100',
        unrealized_pl: '20',
      }];
    } else if (req.method === 'GET' && req.url === '/v2/stocks/SPY/quotes/latest') {
      payload = { quote: { ap: 110, bp: 109.9, t: new Date().toISOString() } };
    } else if (req.method === 'POST' && req.url === '/v2/orders') {
      payload = {
        id: 'loopback-exit-order',
        client_order_id: body.client_order_id,
        symbol: body.symbol,
        side: body.side,
        qty: String(body.qty),
        status: 'accepted',
        filled_qty: '0',
        filled_avg_price: null,
      };
      fs.writeFileSync(path.join(dir, 'submitted-order.json'), JSON.stringify(payload));
    } else if (req.method === 'GET' && req.url === '/v2/orders/loopback-exit-order') {
      payload = JSON.parse(fs.readFileSync(path.join(dir, 'submitted-order.json'), 'utf8'));
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: `Unexpected loopback request ${req.method} ${req.url}` }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const botStatePath = path.join(dir, 'bot-state.json');
  const position = {
    positionId: 'position-loopback',
    accountNamespace: 'alpaca:paper:account-loopback',
    symbol: 'SPY',
    qty: 2,
    strategyName: 'loopback-fixture',
    fillPrice: 100,
    stopPrice: 90,
    targetPrice: 105,
    maxHoldingDays: 30,
    entryTimestamp: new Date().toISOString(),
  };
  const ledger = require(path.join(repo, 'shared/lib/runtime/sub_positions_ledger.js'));
  const namespace = 'alpaca:paper:account-loopback';
  ledger.beginPendingOrder({
    accountNamespace: namespace,
    clientOrderId: 'fixture-entry-client-id',
    instrumentId: 'SPY',
    side: 'buy',
    quantity: 2,
    allocations: [{ strategyId: 'loopback-fixture', quantity: 2 }],
    providerPaper: true,
  }, ledgerPath);
  ledger.attachPendingOrder('fixture-entry-client-id', 'fixture-entry-order-id', ledgerPath, namespace);
  ledger.applyPendingOrderReceipt('fixture-entry-client-id', {
    accountNamespace: namespace,
    orderId: 'fixture-entry-order-id',
    symbol: 'SPY',
    side: 'buy',
    quantity: 2,
    filledQty: 2,
    filledAvgPrice: 100,
    status: 'filled',
  }, ledgerPath, namespace);
  fs.writeFileSync(botStatePath, JSON.stringify({
    version: 1,
    config: {},
    positions: [position],
    cycleHistory: [],
    entryIntents: [],
  }));
  const { spawn } = cp;
  const script = `
    const fs = require('node:fs');
    const path = require('node:path');
    const dir = ${JSON.stringify(dir)};
    const botStatePath = path.join(dir, 'bot-state.json');
    const stateStore = {
      LOCK_PATH: path.join(dir, 'bot.lock'),
      loadState: () => JSON.parse(fs.readFileSync(botStatePath, 'utf8')),
      saveState: (state) => fs.writeFileSync(botStatePath, JSON.stringify(state)),
    };
    const { runAlpacaExitCheck } = require(path.join(${JSON.stringify(repo)}, 'shared/lib/runtime/alpaca_bot_cycle.js'));
    runAlpacaExitCheck(['--paper-provider'], {
      stateStore,
      acquireLock: () => true,
      releaseLock: () => {},
      fetchPositions: undefined,
    }).then((result) => {
      console.log(JSON.stringify(result));
      if (result.errors.length) process.exitCode = 1;
    }).catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  `;
  const child = cp.spawn(process.execPath, ['-e', script], {
    cwd: repo,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      SOVEREIGN_ENVIRONMENT_SURFACE: 'execution',
      SOVEREIGN_EXECUTION_AUTHORIZED: 'false',
      SOVEREIGN_RUNTIME_MODE: 'cloud-compute',
      SOVEREIGN_ACCOUNT_LEDGER_PATH: ledgerPath,
      CURRENT_PORTFOLIO_DRAWDOWN: '0',
      SOVEREIGN_DISABLE_CPP: '1',
      ALPACA_PAPER_API_KEY: 'fixture-key-not-valid',
      ALPACA_PAPER_SECRET_KEY: 'fixture-secret-not-valid',
      ALPACA_PAPER_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      ALPACA_DATA_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      SOVEREIGN_SKIP_DOTENV: '1',
      SOVEREIGN_SKIP_LOCAL_ENV: '1',
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
  const [code, signal] = await once(child, 'exit');
  clearTimeout(timer);
  assert.equal(signal, null, `Bot subprocess terminated by ${signal}: ${stderr}`);
  assert.equal(code, 0, `${stderr}\n${stdout}`);
  const cycleResult = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.deepEqual(cycleResult.errors, []);
  const state = JSON.parse(fs.readFileSync(botStatePath, 'utf8'));
  assert.equal(state.positions.length, 1);
  assert.equal(state.positions[0].exit_pending, true);
  assert.equal(state.positions[0].exitOrderId, 'loopback-exit-order');
  const account = ledger.loadAccountLedger(ledgerPath, 'alpaca:paper:account-loopback');
  assert.equal(account.pending_orders[state.positions[0].exitClientOrderId].order_id, 'loopback-exit-order');
  const requests = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
    ['GET', '/v2/account'],
    ['GET', '/v2/account'],
    ['GET', '/v2/positions'],
    ['GET', '/v2/orders?status=all&limit=500&direction=desc&nested=false'],
    ['GET', '/v2/stocks/SPY/quotes/latest'],
    ['GET', '/v2/account'],
    ['GET', '/v2/account'],
    ['GET', '/v2/account'],
    ['POST', '/v2/orders'],
    ['GET', '/v2/orders/loopback-exit-order'],
  ]);
  assert.equal(requests.at(-2).body.side, 'sell');
  assert.equal(requests.at(-2).body.qty, '2');
  assert.equal(requests.some((request) => request.url.includes('paper-api.alpaca.markets')), false);
});


test('commandTrade receipt mode injects --json when omitted and parses compiled gateway receipt', async (t) => {
  assert.ok(fs.existsSync(gatewayDist), 'compiled gateway is required');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-receipt-seam-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = path.join(dir, 'account-ledger.json');
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let payload;
    if (req.method === 'GET' && req.url === '/v2/account') {
      payload = { id: 'account-receipt-seam', cash: '10000', equity: '10000', buying_power: '10000' };
    } else if (req.method === 'GET' && req.url === '/v2/stocks/SPY/quotes/latest') {
      payload = { quote: { bp: 500, ap: 500 } };
    } else if (req.method === 'POST' && req.url === '/v2/orders') {
      payload = { id: 'buy-receipt-order-1', status: 'filled' };
    } else if (req.method === 'GET' && req.url === '/v2/orders/buy-receipt-order-1') {
      payload = {
        id: 'buy-receipt-order-1',
        symbol: 'SPY',
        side: 'buy',
        status: 'filled',
        qty: '1',
        filled_qty: '1',
        filled_avg_price: '500',
      };
    } else {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const script = `
    const { commandTrade } = require('./frontend/cli-tui/commands/trade/trade.js');
    commandTrade([
      'buy', 'SPY', '1', 'market', '--paper-provider', '--paper-max-notional', '500',
      '--strategy', 'paper_dca_test', '--source', 'bot'
    ], { receipt: true }).then((result) => {
      console.log(JSON.stringify(result));
      if (!result || result.ok !== true) process.exitCode = 1;
    }).catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
  `;
  const child = cp.spawn(process.execPath, ['-e', script], {
    cwd: repo,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      SOVEREIGN_ENVIRONMENT_SURFACE: 'execution',
      SOVEREIGN_EXECUTION_AUTHORIZED: 'false',
      SOVEREIGN_RUNTIME_MODE: 'cloud-compute',
      SOVEREIGN_ACCOUNT_LEDGER_PATH: ledgerPath,
      CURRENT_PORTFOLIO_DRAWDOWN: '0',
      SOVEREIGN_DISABLE_CPP: '1',
      ALPACA_PAPER_API_KEY: 'fixture-key-not-valid',
      ALPACA_PAPER_SECRET_KEY: 'fixture-secret-not-valid',
      ALPACA_PAPER_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      ALPACA_DATA_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      SOVEREIGN_SKIP_DOTENV: '1',
      SOVEREIGN_SKIP_LOCAL_ENV: '1',
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const [code, signal] = await once(child, 'exit');
  assert.equal(signal, null, stderr);
  assert.equal(code, 0, `${stderr}\n${stdout}`);
  const receipt = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(receipt.ok, true);
  assert.equal(receipt.order.orderId, 'buy-receipt-order-1');
  assert.equal(receipt.order.filledQty, 1);
  assert.equal(receipt.order.filledAvgPrice, 500);
  assert.equal(receipt.order.price, undefined);
  assert.equal(receipt.order.accountNamespace, 'alpaca:paper:account-receipt-seam');
  assert.equal(receipt.order.instrumentId, 'SPY');

  // Verify maybeRecordAlpacaPaperEntry accepts the compiled TradeOrder receipt
  // (which carries instrumentId rather than symbol) and persists to bot state.
  const { maybeRecordAlpacaPaperEntry } = require(path.join(repo, 'frontend/cli-tui/commands/strategies/strategy.js'));
  const botStatePath = path.join(dir, 'bot-state.json');
  const lockPath = path.join(dir, 'bot.lock');
  const stateStore = {
    LOCK_PATH: lockPath,
    loadState: () => (fs.existsSync(botStatePath)
      ? JSON.parse(fs.readFileSync(botStatePath, 'utf8'))
      : { version: 1, config: { defaultStopLossPct: 0.08, defaultTakeProfitPct: 0.15, maxPositions: 10 }, positions: [], cycleHistory: [] }),
    saveState: (next) => fs.writeFileSync(botStatePath, JSON.stringify(next, null, 2)),
  };
  const added = maybeRecordAlpacaPaperEntry(
    true,
    'buy',
    { symbol: 'SPY' },
    1,
    { name: 'paper_dca_test', timeframe: '5m', risk: { stop_loss_pct: 0.08, take_profit_pct: 0.15 } },
    500,
    '5m',
    null,
    'sig-receipt-seam',
    receipt,
    {
      ledgerPath,
      stateStore,
      runGatewayCommand: () => ({
        ok: true,
        accountNamespace: 'alpaca:paper:account-receipt-seam',
        positions: [{ symbol: 'SPY', quantity: 1, qty_available: 1, averagePrice: 500, marketValue: 500, unrealizedPl: 0 }],
      }),
    },
  );
  assert.equal(added, 1);
  const saved = stateStore.loadState();
  assert.equal(saved.positions.length, 1);
  assert.equal(saved.positions[0].symbol, 'SPY');
  assert.equal(saved.positions[0].brokerOrderId, 'buy-receipt-order-1');
  assert.equal(saved.positions[0].qty, 1);
  assert.equal(saved.positions[0].fillPrice, 500);
  assert.equal(saved.positions[0].accountNamespace, 'alpaca:paper:account-receipt-seam');
});
