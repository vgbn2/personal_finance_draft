'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const fixture = path.join(__dirname, 'paper_replay_fixture.cjs');
const makeSandbox = (t) => {
  const dir = fs.mkdtempSync('/dev/shm/sovereign-paper-replay-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 30_000, ...options });
  if (result.error) throw result.error;
  return result;
}

function succeeded(result) {
  assert.equal(result.status, 0, `${result.signal || ''}\n${result.stderr}`);
  return result.stdout;
}

function child(source, dir, mode) {
  return run(process.execPath, [fixture, source, dir, mode], {
    cwd: source,
    env: { NODE_PATH: path.join(root, 'node_modules'), TZ: 'UTC' },
  });
}

const readResult = (...args) => JSON.parse(succeeded(child(...args)));

test('paper risk, orders, fees, positions and settlement match main and the cash oracle', (t) => {
  const sandbox = makeSandbox(t);
  const main = path.join(sandbox, 'main');
  fs.mkdirSync(main);
  const archive = path.join(sandbox, 'main.tar');
  const commit = succeeded(run('git', ['rev-parse', '--verify', 'refs/heads/main^{commit}'])).trim();
  succeeded(run('git', ['archive', '--format=tar', '-o', archive, commit]));
  succeeded(run('tar', ['-xf', archive, '-C', main]));
  const before = readResult(main, path.join(sandbox, 'main-state'), 'parity');
  const after = readResult(root, path.join(sandbox, 'refactor-state'), 'parity');
  assert.deepEqual(after, before);

  assert.equal(after.dryRun, true);
  assert.deepEqual(after.skipped, [{ reason: 'price above strategy threshold', token_id: 'too-expensive', price: 0.50 }]);
  const [initialization, order, fee, settlement] = after.closed.events;
  assert.deepEqual(after.closed.events.map((event) => event.event_type),
    ['ledger_initialized', 'paper_fill', 'funding_fee', 'position_settled']);
  assert.equal(initialization.cash_after, 100);
  assert.equal(order.risk_decision.approved, true);
  assert.equal(order.risk_decision.mode, 'paper');
  assert.equal(order.risk_decision.projected_notional, 10);
  assert.deepEqual(after.fills, [order.paper_fill]);
  assert.deepEqual(after.opened.projection.positions, [order.position]);
  assert.equal(order.paper_fill.price, 0.25);
  assert.equal(order.paper_fill.shares, 40);
  assert.equal(order.cash_delta, -10);
  assert.equal(after.opened.projection.virtual_balance, 90);
  assert.deepEqual(after.fixtureRequests, ['yes-fill']);
  assert.deepEqual(after.settlement.closed, [settlement.settlement]);
  assert.equal(settlement.cash_delta, 40);
  assert.equal(fee.fees, 0.5);
  assert.equal(after.closed.projection.fees, 0.5);
  assert.equal(after.closed.projection.realized_pnl, 30);
  assert.equal(after.closed.projection.virtual_balance, 129.5);
  assert.deepEqual(after.closed.projection.positions, []);
  t.diagnostic(`main=${commit}; 2 books → 1 virtual fill, 1 rejection; $100 - (40 × $0.25) - $0.50 + (40 × $1) = $129.50; realized P&L before funding fee = $30`);
});

test('a restarted writer replays a durable unacknowledged fill and fee once', (t) => {
  const sandbox = makeSandbox(t);
  const crashed = path.join(sandbox, 'crashed');
  const normal = readResult(root, path.join(sandbox, 'normal'), 'normal');
  const killed = child(root, crashed, 'kill');
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  assert.equal(killed.stdout, '');

  const afterKill = readResult(root, crashed, 'inspect');
  assert.deepEqual(afterKill.events, normal.events);
  assert.equal(afterKill.snapshot.ledger_sequence, 1);
  const early = readResult(root, crashed, 'early-retry');
  assert.equal(early.ok, false);
  assert.match(early.error, /another paper ledger writer owns the lock/);
  const afterRestart = readResult(root, crashed, 'retry');
  assert.equal(normal.accepted, 1);
  assert.equal(afterRestart.accepted, 0);
  assert.deepEqual(afterRestart.duplicates, ['same-order:buy:yes-fill']);
  assert.equal(afterRestart.recovered_stale_lock, true);
  assert.deepEqual(afterRestart.events, normal.events);
  assert.deepEqual(afterRestart.projection, normal.projection);
  assert.equal(afterRestart.projection.fills.length, 1);
  assert.equal(afterRestart.projection.fees, 0.5);
  assert.equal(afterRestart.projection.virtual_balance, 89.5);
  assert.deepEqual(readResult(root, crashed, 'inspect').snapshot, normal.projection);
  t.diagnostic('SIGKILL after JSONL append + fsync and before snapshot/ack; immediate retry blocked, stale lock recovered at +11 min; stable order ID deduped; 1 fill, $0.50 fee, $89.50 cash');
});

test('changing post-cutoff prices cannot alter earlier rolling signals or simulated entry orders', (t) => {
  const sandbox = makeSandbox(t);
  const [before, after] = readResult(root, sandbox, 'lookahead');
  assert.equal(before.bars, 52);
  assert.equal(before.featureCount, 31);
  assert.equal(before.signals.length, 18);
  assert.equal(before.orders.length, 18);
  assert.equal(before.cutoff, after.cutoff);
  assert.deepEqual(after.signals, before.signals);
  assert.deepEqual(after.orders, before.orders);
  assert.equal(before.crossingTrade.exit, 178);
  assert.equal(after.crossingTrade.exit, 188);
  assert.notEqual(after.crossingTrade.net_return, before.crossingTrade.net_return);
  t.diagnostic(`${before.bars} bars → ${before.featureCount} rolling features; ${before.orders.length} entries through ${before.cutoff} unchanged, first post-cutoff exit repriced $178 → $188`);
});
