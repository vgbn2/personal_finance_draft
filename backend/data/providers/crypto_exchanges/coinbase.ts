
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { fetchJson } = require('../common.ts') as import('../common.ts').CommonModule;

const COINBASE_PRODUCTS: Record<string, string> = {
  BTCUSDT: 'BTC-USD',
  ETHUSDT: 'ETH-USD',
  BNBUSDT: 'BNB-USD',
  SOLUSDT: 'SOL-USD',
  XRPUSDT: 'XRP-USD',
  DOGEUSDT: 'DOGE-USD',
  SUIUSDT: 'SUI-USD',
  ADAUSDT: 'ADA-USD',
};

const COINBASE_GRANULARITY: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

interface CoinbaseCandle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

async function fetchCoinbaseBaseCandles(
  symbol: string,
  limit: number = 300,
  interval: string = '1d',
  startTs: number | null = null,
  endTs: number | null = null,
): Promise<CoinbaseCandle[]> {
  const product = COINBASE_PRODUCTS[String(symbol).toUpperCase()] || symbol;
  const granularity = COINBASE_GRANULARITY[interval] ?? 86400;
  const url = new URL(`https://api.exchange.coinbase.com/products/${product}/candles`);
  url.searchParams.set('granularity', String(granularity));
  if (startTs !== null && Number.isFinite(startTs)) url.searchParams.set('start', new Date(startTs).toISOString());
  if (endTs !== null && Number.isFinite(endTs)) url.searchParams.set('end', new Date(endTs).toISOString());
  if ((startTs === null || !Number.isFinite(startTs)) && (endTs === null || !Number.isFinite(endTs)) && Number.isFinite(limit)) {
    const end = Date.now();
    const start = end - (limit * granularity * 1000);
    url.searchParams.set('start', new Date(start).toISOString());
    url.searchParams.set('end', new Date(end).toISOString());
  }

  const rows = await fetchJson<Array<[number, number, number, number, number, number]>>(url.toString());
  return rows.map((r) => ({
    openTime: r[0] * 1000,
    open: r[3],
    high: r[2],
    low: r[1],
    close: r[4],
    volume: r[5],
  })).sort((a, b) => a.openTime - b.openTime);
}

export { fetchCoinbaseBaseCandles };
