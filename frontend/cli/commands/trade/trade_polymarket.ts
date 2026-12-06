'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { ingestMarketData } = require('../../../../backend/scripts/data_ops/ingest_market_data.ts');
const utils = require('../../lib/utils.ts');
const { canLiveExecute, getRuntimeMode } = require('../../../../backend/execution/brokers/capabilities.ts');
const { featureGate } = require('../../../../backend/services/runtime/runtime.ts');
const { runGatewayCommand, buildTradeGatewayLaunch } = require('../../../../backend/services/runtime/backend_bridge.ts');
const { requireAuth, verifyPin } = require('../../lib/auth.ts');
const A = require('../../lib/ansi.ts');
const {
  pageText,
  promptSelect,
  promptText,
  promptConfirm,
  isRichTerminal,
  isInteractiveLiveTerminal,
  hasFlag,
  optionValue,
  numericOption,
  printPayload,
} = utils;

const POLYMARKET_LIVE_AUTHORIZATION = Symbol('polymarket_live_authorization');

interface PolymarketToken {
  outcome?: string;
  token_id?: string;
}

interface PolymarketMarketLike {
  groupItemTitle?: string;
  question?: string;
  volume?: number | string;
  liquidity?: number | string;
  active?: boolean;
  closed?: boolean;
  section?: string;
  condition_id?: string;
  tokens?: PolymarketToken[];
  [key: string]: unknown;
}

interface PolymarketOrderbookEntry {
  price?: number | string;
  size?: number | string;
  [key: string]: unknown;
}

interface PolymarketOrderbookSnapshot {
  tokenId?: string;
  book?: {
    bids?: PolymarketOrderbookEntry[];
    asks?: PolymarketOrderbookEntry[];
    last_trade_price?: string | number;
    tick_size?: string | number;
    min_order_size?: string | number;
  };
  history?: Array<{ t?: number | string; timestamp?: number | string; p?: number | string; price?: number | string }> | {
    history?: Array<{ t?: number | string; timestamp?: number | string; p?: number | string; price?: number | string }>;
  };
  interval?: string;
  [key: string]: unknown;
}

interface PolymarketHistoryOptions {
  event?: string | null;
  historyDays?: number;
  timeframe?: string;
}

interface PolymarketMarketActionDeps {
  promptAction?: typeof promptSelect;
  fetchOrderbook?: (tokenId: string) => PolymarketOrderbookSnapshot;
  authorizeLive?: (args: string[], reason: string) => Promise<boolean | typeof POLYMARKET_LIVE_AUTHORIZATION>;
}

interface PolymarketBrowserDeps {
  marketAction?: PolymarketMarketActionDeps;
  promptMarketBrowser?: (args: string[], deps: PolymarketBrowserDeps) => Promise<{ cancelled?: boolean; exited?: boolean; empty?: boolean; category?: string }>;
  featureGate?: typeof featureGate;
  isRichTerminal?: typeof isRichTerminal;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function polymarketHistoryPayload(snapshot: Record<string, any>, args: string[] = [], options: PolymarketHistoryOptions = {}) {
  const event = options.event || optionValue(args, '--event', optionValue(args, '--symbol', null));
  const historyDays = options.historyDays ?? numericOption(args, '--history-days', numericOption(args, '--days', 30));
  const timeframe = options.timeframe || optionValue(args, '--timeframe', '1h');
  const sources = (snapshot.sources || []).filter((record: Record<string, any>) => {
    if (record.family !== 'prediction_market') return false;
    if (record.provider !== 'polymarket') return false;
    if (event && record.symbol !== event) return false;
    if (timeframe && record.timeframe && record.timeframe !== timeframe) return false;
    return true;
  });
  const errors = (snapshot.errors || []).filter((error: Record<string, any>) => {
    if (error.family === 'prediction_market') return true;
    if (error.provider === 'polymarket' || error.provider === 'prediction_market') return true;
    if (event && error.symbol === event) return true;
    return false;
  });
  return {
    ok: errors.length === 0 && sources.length > 0,
    mode: snapshot.mode,
    fetched_at: snapshot.fetched_at,
    family: 'prediction_market',
    provider: 'polymarket',
    event: event || 'all',
    timeframe,
    history_days: historyDays,
    sources: sources.length,
    errors: errors.slice(0, 5),
    output: 'storage/data/cache/prediction_market/backtest_history.json',
  };
}

function allOptionValues(args: string[] = [], name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === name && i + 1 < args.length) {
      const next = args[i + 1];
      if (next !== undefined) values.push(next);
    } else if (typeof arg === 'string' && arg.startsWith(name + '=')) {
      values.push(arg.slice(name.length + 1));
    }
  }
  return values;
}

async function runPolymarketArchiveIngest(args: string[], deps: { history?: any; tsStorage?: any } = {}) {
  const history = deps.history || require('../../../../backend/data/storage/polymarket_history.ts');
  const tsStorage = deps.tsStorage || require('../../../../backend/data/storage/ts_index_storage.ts');
  
  const allDefaults = hasFlag(args, '--all-defaults');
  const symbols = allOptionValues(args, '--symbol');
  const slugs = allOptionValues(args, '--slug');
  const top = numericOption(args, '--top', null);
  const minVolume = numericOption(args, '--min-volume', null);
  const scopeFile = optionValue(args, '--scope-file', null);
  const scale = numericOption(args, '--scale', 1.0);
  const targetBars = numericOption(args, '--target-bars', 300);
  const saveTs = hasFlag(args, '--save-ts');

  const daysBack = numericOption(args, '--days', numericOption(args, '--history-days', 180));
  const interval = optionValue(args, '--interval', optionValue(args, '--timeframe', '1h'));
  const maxMarkets = top || numericOption(args, '--max-markets', 500);
  const startOffset = numericOption(args, '--start-offset', numericOption(args, '--offset', 0));
  const category = optionValue(args, '--category', 'all');
  const archiveRoot = optionValue(args, '--archive-root', null);
  const delayMs = numericOption(args, '--delay-ms', 250);
  const refresh = hasFlag(args, '--refresh');
  const order = optionValue(args, '--order', 'volumeNum');

  let targetSymbols = [...symbols];
  let targetSlugs = [...slugs];
  
  if (allDefaults) {
    try {
      const scopePath = path.resolve(__dirname, '../../../../configs/polymarket_scope.json');
      if (fs.existsSync(scopePath)) {
        const scopeJson = JSON.parse(fs.readFileSync(scopePath, 'utf8'));
        if (scopeJson.defaults) {
          for (const group of Object.values(scopeJson.defaults)) {
            if (Array.isArray(group)) {
              for (const item of group) {
                if (item.symbol) targetSymbols.push(item.symbol);
                if (item.slug) targetSlugs.push(item.slug);
              }
            }
          }
        }
      }
    } catch (_) {}
  }

  if (scopeFile) {
    try {
      const resolvedScope = path.resolve(scopeFile);
      if (fs.existsSync(resolvedScope)) {
        const scopeJson = JSON.parse(fs.readFileSync(resolvedScope, 'utf8'));
        if (Array.isArray(scopeJson.markets)) {
          for (const m of scopeJson.markets) {
            if (m.slug) targetSlugs.push(m.slug);
            if (m.symbol) targetSymbols.push(m.symbol);
          }
        }
      }
    } catch (_) {}
  }

  const ingestResult = await history.backfillPolymarketArchive({
    daysBack,
    interval,
    maxMarkets,
    startOffset,
    category,
    order,
    ...(archiveRoot ? { root: archiveRoot } : {}),
    includeNo: hasFlag(args, '--include-no'),
    noCache: hasFlag(args, '--no-cache'),
    delayMs,
    refresh,
    minVolume,
    targetSymbols: targetSymbols.length ? targetSymbols : undefined,
    targetSlugs: targetSlugs.length ? targetSlugs : undefined,
    tuning: { scale, targetBars },
  });

  if (saveTs && ingestResult && ingestResult.ok) {
    const tsDir = path.resolve(__dirname, '../../../../storage/data/ts');
    fs.mkdirSync(tsDir, { recursive: true });
    
    const index = history.loadArchivedMarketIndex({ root: archiveRoot });
    let tsSavedCount = 0;
    for (const m of index) {
      const tokenId = history.yesTokenId(m);
      if (!tokenId) continue;
      const prices = history.loadArchivedPriceSeries(tokenId, { root: archiveRoot });
      if (prices && prices.length > 0) {
        const ohlcv = history.bucketTicksToOhlcv(prices, interval, { forwardFill: true });
        if (ohlcv.length > 0) {
          const symCandidate = m.symbol || m.slug || m.market_id || tokenId;
          const matchedTarget = Array.isArray(targetSymbols) && targetSymbols.length > 0
            ? targetSymbols.find((s) => {
                const lower = String(s).toLowerCase();
                return (m.slug && m.slug.toLowerCase().includes(lower)) ||
                       (m.question && m.question.toLowerCase().includes(lower)) ||
                       (Array.isArray(m.tokens) && m.tokens.some((t: PolymarketToken) => t.outcome && t.outcome.toLowerCase().includes(lower)));
              })
            : null;
          const sym = matchedTarget || symCandidate;
          const meta = {
            family: 'prediction_market',
            provider: 'polymarket',
            symbol: sym,
            timeframe: interval,
            token_id: tokenId,
            question: m.question,
          };
          try {
            tsStorage.writeTsIndex(tsDir, meta, ohlcv);
            tsSavedCount++;
          } catch (_) {}
        }
      }
    }
    ingestResult.tsSavedCount = tsSavedCount;
    ingestResult.tsDir = tsDir;
  }

  return ingestResult;
}

function parseGatewayJsonOutput(stdout: unknown, label: string) {
  const lines = String(stdout || '').split('\n');
  const jsonLine = lines.find((line) => {
    const trimmed = line.trim();
    return trimmed.startsWith('{') && trimmed.endsWith('}');
  });
  if (!jsonLine) {
    throw new Error(`No JSON payload found in ${label} output`);
  }
  return JSON.parse(jsonLine);
}

function formatCompactVolume(value: unknown): string {
  const volume = Number(value || 0);
  if (!Number.isFinite(volume)) return '0';
  return volume.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

function truncateLabel(value: unknown, max = 88): string {
  const text = String(value || '').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 3))}...`;
}

function buildPolymarketCategoryChoices() {
  return [
    { label: 'Crypto (Recommended)', value: 'crypto' },
    { label: 'All categories', value: 'all' },
    { label: 'Politics', value: 'politics' },
    { label: 'Sports', value: 'sports' },
    { label: 'Business', value: 'business' },
    { label: 'Custom category', value: '__custom__' },
    { label: 'Cancel', value: '__cancel__' },
  ];
}

function buildPolymarketMarketChoices(markets: PolymarketMarketLike[] = []) {
  return markets.map((market, index) => ({
    label: market.groupItemTitle
      ? `[${market.groupItemTitle}]  ${truncateLabel(market.question, 56)} | vol ${formatCompactVolume(market.volume)}`
      : `${truncateLabel(market.question, 76)} | vol ${formatCompactVolume(market.volume)}`,
    value: String(index),
  }));
}

function buildPolymarketActionChoices(market: PolymarketMarketLike = {}) {
  const tokens = Array.isArray(market.tokens) ? market.tokens : [];
  const hasYes = Boolean(resolveOutcomeToken(market, 'yes'));
  const hasNo = Boolean(resolveOutcomeToken(market, 'no'));
  return [
    { label: 'View detail (Recommended)', value: 'detail' },
    { label: 'View orderbook', value: 'orderbook' },
    { label: 'View price history', value: 'price_history' },
    ...(hasYes ? [{ label: 'Buy Yes', value: 'buy_yes' }] : []),
    ...(hasNo ? [{ label: 'Buy No', value: 'buy_no' }] : []),
    ...(tokens.length && !hasYes && !hasNo ? [{ label: `Buy ${tokens[0]?.outcome || 'token 1'}`, value: 'buy_first' }] : []),
    { label: 'Back', value: 'back' },
    { label: 'Exit', value: 'exit' },
  ];
}

function buildTokenChoicePrompt(market: PolymarketMarketLike = {}) {
  return (Array.isArray(market.tokens) ? market.tokens : [])
    .filter((token): token is PolymarketToken & { token_id: string } => Boolean(token && token.token_id))
    .map((token) => ({
      label: `${String(token.outcome || 'Token').padEnd(8)} ${token.token_id}`,
      value: token.token_id,
    }));
}

function resolveOutcomeToken(market: PolymarketMarketLike = {}, targetOutcome: unknown): PolymarketToken | null {
  const normalizedTarget = String(targetOutcome || '').trim().toLowerCase();
  const tokens = Array.isArray(market.tokens) ? market.tokens : [];
  const exact = tokens.find((token) => String(token.outcome || '').trim().toLowerCase() === normalizedTarget);
  if (exact) return exact;
  return null;
}

function renderPolymarketMarketDetails(result: { category?: string }, market: PolymarketMarketLike): string {
  const tokens = Array.isArray(market.tokens) ? market.tokens : [];
  const lines = [
    A.B_CYAN + 'Polymarket Market Detail' + A.RESET,
    A.GRAY + '='.repeat(72) + A.RESET,
    `  Category: ${result.category || 'unknown'}`,
    `  Section: ${market.section || 'unknown'}`,
    `  Volume: ${Number(market.volume || 0).toLocaleString()}`,
    `  Liquidity: ${Number(market.liquidity || 0).toLocaleString()}`,
    `  Active: ${market.active === false ? 'no' : 'yes'}`,
    `  Closed: ${market.closed ? 'yes' : 'no'}`,
    '',
    `  Question: ${market.question}`,
  ];
  if (market.groupItemTitle) lines.push(`  Sub-market: ${market.groupItemTitle}`);
  if (market.condition_id) lines.push(`  Condition ID: ${market.condition_id}`);
  lines.push('');
  lines.push('  Outcomes:');
  if (tokens.length === 0) {
    lines.push('    No token ids returned.');
  } else {
    tokens.forEach((token) => {
      lines.push(`    ${String(token.outcome || '').padEnd(8)} token: ${token.token_id}`);
    });
  }
  lines.push('');
  lines.push('  Next commands:');
  lines.push('    Use Market action to inspect orderbook, history, or place orders.');
  return lines.join('\n');
}

function normalizePolymarketBookSide(entries: PolymarketOrderbookEntry[] | undefined, side = 'ask') {
  const direction = side === 'bid' ? -1 : 1;
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => ({
      ...entry,
      price: Number(entry.price),
      size: Number(entry.size),
    }))
    .filter((entry) => Number.isFinite(entry.price) && entry.price > 0 && entry.price < 1 && Number.isFinite(entry.size) && entry.size > 0)
    .sort((a, b) => direction * (a.price - b.price))
    .map((entry) => ({
      ...entry,
      price: String(Number(entry.price.toFixed(6))),
      size: String(Number(entry.size.toFixed(6))),
    }));
}

function renderPolymarketOrderbookDetails(market: PolymarketMarketLike, snapshot: PolymarketOrderbookSnapshot): string {
  const book = snapshot && snapshot.book ? snapshot.book : {};
  const bids = normalizePolymarketBookSide(book.bids, 'bid');
  const asks = normalizePolymarketBookSide(book.asks, 'ask');
  const bestBid = bids[0];
  const bestAsk = asks[0];
  const lines = [
    A.B_CYAN + 'Polymarket Orderbook' + A.RESET,
    A.GRAY + '='.repeat(72) + A.RESET,
    `  Market: ${market.question}`,
    `  Token: ${snapshot.tokenId}`,
    `  Last trade: ${book.last_trade_price || 'n/a'}`,
    `  Tick size: ${book.tick_size || 'n/a'}   Min order: ${book.min_order_size || 'n/a'}`,
    `  Best bid: ${bestBid ? `${bestBid.price} x ${bestBid.size}` : 'n/a'}`,
    `  Best ask: ${bestAsk ? `${bestAsk.price} x ${bestAsk.size}` : 'n/a'}`,
    '',
    '  Near-spread bids:',
  ];
  if (!bids.length) {
    lines.push('    No bids returned.');
  } else {
    bids.slice(0, 5).forEach((entry) => lines.push(`    ${entry.price} x ${entry.size}`));
  }
  lines.push('');
  lines.push('  Near-spread asks:');
  if (!asks.length) {
    lines.push('    No asks returned.');
  } else {
    asks.slice(0, 5).forEach((entry) => lines.push(`    ${entry.price} x ${entry.size}`));
  }
  return lines.join('\n');
}

function renderPolymarketPriceHistoryDetails(market: PolymarketMarketLike, snapshot: PolymarketOrderbookSnapshot): string {
  const rows = Array.isArray(snapshot.history)
    ? snapshot.history
    : (snapshot.history && !Array.isArray(snapshot.history) && Array.isArray(snapshot.history.history))
      ? snapshot.history.history
      : [];
  const lines = [
    A.B_CYAN + 'Polymarket Price History' + A.RESET,
    A.GRAY + '='.repeat(72) + A.RESET,
    `  Market: ${market.question}`,
    `  Token: ${snapshot.tokenId}`,
    `  Interval: ${snapshot.interval || '1h'}`,
    '',
    '  Recent prints:',
  ];
  if (!rows.length) {
    lines.push('    No price history rows returned.');
  } else {
    rows.slice(-12).forEach((row: Record<string, unknown>) => {
      const ts = row.t ?? row.timestamp ?? 0;
      const dateStr = ts ? new Date(Number(ts) * 1000).toISOString().replace('T', ' ').slice(0, 16) : '?';
      const price = Number(row.p ?? row.price ?? 0).toFixed(3);
      lines.push(`    ${dateStr}  p=${price}`);
    });
  }
  return lines.join('\n');
}


function fetchPolymarketOrderbookSnapshot(tokenId: string): PolymarketOrderbookSnapshot {
  const payload = runGatewayCommand(['polymarket', 'orderbook', '--token', tokenId, '--json']);
  if (!payload.ok) throw new Error(payload.error || 'Polymarket orderbook request failed');
  return payload;
}

function fetchPolymarketPriceHistorySnapshot(tokenId: string, interval = '1h'): PolymarketOrderbookSnapshot {
  const payload = runGatewayCommand(['polymarket', 'price-history', '--token', tokenId, '--interval', interval, '--json']);
  if (!payload.ok) throw new Error(payload.error || 'Polymarket price history request failed');
  return payload;
}

function submitPolymarketBuyOrder(
  tokenId: string,
  size: number,
  price: number | undefined,
  tickSize: number | undefined,
  authorization: unknown,
) {
  if (authorization !== POLYMARKET_LIVE_AUTHORIZATION) {
    throw new Error('Polymarket live authorization is required immediately before submission');
  }
  const gatewayArgs = ['polymarket', 'buy', tokenId, String(size), ...(price !== undefined ? [String(price)] : []), '--live'];
  if (tickSize !== undefined) gatewayArgs.push('--tick-size', String(tickSize));
  gatewayArgs.push('--json');

  const payload = runGatewayCommand(gatewayArgs, {
    env: { SOVEREIGN_EXECUTION_AUTHORIZED: 'true' },
  });
  if (!payload.ok) {
    const lines = [payload.error || 'Polymarket buy request failed'];
    if (payload.signerAddress || payload.funderAddress || payload.signatureType !== undefined) {
      lines.push(`signer=${payload.signerAddress || 'none'} funder=${payload.funderAddress || 'none'} sigType=${payload.signatureType ?? 'unset'}`);
    }
    if (payload.suggestion) lines.push(payload.suggestion);
    throw new Error(lines.join('\n'));
  }
  return payload;
}

async function authorizePolymarketLive(args: string[], reason: string): Promise<boolean | typeof POLYMARKET_LIVE_AUTHORIZATION> {
  const liveGate = canLiveExecute('polymarket');
  if (!liveGate.ok) {
    printPayload({
      ok: false,
      broker: 'polymarket',
      runtime_mode: getRuntimeMode(),
      reason: liveGate.reason,
    }, args);
    console.error(`${A.B_RED}[ERROR] ${liveGate.reason}.${A.RESET}`);
    return false;
  }
  if (!(await requireAuth(reason))) return false;

  const expectedPin = process.env.SOVEREIGN_TRADE_PIN;
  const providedPin = optionValue(args, '--pin', null);
  if (expectedPin) {
    let inputPin = providedPin;
    if (!inputPin && isInteractiveLiveTerminal(args)) {
      inputPin = await promptText('Enter Trade PIN to confirm LIVE Polymarket trading:', '');
    }
    if (!verifyPin(inputPin, expectedPin)) {
      console.error(`${A.B_RED}[ERROR] Invalid or missing Trade PIN. LIVE Polymarket trading blocked.${A.RESET}`);
      return false;
    }
    console.log(`${A.B_GREEN}[AUTH] PIN verified. Proceeding with LIVE Polymarket trading...${A.RESET}`);
    return POLYMARKET_LIVE_AUTHORIZATION;
  }

  if (!isInteractiveLiveTerminal(args)) {
    console.error(`${A.B_RED}[ERROR] SOVEREIGN_TRADE_PIN not set. Unattended LIVE Polymarket execution blocked (Fail-Closed).${A.RESET}`);
    return false;
  }
  console.warn(`${A.B_YELLOW}[WARNING] SOVEREIGN_TRADE_PIN not set. LIVE Polymarket trading proceeding without MFA gate.${A.RESET}`);
  return (await promptConfirm('Confirm LIVE Polymarket trading WITHOUT a PIN set?'))
    ? POLYMARKET_LIVE_AUTHORIZATION
    : false;
}

function deriveDefaultBuyPriceFromBook(snapshot: PolymarketOrderbookSnapshot): number {
  const book = snapshot && snapshot.book ? snapshot.book : {};
  const asks = normalizePolymarketBookSide(book.asks, 'ask');
  const bids = normalizePolymarketBookSide(book.bids, 'bid');
  const ask = Number(asks[0] && asks[0].price);
  if (Number.isFinite(ask) && ask > 0) return ask;
  const bid = Number(bids[0] && bids[0].price);
  if (Number.isFinite(bid) && bid > 0) return bid;
  return 0.5;
}

function tickSizeFromBook(snapshot: PolymarketOrderbookSnapshot): number {
  const raw = snapshot && snapshot.book ? Number(snapshot.book.tick_size) : 0.01;
  return Number.isFinite(raw) && raw > 0 && raw < 1 ? raw : 0.01;
}

function minOrderSizeFromBook(snapshot: PolymarketOrderbookSnapshot): number {
  const raw = snapshot && snapshot.book ? Number(snapshot.book.min_order_size) : 0;
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function hasPolymarketOrderbookDepth(snapshot: PolymarketOrderbookSnapshot): boolean {
  const book = snapshot && snapshot.book ? snapshot.book : {};
  return normalizePolymarketBookSide(book.bids, 'bid').length > 0
    || normalizePolymarketBookSide(book.asks, 'ask').length > 0;
}

function decimalPlacesForTick(tickSize: number): number {
  const text = String(tickSize);
  const parts = text.split('.');
  const frac = parts[1];
  if (!frac) return 0;
  return frac.replace(/0+$/, '').length || frac.length;
}

function normalizeLimitPriceInput(raw: unknown, defaultPrice: number, tickSize = 0.01) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: true, price: defaultPrice };
  if (/^0+[.,]$/.test(text)) return { ok: false, reason: 'incomplete_decimal' };

  let normalized = text.replace(',', '.');
  const isPercent = normalized.endsWith('%');
  if (isPercent) normalized = normalized.slice(0, -1).trim();
  if (normalized.startsWith('.')) normalized = `0${normalized}`;

  let value = Number(normalized);
  if (!Number.isFinite(value)) return { ok: false, reason: 'not_a_number' };
  if (isPercent || value > 1) value /= 100;

  const min = tickSize;
  const max = 1 - tickSize;
  if (value < min || value > max) return { ok: false, reason: 'out_of_range', min, max };

  const decimals = Math.max(decimalPlacesForTick(tickSize), 6);
  const rounded = Number((Math.round(value / tickSize) * tickSize).toFixed(decimals));
  return { ok: true, price: rounded };
}

function fetchPolymarketEventsSnapshot(category = 'crypto', limit = 15) {
  try {
    const gatewayArgs = ['polymarket', 'events', String(limit), '--category', category, '--json'];
    const launch = buildTradeGatewayLaunch(gatewayArgs);
    const execPath = String(launch.command || process.execPath).trim();
    const result = spawnSync(execPath, launch.args, {
      cwd: utils.REPO_ROOT,
      encoding: 'utf8',
      shell: false,
      env: launch.env,
      timeout: 15000,
    });
    if (result.error) return { ok: false, error: `Failed to fetch Polymarket events: ${result.error.message}`, data: [] };
    const payload = parseGatewayJsonOutput(result.stdout, 'polymarket events');
    if (!payload || payload.ok === false) return { ok: false, error: payload && payload.error ? payload.error : 'Polymarket events request failed', data: [] };
    return payload;
  } catch (err) {
    return { ok: false, error: errorMessage(err), data: [] };
  }
}

async function runPolymarketMarketActionLoop(
  selectedMarket: PolymarketMarketLike,
  resultContext: { category?: string },
  args: string[] = [],
  deps: PolymarketMarketActionDeps = {},
) {
  let firstDetailEntry = true;
  while (true) {
    if (firstDetailEntry) {
      console.log('\n' + renderPolymarketMarketDetails(resultContext, selectedMarket));
      firstDetailEntry = false;
    } else {
      const groupLabel = selectedMarket.groupItemTitle || selectedMarket.section || 'crypto';
      process.stdout.write(`\n${A.B_CYAN}${selectedMarket.question}${A.RESET}  ${A.DIM}(${groupLabel})${A.RESET}\n`);
    }
    const action = await (deps.promptAction || promptSelect)(
      'Market action:',
      buildPolymarketActionChoices(selectedMarket),
    );
    if (action === 'exit') return 'exit';
    if (action === 'back') return 'back';
    if (action === 'detail') {
      console.log('\n' + renderPolymarketMarketDetails(resultContext, selectedMarket));
      continue;
    }
    if (action === 'orderbook') {
      const tokenChoices = buildTokenChoicePrompt(selectedMarket);
      if (!tokenChoices.length) {
        console.log('No token id available for orderbook lookup.');
        continue;
      }
      const firstToken = tokenChoices[0];
      const tokenId = tokenChoices.length === 1 && firstToken
        ? firstToken.value
        : await promptSelect('Token:', [...tokenChoices, { label: 'Cancel', value: '__cancel__' }]);
      if (tokenId === '__cancel__') continue;
      try {
        const snapshot = fetchPolymarketOrderbookSnapshot(tokenId);
        console.log('\n' + renderPolymarketOrderbookDetails(selectedMarket, snapshot));
      } catch (err) {
        console.log(`\n  ${A.YELLOW}Unable to fetch orderbook for token ${tokenId}: ${errorMessage(err)}${A.RESET}`);
      }
      continue;
    }
    if (action === 'price_history') {
      const tokenChoices = buildTokenChoicePrompt(selectedMarket);
      if (!tokenChoices.length) {
        console.log('No token id available for price history lookup.');
        continue;
      }
      const firstToken = tokenChoices[0];
      const tokenId = tokenChoices.length === 1 && firstToken
        ? firstToken.value
        : await promptSelect('Token:', [...tokenChoices, { label: 'Cancel', value: '__cancel__' }]);
      if (tokenId === '__cancel__') continue;
      const interval = await promptSelect('History interval:', [
        { label: '1h (Recommended)', value: '1h' },
        { label: '6h', value: '6h' },
        { label: '1d', value: '1d' },
        { label: '1w', value: '1w' },
        { label: 'max', value: 'max' },
      ]);
      try {
        const snapshot = fetchPolymarketPriceHistorySnapshot(tokenId, interval);
        console.log('\n' + renderPolymarketPriceHistoryDetails(selectedMarket, snapshot));
      } catch (err) {
        console.log(`\n  ${A.YELLOW}Unable to fetch price history for token ${tokenId}: ${errorMessage(err)}${A.RESET}`);
      }
      continue;
    }
    if (action === 'buy_yes' || action === 'buy_no' || action === 'buy_first') {
      const targetToken = action === 'buy_yes'
        ? resolveOutcomeToken(selectedMarket, 'yes')
        : action === 'buy_no'
          ? resolveOutcomeToken(selectedMarket, 'no')
          : (selectedMarket.tokens || [])[0];
      if (!targetToken) {
        console.log('No token id available for that outcome.');
        continue;
      }
      let book: PolymarketOrderbookSnapshot;
      try {
        book = (deps.fetchOrderbook || fetchPolymarketOrderbookSnapshot)(targetToken.token_id || '');
      } catch (err) {
        console.log(`  ${A.YELLOW}Orderbook snapshot failed: ${errorMessage(err)}${A.RESET}`);
        continue;
      }
      if (!hasPolymarketOrderbookDepth(book)) {
        console.log(`  ${A.YELLOW}No live CLOB depth is available for this token. Re-fetch markets/orderbook before placing a live order.${A.RESET}`);
        continue;
      }
      const liveAuthorization = await (deps.authorizeLive || authorizePolymarketLive)(
        args,
        'Polymarket live order',
      );
      if (!liveAuthorization) {
        console.log('Live Polymarket order cancelled before credentialed account or orderbook access.');
        continue;
      }
      const defaultPrice = deriveDefaultBuyPriceFromBook(book);
      console.log('\n' + renderPolymarketOrderbookDetails(selectedMarket, book));

      const portfolioSnap = (() => {
        try {
          const launch = buildTradeGatewayLaunch(['polymarket', 'portfolio', '--json']);
          const execPath = String(launch.command || process.execPath).trim();
          const r = spawnSync(execPath, launch.args, {
            cwd: utils.REPO_ROOT,
            encoding: 'utf8',
            timeout: 10000,
            shell: false,
            env: launch.env,
          });
          return r.stdout ? parseGatewayJsonOutput(r.stdout, 'polymarket portfolio') : null;
        } catch { return null; }
      })();
      const pUsd = portfolioSnap?.balance?.pUSD ?? portfolioSnap?.pUSD ?? portfolioSnap?.data?.balance ?? null;
      if (pUsd !== null) {
        console.log(`  ${A.DIM}pUSD balance: ${A.RESET}${A.B_CYAN}${Number(pUsd).toFixed(2)}${A.RESET}`);
      } else {
        console.log(`  ${A.DIM}pUSD balance: unavailable (credentials not configured)${A.RESET}`);
        console.log(`  ${A.YELLOW}Live order entry is blocked until the portfolio balance can be read.${A.RESET}`);
        continue;
      }

      let size = 0;
      const minOrderSize = minOrderSizeFromBook(book);
      while (true) {
        const sizeRaw = await promptText(`Buy ${targetToken.outcome || 'token'} size (shares):`, '5');
        size = Number(sizeRaw);
        if (Number.isFinite(size) && size > 0 && (!minOrderSize || size >= minOrderSize)) break;
        if (minOrderSize && Number.isFinite(size) && size > 0 && size < minOrderSize) {
          console.log(`  ${A.YELLOW}Size must be at least ${minOrderSize} shares for this token. Try again.${A.RESET}`);
        } else {
          console.log(`  ${A.YELLOW}Size must be a positive number. Try again.${A.RESET}`);
        }
      }
      let limitPrice = defaultPrice;
      const tickSize = tickSizeFromBook(book);
      const tickMax = Number((1 - tickSize).toFixed(Math.max(decimalPlacesForTick(tickSize), 6)));
      while (true) {
        const priceRaw = await promptText(`Limit price for ${targetToken.outcome || 'token'} (${tickSize}-${tickMax}; .12, 12%, or 12 accepted):`, String(defaultPrice));
        const parsedPrice = normalizeLimitPriceInput(priceRaw, defaultPrice, tickSize);
        if (parsedPrice.ok && parsedPrice.price !== undefined) { limitPrice = parsedPrice.price; break; }
        if (parsedPrice.reason === 'incomplete_decimal') {
          console.log(`  ${A.YELLOW}Finish the decimal, for example 0.40 or .40. Try again.${A.RESET}`);
        } else {
          console.log(`  ${A.YELLOW}Price must be between ${tickSize} and ${tickMax} (tick size ${tickSize}). You can type 0.40, .40, 40%, or 40. Try again.${A.RESET}`);
        }
      }
      const estimatedCost = size * limitPrice;
      if (Number.isFinite(Number(pUsd)) && Number(pUsd) < estimatedCost) {
        console.log(`  ${A.YELLOW}Order blocked: deposit-wallet pUSD balance ${Number(pUsd).toFixed(2)} is below estimated cost $${estimatedCost.toFixed(2)}.${A.RESET}`);
        console.log(`  ${A.YELLOW}Move funds through the Polymarket deposit wallet flow, then re-run portfolio/orderbook before retrying.${A.RESET}`);
        continue;
      }
      console.log([
        '',
        A.BOLD + 'Polymarket Order Preview' + A.RESET,
        `  market   ${selectedMarket.question}`,
        `  outcome  ${targetToken.outcome || 'token'}`,
        `  token    ${targetToken.token_id}`,
        `  size     ${size} shares`,
        `  price    ${limitPrice}  (cost ≈ $${(size * limitPrice).toFixed(2)})`,
        '',
      ].join('\n'));
      const proceed = await promptConfirm('Submit this live Polymarket order?');
      if (!proceed) {
        console.log('Order cancelled.');
        continue;
      }
      const placed = submitPolymarketBuyOrder(
        targetToken.token_id || '',
        size,
        limitPrice,
        tickSize,
        liveAuthorization,
      );
      console.log(JSON.stringify(placed, null, 2));
      continue;
    }
  }
}

async function promptPolymarketMarketBrowser(args: string[] = [], deps: PolymarketBrowserDeps = {}): Promise<{ cancelled?: boolean; exited?: boolean; empty?: boolean; category?: string }> {
  while (true) {
    let category = await promptSelect('Polymarket category:', buildPolymarketCategoryChoices());
    if (category === '__cancel__') return { cancelled: true };

    if (category === '__custom__') {
      category = String(await promptText('Custom category/tag slug:', 'crypto')).trim() || 'crypto';
    }

    // ── Event / topic browser (default for all categories) ─────────────────
    const limitChoice = await promptSelect('How many topics should be loaded?', [
      { label: '10', value: '10' },
      { label: '15 (Recommended)', value: '15' },
      { label: '25', value: '25' },
      { label: 'Cancel', value: '__cancel__' },
    ]);
    if (limitChoice === '__cancel__') return { cancelled: true };

    process.stdout.write('\r' + A.ERASE_LINE + `Loading ${category} topics from Gamma API...`);
    let eventsResult;
    try {
      eventsResult = fetchPolymarketEventsSnapshot(category, Number(limitChoice));
    } finally {
      process.stdout.write('\r' + A.ERASE_LINE);
    }
    if (!Array.isArray(eventsResult.data) || eventsResult.data.length === 0) {
      console.log(`No topics returned for "${category}". Try another category.`);
      continue;
    }

    const eventChoices = eventsResult.data.map((ev: { title?: string; volume?: number; markets: PolymarketMarketLike[] }, i: number) => ({
      label: `${truncateLabel(ev.title, 64)} | vol ${formatCompactVolume(ev.volume)}  [${ev.markets.length} markets]`,
      value: String(i),
    }));
    const eventValue = await promptSelect('Topic:', [
      ...eventChoices,
      { label: 'Back', value: '__back__' },
      { label: 'Cancel', value: '__cancel__' },
    ]);
    if (eventValue === '__cancel__') return { cancelled: true };
    if (eventValue === '__back__') continue;

    const selectedEvent = eventsResult.data[Number(eventValue)];
    if (!selectedEvent.markets.length) {
      console.log('No tradeable markets found for this topic.');
      continue;
    }

    const marketValue = await promptSelect(
      `Markets — ${truncateLabel(selectedEvent.title, 48)}:`,
      [
        ...buildPolymarketMarketChoices(selectedEvent.markets),
        { label: 'Back', value: '__back__' },
        { label: 'Cancel', value: '__cancel__' },
      ]
    );
    if (marketValue === '__cancel__') return { cancelled: true };
    if (marketValue === '__back__') continue;

    const selectedMarket = selectedEvent.markets[Number(marketValue)];
    const actionResult = await runPolymarketMarketActionLoop(
      selectedMarket,
      { category },
      args,
      deps.marketAction || {},
    );
    if (actionResult === 'exit') return { cancelled: false, exited: true };
  }
}

async function runPublicPolymarketMarketBrowser(args: string[] = [], deps: PolymarketBrowserDeps = {}) {
  const browse = await (deps.promptMarketBrowser || promptPolymarketMarketBrowser)(args, deps);
  if (browse.cancelled) {
    console.log('Polymarket market browser cancelled.');
    return 0;
  }
  if (browse.empty) {
    console.log(`No active ${browse.category} markets returned from Gamma API.`);
    return 0;
  }
  return 0;
}

/**
 * Handles the 'polymarket' command.
 * Sub: portfolio, debug, modes, investigate, probe, topology, trace, markets, paper-run, derive-creds
 */
async function commandPolymarket(args: string[], deps: PolymarketBrowserDeps = {}) {
  const sub = args[0] || 'portfolio';
  const submitsOrder = (sub === 'buy' || sub === 'sell') && !hasFlag(args, '--preflight');
  if (submitsOrder && !hasFlag(args, '--live')) {
    printPayload({ ok: false, reason: 'Direct Polymarket orders require explicit --live authorization' }, args);
    return 1;
  }
  let liveAuthorized: boolean | typeof POLYMARKET_LIVE_AUTHORIZATION = false;
  if (hasFlag(args, '--live')) {
    liveAuthorized = await authorizePolymarketLive(args, 'Polymarket live trading');
    if (!liveAuthorized) return 1;
  }
  const gate = (deps.featureGate || featureGate)('polymarket', { surface: `Polymarket ${sub}` });
  if (!gate.ok) {
    printPayload({ ok: false, type: 'feature_gate', feature_flag: gate.flag, reason: gate.reason, hint: gate.hint }, args);
    return 1;
  }
  if (sub === 'history' && args[1] === 'schedule') {
    const { runPolymarketResearchScheduler } = require('../../../../backend/scripts/data_ops/polymarket_research_scheduler.ts');
    const scopeFile = optionValue(args, '--scope-file', null);
    const tokenIds = String(optionValue(args, '--tokens', '') || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    try {
      const result = await runPolymarketResearchScheduler({
        scopeFile,
        tokenIds: tokenIds.length ? tokenIds : undefined,
        archiveRoot: optionValue(args, '--archive-root', undefined),
        execute: hasFlag(args, '--execute'),
        once: hasFlag(args, '--once') || !hasFlag(args, '--execute'),
        pollSeconds: numericOption(args, '--poll-seconds', 300),
        historyInterval: optionValue(args, '--history-interval', '5m'),
        maxTokens: numericOption(args, '--max-tokens', 20),
        retentionDays: numericOption(args, '--retention-days', 30),
        maxRowsPerToken: numericOption(args, '--max-rows-per-token', 5000),
        maxArchiveBytes: numericOption(args, '--max-archive-bytes', 5 * 1024 * 1024 * 1024),
        capturePrices: !hasFlag(args, '--no-prices'),
        captureOrderbooks: !hasFlag(args, '--no-orderbooks'),
        pmxtApiKey: optionValue(args, '--pmxt-api-key', process.env.PMXT_API_KEY || ''),
        pmxtBaseUrl: optionValue(args, '--pmxt-base-url', process.env.PMXT_BASE_URL || 'https://api.pmxt.dev'),
      });
      printPayload(result, args);
      return result.ok ? 0 : 1;
    } catch (error) {
      printPayload({ ok: false, mode: 'research_scheduler', error: errorMessage(error) }, args);
      return 1;
    }
  }
  if (sub === 'backfill' || (sub === 'research' && args[1] === 'ingest') || (sub === 'history' && (args[1] === 'ingest' || args[1] === 'backfill'))) {
    const result = await runPolymarketArchiveIngest(args);
    printPayload(result, args);
    return result.ok ? 0 : 1;
  }
  if (sub === 'history' && (args[1] === 'backfill' || args[1] === 'orderbook-lite')) {
    const { runPolymarketOrderbookLiteBackfill } = require('./polymarket_backtest.ts');
    const tagId          = numericOption(args, '--tag-id', 21);
    const daysBack       = numericOption(args, '--days', 365);
    const strategy       = optionValue(args, '--strategy', 'low_prob_dip');
    const maxMarkets     = numericOption(args, '--max-markets', 200);
    const entryThreshold = numericOption(args, '--entry-threshold', 0.15);
    const interval       = optionValue(args, '--interval', optionValue(args, '--timeframe', '1d'));
    const archiveRoot    = optionValue(args, '--archive-root', undefined);
    const fee            = numericOption(args, '--fee', 0);
    const halfSpreadEstimate = numericOption(args, '--half-spread', numericOption(args, '--half-spread-estimate', 0.01));
    const impactY        = numericOption(args, '--impact-y', 1);
    const orderNotional  = numericOption(args, '--order-notional', 10);
    const rollingMarketVolume = numericOption(args, '--rolling-market-volume', undefined);
    const captureThrottleMs = numericOption(args, '--capture-throttle-ms', numericOption(args, '--throttle-ms', 250));
    const pmxtApiKey = optionValue(args, '--pmxt-api-key', process.env.PMXT_API_KEY || '');
    const pmxtBaseUrl = optionValue(args, '--pmxt-base-url', process.env.PMXT_BASE_URL || 'https://api.pmxt.dev');
    const noCache        = hasFlag(args, '--no-cache');
    const result = await runPolymarketOrderbookLiteBackfill({
      tagId,
      daysBack,
      strategy,
      maxMarkets,
      entryThreshold,
      interval,
      archiveRoot,
      fee,
      halfSpreadEstimate,
      impactY,
      orderNotional,
      rollingMarketVolume,
      captureThrottleMs,
      pmxtApiKey,
      pmxtBaseUrl,
      fromArchive: !hasFlag(args, '--live-fetch') && !hasFlag(args, '--no-archive'),
      repairMissing: hasFlag(args, '--repair-missing'),
      noCache,
    });
    printPayload(result, args);
    return result.ok ? 0 : 1;
  }
  if (sub === 'history') {
    const event = optionValue(args, '--event', optionValue(args, '--symbol', null));
    const historyDays = numericOption(args, '--history-days', numericOption(args, '--days', 30));
    const timeframe = optionValue(args, '--timeframe', '1h');
    const snapshot = await ingestMarketData({
      family: 'prediction_market',
      symbol: event,
      timeframe,
      historyDays,
      returnAttemptSnapshot: true,
    });
    const payload = polymarketHistoryPayload(snapshot, args, { event, historyDays, timeframe });
    printPayload(payload, args);
    return payload.ok ? 0 : 1;
  }
  if (sub === 'backtest') {
    const { runPolymarketBacktest } = require('./polymarket_backtest.ts');
    const tagId          = numericOption(args, '--tag-id', 21);
    const daysBack       = numericOption(args, '--days', 365);
    const strategy       = optionValue(args, '--strategy', 'low_prob_dip');
    const maxMarkets     = numericOption(args, '--max-markets', 20);
    const entryThreshold = numericOption(args, '--entry-threshold', 0.15);
    const interval       = optionValue(args, '--interval', optionValue(args, '--timeframe', '1d'));
    const archiveRoot    = optionValue(args, '--archive-root', undefined);
    const fee            = numericOption(args, '--fee', 0);
    const halfSpreadEstimate = numericOption(args, '--half-spread', numericOption(args, '--half-spread-estimate', 0.01));
    const impactY        = numericOption(args, '--impact-y', 1);
    const orderNotional  = numericOption(args, '--order-notional', 10);
    const rollingMarketVolume = numericOption(args, '--rolling-market-volume', undefined);
    const captureOrderbookLite = hasFlag(args, '--capture-orderbook-lite');
    const captureThrottleMs = numericOption(args, '--capture-throttle-ms', numericOption(args, '--throttle-ms', 250));
    const pmxtApiKey = optionValue(args, '--pmxt-api-key', process.env.PMXT_API_KEY || '');
    const pmxtBaseUrl = optionValue(args, '--pmxt-base-url', process.env.PMXT_BASE_URL || 'https://api.pmxt.dev');
    const noCache        = hasFlag(args, '--no-cache');
    const result = await runPolymarketBacktest({
      tagId,
      daysBack,
      strategy,
      maxMarkets,
      entryThreshold,
      interval,
      archiveRoot,
      fee,
      halfSpreadEstimate,
      impactY,
      orderNotional,
      rollingMarketVolume,
      captureOrderbookLite,
      captureThrottleMs,
      pmxtApiKey,
      pmxtBaseUrl,
      fromArchive: !hasFlag(args, '--live-fetch') && !hasFlag(args, '--no-archive'),
      repairMissing: hasFlag(args, '--repair-missing'),
      noCache,
    });
    printPayload(result, args);
    return result.ok ? 0 : 1;
  }

  if (
    sub === 'markets'
    && !hasFlag(args, '--json')
    && args.length === 1
    && (deps.isRichTerminal || isRichTerminal)()
  ) {
    return runPublicPolymarketMarketBrowser(args, deps);
  }
  const gatewayArgs = ['polymarket', sub, ...args.slice(1)];
  if (hasFlag(args, '--json')) gatewayArgs.push('--json');

  const launch = buildTradeGatewayLaunch(gatewayArgs, {
    env: liveAuthorized ? { SOVEREIGN_EXECUTION_AUTHORIZED: 'true' } : {},
  });
  const execPath = String(launch.command || process.execPath).trim();
  const result = spawnSync(execPath, launch.args, {
    cwd: utils.REPO_ROOT,
    stdio: 'inherit',
    shell: false,
    env: launch.env,
  });
  return result.status ?? 0;
}

module.exports = {
  authorizePolymarketLive,
  polymarketHistoryPayload,
  runPolymarketArchiveIngest,
  parseGatewayJsonOutput,
  formatCompactVolume,
  truncateLabel,
  buildPolymarketCategoryChoices,
  buildPolymarketMarketChoices,
  buildPolymarketActionChoices,
  buildTokenChoicePrompt,
  resolveOutcomeToken,
  renderPolymarketMarketDetails,
  normalizePolymarketBookSide,
  renderPolymarketOrderbookDetails,
  renderPolymarketPriceHistoryDetails,
  fetchPolymarketOrderbookSnapshot,
  fetchPolymarketPriceHistorySnapshot,
  submitPolymarketBuyOrder,
  deriveDefaultBuyPriceFromBook,
  tickSizeFromBook,
  minOrderSizeFromBook,
  hasPolymarketOrderbookDepth,
  decimalPlacesForTick,
  normalizeLimitPriceInput,
  fetchPolymarketEventsSnapshot,
  runPolymarketMarketActionLoop,
  promptPolymarketMarketBrowser,
  runPublicPolymarketMarketBrowser,
  commandPolymarket,
};
