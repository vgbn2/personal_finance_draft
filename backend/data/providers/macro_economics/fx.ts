
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { fetchJson } = require('../common.ts') as import('../common.ts').CommonModule;

export interface CurrencyPair {
  base: string;
  quote: string;
  symbol: string;
}

interface FrankfurterEndpoint {
  name: string;
  latest: (pair: CurrencyPair) => string;
  history: (pair: CurrencyPair, start: string, end: string) => string;
}

interface FrankfurterLatestResponse {
  date?: string;
  rates?: Record<string, number>;
}

interface FrankfurterHistoryResponse {
  rates?: Record<string, Record<string, number>>;
}

const FRANKFURTER_ENDPOINTS: FrankfurterEndpoint[] = [
  {
    name: 'frankfurter_dev_v1',
    latest: (pair: CurrencyPair) => `https://api.frankfurter.dev/v1/latest?base=${pair.base}&symbols=${pair.quote}`,
    history: (pair: CurrencyPair, start: string, end: string) => `https://api.frankfurter.dev/v1/${start}..${end}?base=${pair.base}&symbols=${pair.quote}`,
  },
  {
    name: 'frankfurter_app_legacy',
    latest: (pair: CurrencyPair) => `https://api.frankfurter.app/latest?from=${pair.base}&to=${pair.quote}`,
    history: (pair: CurrencyPair, start: string, end: string) => `https://api.frankfurter.app/${start}..${end}?from=${pair.base}&to=${pair.quote}`,
  },
];

function resolveCurrencyPair(symbol: string): CurrencyPair {
  const normalized = String(symbol || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (normalized.length !== 6) {
    throw new Error(`Unsupported FX symbol format: ${symbol}`);
  }
  return {
    base: normalized.slice(0, 3),
    quote: normalized.slice(3),
    symbol: normalized,
  };
}

async function fetchFrankfurterJson<T = unknown, TArgs extends unknown[] = unknown[]>(
  pair: CurrencyPair,
  urlFactory: (endpoint: FrankfurterEndpoint, ...args: TArgs) => string,
  ...args: TArgs
): Promise<{ data: T; sourceUrl: string }> {
  const errors: string[] = [];
  for (const endpoint of FRANKFURTER_ENDPOINTS) {
    const url = urlFactory(endpoint, ...args);
    try {
      return { data: await fetchJson<T>(url), sourceUrl: url };
    } catch (error: unknown) {
      errors.push(`${endpoint.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Frankfurter fetch failed for ${pair.symbol}: ${errors.join('; ')}`);
}

async function fetchFrankfurterFx(symbol: string) {
  const pair = resolveCurrencyPair(symbol);
  const { data, sourceUrl } = await fetchFrankfurterJson<FrankfurterLatestResponse, []>(
    pair,
    (endpoint: FrankfurterEndpoint) => endpoint.latest(pair),
  );
  const rate = Number(data.rates?.[pair.quote]);
  if (!Number.isFinite(rate)) {
    throw new Error(`Frankfurter response missing rate for ${pair.symbol}`);
  }
  return {
    family: 'fx',
    provider: 'frankfurter',
    symbol: pair.symbol,
    timeframe: '1d',
    timestamp: data.date ? new Date(`${data.date}T00:00:00Z`).toISOString() : new Date().toISOString(),
    close: rate,
    price: rate,
    source: 'frankfurter',
    source_url: sourceUrl,
  };
}

async function fetchFrankfurterHistory(symbol: string, days: number = 365) {
  const pair = resolveCurrencyPair(symbol);
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(endDate.getDate() - days);
  
  const startStr = startDate.toISOString().split('T')[0]!;
  const endStr = endDate.toISOString().split('T')[0]!;
  
  const { data, sourceUrl } = await fetchFrankfurterJson<FrankfurterHistoryResponse, [string, string]>(
    pair,
    (endpoint: FrankfurterEndpoint, start: string, end: string) => endpoint.history(pair, start, end),
    startStr,
    endStr
  );
  
  if (!data.rates) {
    throw new Error(`Frankfurter history response missing rates for ${pair.symbol}`);
  }
  
  return Object.entries(data.rates).map(([date, rates]) => {
    const rate = Number(rates[pair.quote]);
    return {
      family: 'fx',
      provider: 'frankfurter',
      symbol: pair.symbol,
      timeframe: '1d',
      timestamp: new Date(`${date}T00:00:00Z`).toISOString(),
      open: rate,
      high: rate,
      low: rate,
      close: rate,
      price: rate,
      volume: 0,
      source: 'frankfurter',
      source_url: sourceUrl,
    };
  });
}

export interface FxModule {
  resolveCurrencyPair: typeof resolveCurrencyPair;
  fetchFrankfurterFx: typeof fetchFrankfurterFx;
  fetchFrankfurterHistory: typeof fetchFrankfurterHistory;
}

export { resolveCurrencyPair, fetchFrankfurterFx, fetchFrankfurterHistory };
