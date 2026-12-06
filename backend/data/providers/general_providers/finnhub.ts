
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { resolveCurrencyPair } = require('../macro_economics/fx.ts') as import('../macro_economics/fx.ts').FxModule;

// What: Dynamic lookup wrapper around `../common.ts`'s `fetchJson` export.
// Does: Resolves `common.ts` via `require` at call time instead of caching a top-level destructured reference.
// Why: Prevents ESM module caching from freezing the first test's `require.cache` stub or test override across subsequent test cases.
function callFetchJson<T = any>(url: string | URL, options?: RequestInit): Promise<T> {
  const { fetchJson } = require('../common.ts') as import('../common.ts').CommonModule;
  return fetchJson<T>(url, options);
}

const BASE_URL = 'https://finnhub.io/api/v1';

interface FinnhubCandle {
  family: string;
  provider: string;
  symbol: string;
  timeframe: string;
  openTime?: number;
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface FinnhubApiResponse {
  s?: string;
  t?: number[];
  o?: number[];
  h?: number[];
  l?: number[];
  c?: number[];
  v?: number[];
}

interface FinnhubSnapshotOptions {
  historyDays?: number;
  days?: number;
  startTime?: number | null;
  endTime?: number | null;
}

function getApiKey(): string {
  return (
    process.env.FINNHUB_API_KEY ||
    process.env.FINHUB_API_KEY ||
    process.env.FINNHUB_TOKEN ||
    process.env.FINHUB_SECRET_KEY ||
    ''
  ).trim();
}

function resolutionFromTimeframe(timeframe: string): string {
  const map: Record<string, string> = {
    '5m': '5',
    '15m': '15',
    '30m': '30',
    '1h': '60',
    '4h': '60',
    '1d': 'D',
    '1w': 'W',
  };
  return map[timeframe] || 'D';
}

function baseTimeframeFromRequested(timeframes: string[] = []): string {
  if (timeframes.includes('5m')) return '5m';
  if (timeframes.includes('15m')) return '15m';
  if (timeframes.includes('30m')) return '30m';
  if (timeframes.includes('1h') || timeframes.includes('4h')) return '1h';
  if (timeframes.includes('1d')) return '1d';
  if (timeframes.includes('1w')) return '1w';
  return '1d';
}

function intervalMs(timeframe: string): number | null {
  const map: Record<string, number> = {
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
    '1w': 7 * 24 * 60 * 60 * 1000,
  };
  return map[timeframe] || null;
}

function aggregateCandles(
  candles: FinnhubCandle[],
  timeframe: string,
  family: string,
  symbol: string,
  provider: string,
): FinnhubCandle[] {
  const bucketMs = intervalMs(timeframe);
  if (!bucketMs) {
    throw new Error(`Unsupported Finnhub timeframe: ${timeframe}`);
  }

  const buckets = new Map<number, FinnhubCandle>();
  for (const candle of candles) {
    const ts = Number(candle.openTime);
    if (!Number.isFinite(ts)) continue;
    const bucketStart = Math.floor(ts / bucketMs) * bucketMs;
    const existing = buckets.get(bucketStart);
    if (!existing) {
      buckets.set(bucketStart, {
        family,
        provider,
        symbol,
        timeframe,
        timestamp: new Date(bucketStart).toISOString(),
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume || 0,
      });
      continue;
    }

    existing.high = Math.max(existing.high, candle.high);
    existing.low = Math.min(existing.low, candle.low);
    existing.close = candle.close;
    existing.volume += candle.volume || 0;
  }

  return Array.from(buckets.values()).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

function normalizeCryptoSymbol(symbol: string): string {
  const clean = String(symbol || '').trim().toUpperCase();
  if (!clean) return clean;
  if (clean.includes(':')) return clean;
  return `BINANCE:${clean}`;
}

function normalizeForexSymbol(symbol: string): string {
  const pair = resolveCurrencyPair(symbol);
  return `OANDA:${pair.base}_${pair.quote}`;
}

function normalizeStockSymbol(symbol: string): string {
  return String(symbol || '').trim().toUpperCase();
}

function normalizeSymbol(family: string, symbol: string): string {
  if (family === 'fx') return normalizeForexSymbol(symbol);
  if (family === 'crypto') return normalizeCryptoSymbol(symbol);
  return normalizeStockSymbol(symbol);
}

function parseCandles(
  response: FinnhubApiResponse | null | undefined,
  family: string,
  symbol: string,
  timeframe: string,
  provider: string,
): FinnhubCandle[] {
  if (!response || String(response.s || '').toLowerCase() !== 'ok') {
    return [];
  }

  const timestamps = response.t || [];
  const opens = response.o || [];
  const highs = response.h || [];
  const lows = response.l || [];
  const closes = response.c || [];
  const volumes = response.v || [];

  const candles: FinnhubCandle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const open = Number(opens[i]);
    const high = Number(highs[i]);
    const low = Number(lows[i]);
    const close = Number(closes[i]);
    if (![open, high, low, close].every(Number.isFinite)) continue;

    candles.push({
      family,
      provider,
      symbol,
      timeframe,
      openTime: Number(timestamps[i]) * 1000,
      timestamp: new Date(Number(timestamps[i]) * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume: Number(volumes[i] || 0) || 0,
    });
  }

  return candles.sort((a, b) => (a.openTime ?? 0) - (b.openTime ?? 0));
}

async function fetchFinnhubBaseCandles(
  family: string,
  symbol: string,
  timeframe: string,
  historyDays: number = 5,
  startTime: number | null = null,
  endTime: number | null = null,
): Promise<FinnhubCandle[]> {
  const apiKey = getApiKey();
  if (!apiKey) return [];

  const normalized = normalizeSymbol(family, symbol);
  const resolution = resolutionFromTimeframe(timeframe);
  const now = Math.floor((endTime || Date.now()) / 1000);
  const from = startTime ? Math.floor(startTime / 1000) : Math.floor((Date.now() - historyDays * 24 * 60 * 60 * 1000) / 1000);

  const pathName = family === 'fx' ? 'forex/candle' : family === 'crypto' ? 'crypto/candle' : 'stock/candle';
  const url = new URL(`${BASE_URL}/${pathName}`);
  url.searchParams.set('symbol', normalized);
  url.searchParams.set('resolution', resolution);
  url.searchParams.set('from', String(from));
  url.searchParams.set('to', String(now));
  url.searchParams.set('token', apiKey);

  const response = await callFetchJson<FinnhubApiResponse>(url.toString());
  return parseCandles(response, family, symbol, timeframe, 'finnhub');
}

async function fetchFinnhubSnapshot(
  family: string,
  symbol: string,
  timeframes: string[],
  options: FinnhubSnapshotOptions = {},
): Promise<FinnhubCandle[]> {
  if (!Array.isArray(timeframes) || timeframes.length === 0) {
    return [];
  }

  const baseTimeframe = baseTimeframeFromRequested(timeframes);
  const historyDays = options.historyDays || options.days || 5;
  const startTime = options.startTime || null;
  const endTime = options.endTime || null;

  const baseCandles = await fetchFinnhubBaseCandles(family, symbol, baseTimeframe, historyDays, startTime, endTime);
  if (baseCandles.length === 0) return [];

  const output: FinnhubCandle[] = [];
  for (const timeframe of timeframes) {
    if (timeframe === baseTimeframe) {
      output.push(...baseCandles.map((candle) => ({ ...candle, timeframe, timestamp: candle.timestamp || new Date(candle.openTime ?? 0).toISOString() })));
      continue;
    }

    const bucketMs = intervalMs(timeframe);
    if (!bucketMs) continue;
    const baseBucketMs = intervalMs(baseTimeframe);
    if (baseBucketMs && bucketMs < baseBucketMs) {
      continue;
    }
    output.push(...aggregateCandles(baseCandles, timeframe, family, symbol, 'finnhub'));
  }

  return output.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

export { fetchFinnhubBaseCandles, fetchFinnhubSnapshot, normalizeSymbol };
