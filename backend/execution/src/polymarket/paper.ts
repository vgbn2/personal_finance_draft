import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

// @ts-ignore
import polymarketHistory from '../../../data/storage/polymarket_history.ts';
// @ts-ignore
import runtimePolicy from '../../../services/runtime/runtime_policy.ts';
// @ts-ignore
import positionSizing from '../../risk_management/position_sizing.ts';
import { classifyPolymarketGatewayError } from './errors.ts';
import {
  appendLedgerEvents,
  initializeLedger,
  ledgerPaths,
  loadLedgerProjection,
} from './paper_ledger.ts';
import { fileURLToPath as __fileURLToPath } from "node:url";
import * as __pathMod from "node:path";
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __pathMod.dirname(__filename);


const { GAMMA_BASE, inferWinner } = polymarketHistory;
const { resolveRuntimePolicy } = runtimePolicy;
const { SIZING_MODES, normalizeSizingIntent } = positionSizing;

const REPO_ROOT = typeof __dirname === 'string'
  ? path.resolve(__dirname, '..', '..', '..', '..')
  : process.cwd();
export const DEFAULT_STORAGE_DIR = path.join(REPO_ROOT, 'storage', 'data', 'paper_trading');
export const DEFAULT_PORTFOLIO = {
  virtual_balance: 100,
  starting_balance: 100,
  positions: [],
  opened_at: null,
  updated_at: null,
};

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function toNumber(value: any, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadPortfolio(
  storageDir = process.env.SOVEREIGN_POLYMARKET_PAPER_DIR || DEFAULT_STORAGE_DIR,
  virtualBalance = 100,
  options: { asOf?: string | number } = {},
): any {
  ensureDir(storageDir);
  if (fs.existsSync(ledgerPaths(storageDir).ledger)) {
    const loaded = loadLedgerProjection(storageDir, virtualBalance, options);
    if (!loaded.ok) throw new Error(loaded.error);
    return loaded.projection;
  }
  const file = path.join(storageDir, 'portfolio.json');
  if (!fs.existsSync(file)) {
    return {
      ...DEFAULT_PORTFOLIO,
      virtual_balance: virtualBalance,
      starting_balance: virtualBalance,
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      ...DEFAULT_PORTFOLIO,
      ...parsed,
      positions: Array.isArray(parsed.positions) ? parsed.positions : [],
    };
  } catch {
    return {
      ...DEFAULT_PORTFOLIO,
      virtual_balance: virtualBalance,
      starting_balance: virtualBalance,
    };
  }
}

export function migrateLegacyPaperState(storageDir = DEFAULT_STORAGE_DIR, options: { virtualBalance?: number; now?: string; asOf?: string | number } = {}): any {
  ensureDir(storageDir);
  if (fs.existsSync(ledgerPaths(storageDir).ledger)) {
    const asOfVal = options.asOf ?? options.now;
    const loaded = loadLedgerProjection(storageDir, options.virtualBalance || 100, asOfVal !== undefined ? { asOf: asOfVal } : {});
    return loaded.ok ? { ok: true, migrated: false, projection: loaded.projection } : loaded;
  }
  const portfolioPath = path.join(storageDir, 'portfolio.json');
  const fillsPath = path.join(storageDir, 'fills.jsonl');
  const hasLegacyPortfolio = fs.existsSync(portfolioPath);
  const fillText = fs.existsSync(fillsPath) ? fs.readFileSync(fillsPath, 'utf8') : '';
  if (!hasLegacyPortfolio && !fillText.trim()) {
    const initialized = initializeLedger(storageDir, options.virtualBalance || 100, { now: options.now, asOf: options.asOf ?? options.now });
    return { ...initialized, migrated: false };
  }
  if (fillText && !fillText.endsWith('\n')) {
    return { ok: false, error: 'legacy paper fills have a truncated final record; migration refused' };
  }

  let legacyPortfolio: any;
  let fills: any[];
  try {
    legacyPortfolio = JSON.parse(fs.readFileSync(portfolioPath, 'utf8'));
    fills = fillText.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return { ok: false, error: 'legacy paper state is malformed; migration refused' };
  }
  const positions = Array.isArray(legacyPortfolio.positions) ? legacyPortfolio.positions : [];
  const positionsByToken = new Map(positions.map((position: any) => [String(position.token_id), position]));
  const accepted: any[] = [];
  const rejected: any[] = [];
  for (const fill of fills) {
    const position = positionsByToken.get(String(fill.token_id));
    if (fill.virtual !== true || fill.side !== 'buy' || !position) {
      rejected.push({ token_id: fill.token_id || null, reason: 'not provably virtual open position' });
      continue;
    }
    accepted.push({ fill, position });
  }
  const expectedCash = Number((
    Number(legacyPortfolio.starting_balance || 100)
      - accepted.reduce((sum, row) => sum + Number(row.fill.shares) * Number(row.fill.price), 0)
  ).toFixed(6));
  if (
    rejected.length > 0
    || accepted.length !== positions.length
    || Math.abs(expectedCash - Number(legacyPortfolio.virtual_balance)) > 1e-5
  ) {
    return {
      ok: false,
      error: 'legacy paper state is ambiguous; migration refused',
      migration_report: {
        accepted: accepted.length,
        rejected: rejected.length,
        duplicates: 0,
        ambiguous: Math.max(rejected.length, Math.abs(accepted.length - positions.length)),
      },
    };
  }

  const archiveDir = path.join(storageDir, 'legacy_read_only');
  fs.mkdirSync(archiveDir, { recursive: true });
  for (const name of ['portfolio.json', 'fills.jsonl', 'pnl_log.jsonl', 'resolved_positions.jsonl']) {
    const source = path.join(storageDir, name);
    const target = path.join(archiveDir, name);
    if (fs.existsSync(source) && !fs.existsSync(target)) {
      fs.copyFileSync(source, target);
      fs.chmodSync(target, 0o400);
    }
  }

  const startingBalance = Number(legacyPortfolio.starting_balance || 100);
  const initializationTime = legacyPortfolio.opened_at || options.now || new Date().toISOString();
  const inputs = [{
    event_type: 'ledger_initialized',
    idempotency_key: `ledger_initialized:${startingBalance}`,
    event_time: initializationTime,
    cash_after: startingBalance,
    source: 'legacy_internal_polymarket_paper_migration',
  }, ...accepted.map(({ fill, position }) => {
    const raw = JSON.stringify(fill);
    const eventTime = fill.t || position.opened_at || initializationTime;
    return {
      event_type: 'paper_fill',
      idempotency_key: `legacy_fill:${crypto.createHash('sha256').update(raw).digest('hex')}`,
      cycle_id: `legacy:${eventTime}`,
      event_time: eventTime,
      decision_time: eventTime,
      data_as_of: eventTime,
      market_id: position.market_id,
      token_id: position.token_id,
      outcome: position.outcome,
      strategy: position.strategy || fill.reason,
      order_intent: { side: 'buy', migrated: true },
      risk_decision: { approved: true, mode: 'paper', migrated: true },
      paper_fill: fill,
      position,
      position_effect: 'open',
      cash_delta: -Number((Number(fill.shares) * Number(fill.price)).toFixed(6)),
    };
  })];
  const committed = appendLedgerEvents(storageDir, inputs, {
    now: options.now,
    startingBalance,
  });
  return {
    ...committed,
    migrated: committed.ok,
    migration_report: {
      accepted: accepted.length,
      rejected: 0,
      duplicates: committed.duplicates ? committed.duplicates.length : 0,
      ambiguous: 0,
      archive_dir: archiveDir,
    },
  };
}

function bestPrice(entries: any[], compare: (a: number, b: number) => number): { price: number; size: number } | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  return entries
    .map((entry) => ({ price: toNumber(entry.price), size: toNumber(entry.size) }))
    .filter((entry) => entry.price > 0 && entry.size > 0)
    .sort((a, b) => compare(a.price, b.price))[0] || null;
}

export function deriveMidprice(orderbookPayload: any): Record<string, any> {
  const book = orderbookPayload && (orderbookPayload.book || orderbookPayload);
  const bid = bestPrice(book && book.bids, (a, b) => b - a);
  const ask = bestPrice(book && book.asks, (a, b) => a - b);
  if (!bid || !ask) return { ok: false, reason: 'missing bid/ask depth' };
  const spread = ask.price - bid.price;
  return {
    ok: true,
    bid: bid.price,
    ask: ask.price,
    spread,
    midprice: (bid.price + ask.price) / 2,
    bid_size: bid.size,
    ask_size: ask.size,
  };
}

export function yesTokenForMarket(market: any): any {
  const tokens = Array.isArray(market.tokens) ? market.tokens : [];
  return tokens.find((token: any) => String(token.outcome || '').toLowerCase() === 'yes') || tokens[0] || null;
}

export function polymarketPaperSizingContract(tokenId: string, market: any, orderbook: any, options: { quantityStep?: number; now?: string } = {}): Record<string, any> {
  const book = orderbook && (orderbook.book || orderbook);
  const minQuantity = toNumber(book && book.min_order_size, 0);
  return {
    instrumentId: tokenId,
    assetClass: 'prediction_share',
    quoteCurrency: 'USD',
    quantityStep: toNumber(options.quantityStep, 0.000001),
    minQuantity: minQuantity > 0 ? minQuantity : undefined,
    contractMultiplier: 1,
    metadataSource: minQuantity > 0 ? 'polymarket_orderbook' : 'internal_paper_default',
    observedAt: market.data_as_of || market.updated_at || options.now || null,
  };
}

export function summarizePortfolio(portfolio: any): Record<string, any> {
  const openCost = (portfolio.positions || []).reduce((sum: number, position: any) => {
    return sum + (toNumber(position.shares) * toNumber(position.avg_price));
  }, 0);
  return {
    virtual_balance: Number(toNumber(portfolio.virtual_balance).toFixed(6)),
    starting_balance: Number(toNumber(portfolio.starting_balance).toFixed(6)),
    open_positions: (portfolio.positions || []).length,
    open_cost: Number(openCost.toFixed(6)),
    equity_marked_at_cost: Number((toNumber(portfolio.virtual_balance) + openCost).toFixed(6)),
  };
}

function resolvePaperStorageDir(explicitDir?: string): string {
  return explicitDir || process.env.SOVEREIGN_POLYMARKET_PAPER_DIR || DEFAULT_STORAGE_DIR;
}

export async function runPolymarketPaperRun(options: any = {}): Promise<any> {
  // What: Environment-overridable paper trading storage directory resolution.
  // Does: Honors explicit options.storageDir, then SOVEREIGN_POLYMARKET_PAPER_DIR, then REPO_ROOT/storage/data/paper_trading.
  // Why: Without 4-level REPO_ROOT resolution and env var fallback, runs write inside backend/storage or ignore isolated staging/test dirs.
  const storageDir = resolvePaperStorageDir(options.storageDir);
  const strategy = options.strategy || 'low_prob_dip';
  const virtualBalance = toNumber(options.virtualBalance, 100);
  const maxPositionUsd = toNumber(options.maxPositionUsd, 1);
  const maxConcurrent = Math.max(1, Math.floor(toNumber(options.maxConcurrent, 5)));
  const maxEntryPrice = toNumber(options.maxEntryPrice, 0.15);
  const maxSpread = toNumber(options.maxSpread, 0.08);
  const minLiquidity = toNumber(options.minLiquidity, 0);
  const markets = Array.isArray(options.markets) ? options.markets : [];
  const fetchOrderBook = options.fetchOrderBook;
  if (typeof fetchOrderBook !== 'function') {
    return { ok: false, error: 'fetchOrderBook function is required' };
  }
  if (virtualBalance <= 0 || maxPositionUsd <= 0) {
    return { ok: false, error: 'virtual balance and max position USD must be positive' };
  }
  const sizingIntent = options.sizingIntent || {
    mode: 'notional',
    value: maxPositionUsd,
    currency: 'USD',
  };
  const sizingMode = String(sizingIntent.mode || '').trim().toLowerCase();
  if (!(SIZING_MODES as readonly string[]).includes(sizingMode) || !Number.isFinite(Number(sizingIntent.value)) || Number(sizingIntent.value) <= 0) {
    return { ok: false, error: 'paper sizing mode and value must form a supported positive sizing intent' };
  }
  if (['contracts', 'lots'].includes(sizingMode)) {
    return { ok: false, error: `Polymarket paper engine does not support ${sizingMode} sizing` };
  }
  if (
    sizingMode === 'risk_budget'
    && (
      !Number.isFinite(Number(sizingIntent.stopPrice))
      || Number(sizingIntent.stopPrice) < 0
      || Number(sizingIntent.stopPrice) >= 1
    )
  ) {
    return { ok: false, error: 'Polymarket paper risk sizing requires a stop price from 0 inclusive to 1 exclusive' };
  }

  const now = options.now || new Date().toISOString();
  const cycleId = options.cycleId || `paper-run:${strategy}:${now}`;
  const policy = resolveRuntimePolicy({
    env: options.env || process.env,
    args: [],
    requestedLive: false,
    broker: 'polymarket',
    now,
  });
  const initialized = migrateLegacyPaperState(storageDir, { virtualBalance, now, asOf: now });
  if (!initialized.ok) return initialized;
  const portfolio = initialized.projection;

  const proposedEvents: any[] = [];
  const skipped: any[] = [];
  const existing = new Set((portfolio.positions || []).map((position: any) => String(position.token_id)));

  for (const market of markets) {
    if ((portfolio.positions || []).length >= maxConcurrent) {
      skipped.push({ reason: 'max concurrent positions reached', market: market.question || market.id || null });
      break;
    }
    if (toNumber(market.liquidity, 0) < minLiquidity) {
      skipped.push({ reason: 'below liquidity threshold', market: market.question || market.id || null });
      continue;
    }
    const token = yesTokenForMarket(market);
    if (!token || !token.token_id) {
      skipped.push({ reason: 'missing yes token', market: market.question || market.id || null });
      continue;
    }
    const tokenId = String(token.token_id);
    if (existing.has(tokenId)) {
      skipped.push({ reason: 'already holding token', token_id: tokenId, market: market.question || market.id || null });
      continue;
    }

    let orderbook: any;
    try {
      orderbook = await fetchOrderBook(tokenId, market);
    } catch (error) {
      const diagnostic = classifyPolymarketGatewayError(error);
      skipped.push({
        reason: diagnostic.error,
        ...(diagnostic.error_category ? { error_category: diagnostic.error_category } : { error_category: 'orderbook_fetch_failed' }),
        token_id: tokenId,
        market: market.question || market.id || null,
      });
      continue;
    }
    if (!orderbook || orderbook.ok === false) {
      skipped.push({
        reason: orderbook && orderbook.error ? orderbook.error : 'orderbook unavailable',
        ...(orderbook && orderbook.error_category ? { error_category: orderbook.error_category } : {}),
        token_id: tokenId,
        market: market.question || market.id || null,
      });
      continue;
    }
    const price = deriveMidprice(orderbook);
    if (!price.ok) {
      skipped.push({ reason: price.reason, token_id: tokenId });
      continue;
    }
    if (price.spread > maxSpread) {
      skipped.push({ reason: 'spread too wide', token_id: tokenId, spread: Number(price.spread.toFixed(6)) });
      continue;
    }
    if (price.midprice > maxEntryPrice) {
      skipped.push({ reason: 'price above strategy threshold', token_id: tokenId, price: Number(price.midprice.toFixed(6)) });
      continue;
    }
    if (sizingMode === 'risk_budget' && Number(sizingIntent.stopPrice) >= price.midprice) {
      skipped.push({
        reason: 'paper buy stop price must be below the reference price',
        sizing_code: 'invalid_stop_direction',
        token_id: tokenId,
      });
      continue;
    }

    const spendableCash = portfolio.available_cash !== undefined ? portfolio.available_cash : portfolio.virtual_balance;
    const availableNotional = Math.min(maxPositionUsd, toNumber(spendableCash, 0));
    if (availableNotional <= 0) {
      skipped.push({ reason: 'available cash exhausted', token_id: tokenId });
      break;
    }
    const sizing = normalizeSizingIntent({
      intent: sizingIntent,
      instrument: polymarketPaperSizingContract(tokenId, market, orderbook, {
        quantityStep: options.quantityStep,
        now,
      }),
      referencePrice: price.midprice,
      availableNotional,
    });
    if (!sizing.ok) {
      skipped.push({
        reason: sizing.reason,
        sizing_code: sizing.code,
        token_id: tokenId,
      });
      continue;
    }
    const spend = sizing.projected_notional;
    const position = {
      position_id: crypto
        .createHash('sha256')
        .update(`${cycleId}:${tokenId}:${now}`)
        .digest('hex')
        .slice(0, 32),
      token_id: tokenId,
      market_id: market.id || market.condition_id || null,
      condition_id: market.condition_id || market.id || null,
      question: market.question || null,
      outcome: token.outcome || 'Yes',
      shares: sizing.quantity,
      avg_price: Number(price.midprice.toFixed(6)),
      opened_at: now,
      strategy,
    };
    portfolio.positions.push(position);
    portfolio.virtual_balance = Number((toNumber(portfolio.virtual_balance) - spend).toFixed(6));
    if (portfolio.available_cash !== undefined) {
      portfolio.available_cash = Number((toNumber(portfolio.available_cash) - spend).toFixed(6));
    }
    if (portfolio.settled_cash !== undefined) {
      portfolio.settled_cash = Number((toNumber(portfolio.settled_cash) - spend).toFixed(6));
    }
    existing.add(tokenId);

    const fill = {
      t: now,
      token_id: tokenId,
      outcome: position.outcome,
      side: 'buy',
      shares: position.shares,
      price: position.avg_price,
      reason: strategy,
      market: position.question,
      virtual: true,
      sizing_mode: (sizing.requested_intent ?? sizingIntent).mode,
      projected_notional: spend,
    };
    proposedEvents.push({
      event_type: 'paper_fill',
      idempotency_key: `${cycleId}:buy:${tokenId}`,
      cycle_id: cycleId,
      event_time: now,
      decision_time: now,
      data_as_of: market.data_as_of || market.updated_at || now,
      market_id: position.market_id,
      condition_id: market.condition_id || position.market_id,
      token_id: tokenId,
      outcome: position.outcome,
      strategy,
      order_intent: {
        side: 'buy',
        max_position_usd: maxPositionUsd,
        max_entry_price: maxEntryPrice,
        max_spread: maxSpread,
        sizing,
      },
      policy_fingerprint: policy.policy_fingerprint,
      risk_decision: {
        approved: true,
        mode: 'paper',
        max_position_usd: maxPositionUsd,
        projected_notional: spend,
        binding_caps: sizing.binding_caps,
      },
      paper_fill: fill,
      position,
      position_effect: 'open',
      cash_delta: -spend,
      fees: 0,
      slippage: 0,
    });
  }

  const committed = appendLedgerEvents(storageDir, proposedEvents, { now, asOf: now, startingBalance: virtualBalance });
  if (!committed.ok) return committed;
  const fills = committed.accepted.map((event: any) => event.paper_fill);
  for (const key of committed.duplicates) {
    skipped.push({ reason: 'duplicate paper intent', idempotency_key: key });
  }
  return {
    ok: true,
    dry_run: true,
    strategy,
    sizing_intent: sizingIntent,
    storage_dir: storageDir,
    markets_scanned: markets.length,
    fills,
    skipped,
    ledger_sequence: committed.projection.ledger_sequence,
    ledger_checksum: committed.projection.ledger_checksum,
    policy_fingerprint: policy.policy_fingerprint,
    summary: summarizePortfolio(committed.projection),
  };
}

export async function checkAndCloseResolvedPositions(storageDir?: string): Promise<any> {
  const resolvedDir = resolvePaperStorageDir(storageDir);
  const migration = migrateLegacyPaperState(resolvedDir);
  if (!migration.ok) return migration;
  const portfolio = loadPortfolio(resolvedDir);
  if ((portfolio.positions || []).length === 0) return { ok: true, closed: [] };

  const now = new Date().toISOString();
  const closed: any[] = [];

  for (let i = (portfolio.positions || []).length - 1; i >= 0; i--) {
    const pos = portfolio.positions[i];
    const targetConditionId = pos.condition_id || pos.market_id;
    if (!targetConditionId) continue;

    let market: any;
    try {
      const url = `${GAMMA_BASE}/markets?condition_id=${encodeURIComponent(targetConditionId)}&limit=1`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      const arr: any = await res.json();
      market = Array.isArray(arr) ? arr[0] : (arr && arr.id ? arr : null);
    } catch { continue; }

    if (!market || (market.active !== false && market.closed !== true)) continue;

    const resolution = inferWinner(market);
    // Settlement invariant: defer position resolution if final settlement price is indeterminate pending oracle confirmation
    const hasExplicitResolution = Number.isFinite(Number(market.resolution_price))
      || (Number.isFinite(parseFloat(market.bestAsk)) && (parseFloat(market.bestAsk) >= 0.9 || parseFloat(market.bestAsk) <= 0.1));
    let hasOutcomePricesResolution = false;
    try {
      const prices = JSON.parse(market.outcomePrices || '');
      const yesP = parseFloat(prices[0]);
      if (Number.isFinite(yesP) && (yesP >= 0.85 || yesP <= 0.15)) {
        hasOutcomePricesResolution = true;
      }
    } catch {}
    if (!hasExplicitResolution && !hasOutcomePricesResolution) continue;
    const isNo = String(pos.outcome || '').trim().toLowerCase() === 'no';
    const tokenPrice = isNo ? (1.0 - resolution.resolutionPrice) : resolution.resolutionPrice;
    const pnl = (tokenPrice - pos.avg_price) * pos.shares;

    const record = {
      t: now,
      market_id: pos.market_id,
      token_id: pos.token_id,
      question: pos.question || null,
      outcome: pos.outcome || 'Yes',
      shares: pos.shares,
      avg_price: pos.avg_price,
      resolution_price: tokenPrice,
      pnl: Number(pnl.toFixed(6)),
    };

    const cashCredit = Number((pos.shares * tokenPrice).toFixed(6));
    portfolio.virtual_balance = Number((toNumber(portfolio.virtual_balance) + cashCredit).toFixed(6));
    portfolio.positions.splice(i, 1);
    const settled = appendLedgerEvents(resolvedDir, [{
      event_type: 'position_settled',
      idempotency_key: `settlement:${pos.position_id || crypto
        .createHash('sha256')
        .update([
          pos.market_id || '',
          pos.token_id || '',
          pos.opened_at || '',
          pos.shares || '',
          pos.avg_price || '',
        ].join(':'))
        .digest('hex')
        .slice(0, 32)}`,
      cycle_id: `resolution:${now}`,
      event_time: now,
      decision_time: now,
      data_as_of: now,
      market_id: pos.market_id,
      token_id: pos.token_id,
      outcome: pos.outcome,
      strategy: pos.strategy,
      policy_fingerprint: resolveRuntimePolicy({
        requestedProfile: 'private-paper',
        requestedLive: false,
        now,
      }).policy_fingerprint,
      risk_decision: { approved: true, mode: 'paper-resolution' },
      position_effect: 'close',
      settlement: record,
      cash_delta: cashCredit,
      realized_pnl: record.pnl,
    }], { now, startingBalance: portfolio.starting_balance });
    if (!settled.ok) return settled;
    if (settled.accepted.length === 0) continue;
    closed.push(record);
  }

  return { ok: true, closed };
}
