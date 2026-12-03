import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadPortfolio, runPolymarketPaperRun } from '../../backend/execution/src/polymarket/paper.ts';
import { readLedger } from '../../backend/execution/src/polymarket/paper_ledger.ts';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../..', import.meta.url));
const { findBackendBinary } = require('../../shared/lib/runtime/paths.js');
const { createServicePrincipal } = require('../../shared/lib/auth/service_principals.js');
const { DEFAULT_ROOT, appendWorkflowEvent, readWorkflow, scopePath } = require('../../shared/lib/analysis/promotion_store.js');
const now = '2026-12-01T12:00:00.000Z';
const cleanEnv = {
  PATH: process.env.PATH,
  SOVEREIGN_SKIP_DOTENV: '1',
  SOVEREIGN_SKIP_LOCAL_ENV: '1',
  SOVEREIGN_ALLOW_LOCAL_GUEST: 'false',
};

function scratch(t: import('node:test').TestContext) {
  const dir = mkdtempSync('/dev/shm/sovereign-paper-chain-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('native risk decisions and synthetic order-book replay agree with the checksummed paper ledger', async (t) => {
  const storageDir = scratch(t);
  const binary = findBackendBinary({ env: cleanEnv });
  assert.ok(binary, 'Build the native core before running paper-chain integration');
  const risk = (notional: string) => spawnSync(binary, [
    'risk', 'check', '--notional', notional, '--equity', '100', '--drawdown', '0',
    '--max-drawdown', '0.1', '--max-concentration', '0.05',
  ], { encoding: 'utf8', cwd: root, timeout: 5000, env: { ...cleanEnv, SOVEREIGN_KILL_SWITCH_LOCK: join(storageDir, 'no-kill-switch.lock') } });
  const denied = risk('6');
  assert.ifError(denied.error);
  assert.equal(denied.status, 2);
  assert.equal(JSON.parse(denied.stdout).approved, false);
  assert.match(JSON.parse(denied.stdout).reason, /Concentration limit exceeded/);
  const approved = risk('3');
  assert.ifError(approved.error);
  assert.equal(approved.status, 0);
  assert.equal(JSON.parse(approved.stdout).approved, true);

  const fetchOrderBook = t.mock.fn(async (tokenId: string) => {
    assert.equal(tokenId, 'fixture-yes');
    return { bids: [{ price: '0.09', size: '100' }], asks: [{ price: '0.11', size: '100' }] };
  });
  const result = await runPolymarketPaperRun({
    storageDir, now, env: cleanEnv, cycleId: 'fixture-cycle', virtualBalance: 100, maxPositionUsd: 3,
    markets: [{ id: 'fixture-market', tokens: [{ token_id: 'fixture-yes', outcome: 'Yes' }] }],
    fetchOrderBook,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(fetchOrderBook.mock.callCount(), 1);
  assert.deepEqual(result.fills.map(({ side, price, shares, projected_notional }: any) =>
    ({ side, price, shares, projected_notional })), [{ side: 'buy', price: 0.10, shares: 30, projected_notional: 3 }]);

  const ledger = readLedger(storageDir);
  assert.equal(ledger.ok, true, ledger.error);
  assert.deepEqual(ledger.events.map(({ event_type, cash_delta }) => [event_type, cash_delta]), [
    ['ledger_initialized', 0], ['paper_fill', -3],
  ]);
  assert.equal(ledger.last_checksum, result.ledger_checksum);
  const portfolio = loadPortfolio(storageDir, 100, { asOf: now });
  assert.equal(portfolio.virtual_balance, 97);
  assert.deepEqual(portfolio.positions.map(({ token_id, shares, avg_price }: any) =>
    ({ token_id, shares, avg_price })), [{ token_id: 'fixture-yes', shares: 30, avg_price: 0.10 }]);
});

test('local HTTP denies missing paper authorization before intent append and accepts a scoped service principal', { timeout: 15000 }, async (t) => {
  const registry = join(scratch(t), 'principals.json');
  const scopeId = `paper-chain-${randomUUID()}`;
  const { token } = createServicePrincipal({ id: scopeId, actingUserId: scopeId, capabilities: ['paper.operate'] }, { path: registry });
  const ledgerPath = scopePath(DEFAULT_ROOT, scopeId);
  t.after(() => rmSync(dirname(ledgerPath), { recursive: true, force: true }));
  const promotion = appendWorkflowEvent({ scopeId, now, eventType: 'combined_signal_promoted', idempotencyKey: 'fixture',
    actor: { principal_id: scopeId, identity_type: 'service', acting_user_id: scopeId },
    payload: { asset_id: 'fx_pair:OTC:EURUSD', direction: 'long', live_authorized: false },
  });
  assert.equal(promotion.ok, true);
  const before = readFileSync(ledgerPath);
  const child = spawn(process.execPath, ['-e', `
    const { server } = require('./backend/api/app.ts');
    server.listen(0, '127.0.0.1', () => console.log('PAPER_CHAIN_PORT=' + server.address().port));
  `], { cwd: root, env: { ...cleanEnv, SOVEREIGN_SERVICE_PRINCIPALS_PATH: registry }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  void exited.catch(() => {});
  t.after(async () => { child.kill(); await exited; });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  const port: string = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`HTTP fixture exited ${code}: ${stderr}`)));
    lines.on('line', (line) => {
      const match = /^PAPER_CHAIN_PORT=(\d+)$/.exec(line);
      if (match) resolve(match[1]);
    });
    t.signal.addEventListener('abort', () => reject(t.signal.reason), { once: true });
  });
  const url = `http://127.0.0.1:${port}/api/combined-analysis/paper-cycle`;
  const request = (authorization?: string) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
    body: JSON.stringify({ promotion_id: promotion.event.event_id }), signal: t.signal,
  });
  const denied = await request();
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error, 'authentication_required');
  assert.deepEqual(readFileSync(ledgerPath), before);

  const allowed = await request(`Bearer ${token}`);
  const receipt = await allowed.json();
  assert.equal(allowed.status, 200, JSON.stringify(receipt));
  assert.equal(receipt.provider_submission, false);
  const workflow = readWorkflow(DEFAULT_ROOT, scopeId);
  assert.equal(workflow.ok, true);
  assert.deepEqual(workflow.events.map(({ event_type }: any) => event_type), ['combined_signal_promoted', 'combined_paper_operation']);
  assert.equal(workflow.events[1].event_id, receipt.operation_id);
  assert.equal(workflow.events[1].payload.promotion_id, promotion.event.event_id);
  assert.equal(workflow.events[1].payload.provider_submission, false);
});

test('authorized MCP aggregate portfolio read is denied by the existing account-read surface gate', { timeout: 15000 }, async (t) => {
  const registry = join(scratch(t), 'principals.json');
  const { token } = createServicePrincipal({ id: 'paper-chain-reader', capabilities: ['portfolio.read'] }, { path: registry });
  const client = new Client({ name: 'paper-chain-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath, cwd: root, args: ['-r', 'ts-node/register', 'backend/mcp/index.ts'], stderr: 'pipe',
    env: { ...cleanEnv, SOVEREIGN_SERVICE_PRINCIPALS_PATH: registry, SOVEREIGN_MCP_SERVICE_TOKEN: token,
      TS_NODE_TRANSPILE_ONLY: '1', TS_NODE_COMPILER_OPTIONS: '{"module":"CommonJS","moduleResolution":"Node"}' },
  });
  t.after(() => client.close());
  await client.connect(transport);
  const result = await client.callTool({ name: 'get_portfolio', arguments: { mode: 'aggregate' } }, undefined, { signal: t.signal });
  const content = result.content as { type: string; text: string }[];
  assert.equal(content[0].type, 'text');
  assert.equal(JSON.parse(content[0].text).error, 'environment_surface_denied');
});

test('local HTTP /api/backend/portfolio reads back paper ledger cash and positions matching hand calculation', { timeout: 20000 }, async (t) => {
  const storageDir = scratch(t);
  const registry = join(scratch(t), 'principals.json');
  const { token } = createServicePrincipal({ id: 'paper-portfolio-reader', capabilities: ['portfolio.read'] }, { path: registry });
  const runResult = await runPolymarketPaperRun({
    storageDir,
    now,
    env: cleanEnv,
    cycleId: 'http-readback-cycle',
    virtualBalance: 100,
    maxPositionUsd: 3,
    markets: [{ id: 'fixture-market', tokens: [{ token_id: 'fixture-yes', outcome: 'Yes' }] }],
    fetchOrderBook: async () => ({ bids: [{ price: '0.09', size: '100' }], asks: [{ price: '0.11', size: '100' }] }),
  });
  assert.equal(runResult.ok, true, JSON.stringify(runResult));

  const child = spawn(process.execPath, ['-e', `
    const { server } = require('./backend/api/app.ts');
    server.listen(0, '127.0.0.1', () => console.log('PORTFOLIO_PORT=' + server.address().port));
  `], {
    cwd: root,
    env: {
      ...cleanEnv,
      SOVEREIGN_SERVICE_PRINCIPALS_PATH: registry,
      SOVEREIGN_POLYMARKET_PAPER_DIR: storageDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  void exited.catch(() => {});
  t.after(async () => { child.kill(); await exited; });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  const port: string = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`HTTP fixture exited ${code}: ${stderr}`)));
    lines.on('line', (line) => {
      const match = /^PORTFOLIO_PORT=(\d+)$/.exec(line);
      if (match) resolve(match[1]);
    });
    t.signal.addEventListener('abort', () => reject(t.signal.reason), { once: true });
  });

  const url = `http://127.0.0.1:${port}/api/backend/portfolio`;
  const unauth = await fetch(url, { signal: t.signal });
  assert.equal(unauth.status, 401);

  const auth = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: t.signal });
  assert.equal(auth.status, 200);
  const body = await auth.json();
  assert.equal(body.ok, true, JSON.stringify(body));
  assert.ok(body.paper, `Expected nested paper portfolio in HTTP response, got: ${JSON.stringify(body)}`);
  assert.equal(body.paper.virtual_balance, 97);
  assert.equal(body.paper.positions.length, 1);
  assert.equal(body.paper.positions[0].token_id, 'fixture-yes');
  assert.equal(body.paper.positions[0].shares, 30);
});
