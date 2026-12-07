
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { fetchJson } = require('../common.ts') as import('../common.ts').CommonModule;

export interface BinanceCandle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BinanceLiveBar {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BinanceLiveFeedOptions {
  timeframe?: string;
  tsDir?: string | null;
  onBar?: ((symbol: string, bar: BinanceLiveBar) => void) | null;
  onError?: ((err: unknown) => void) | null;
  reconnectMs?: number;
  wsBaseUrl?: string;
}

async function fetchBinanceBaseCandles(
  symbol: string,
  limit: number = 1000,
  interval: string = '1d',
  startTime: number | null = null,
  endTime: number | null = null,
): Promise<BinanceCandle[]> {
  const MAX_PER_CALL = 1000;
  const allBars: BinanceCandle[] = [];
  let currentEndTime = endTime || Date.now();
  let remaining = limit;
  let calls = 0;
  // When startTime is provided (bounded window via fetchPaginated), a single API call
  // covers the chunk and the loop exits naturally via the break conditions below.
  // When startTime is absent (unbounded/legacy callers), cap at 600 to support
  // deep 5m backfills (5y = 526 calls) without an artificial 20-call ceiling.
  const MAX_CALLS = startTime ? 2 : 600;

  while (remaining > 0 && calls < MAX_CALLS) {
    const fetchLimit = Math.min(remaining, MAX_PER_CALL);
    const url = new URL('https://api.binance.com/api/v3/klines');
    url.searchParams.set('symbol', symbol.toUpperCase());
    url.searchParams.set('interval', interval);
    url.searchParams.set('limit', String(fetchLimit));
    if (startTime) url.searchParams.set('startTime', String(startTime));
    url.searchParams.set('endTime', String(currentEndTime));

    const rows = await fetchJson<Array<[number | string, number | string, number | string, number | string, number | string, number | string]>>(url.toString());
    if (!Array.isArray(rows) || rows.length === 0) break;

    const bars: BinanceCandle[] = rows.map((row) => {
      const [openTime, o, h, l, c, v] = row;
      return {
        openTime: Number(openTime),
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c),
        volume: Number(v),
      };
    });

    for (let i = 0; i < bars.length; i++) {
      allBars.push(bars[i]!);
    }
    remaining -= bars.length;
    calls++;

    // Move endTime back to just before the earliest bar fetched in this block
    currentEndTime = bars[0]!.openTime - 1;

    if (startTime && currentEndTime <= startTime) break;
    if (bars.length < fetchLimit) break; // No more historical data
  }

  if (allBars.length === 0) {
     throw new Error(`No Binance candles returned for ${symbol}`);
  }

  return allBars.sort((a, b) => a.openTime - b.openTime);
}

// Live WebSocket feed — writes closed klines to ts-index via mergeWriteBin
function startBinanceLiveFeed(symbols: string[], options: BinanceLiveFeedOptions = {}) {
  if (typeof WebSocket === 'undefined') {
    console.warn('[binance] WebSocket not available in this Node version — live feed disabled');
    return { stop() {} };
  }

  const {
    timeframe = '1m',
    tsDir = null,
    onBar = null,
    onError = null,
    reconnectMs = 5000,
    wsBaseUrl = 'wss://stream.binance.com:9443',
  } = options;
  const normalizedWsBase = wsBaseUrl.replace(/\/+$/, '');

  let stopped = false;
  let ws: WebSocket | null = null;

  function getStorageDir(): string {
    if (tsDir) return tsDir;
    const { STORAGE_TS_DIR } = require('../../../services/runtime/paths.ts') as { STORAGE_TS_DIR: string };
    return STORAGE_TS_DIR;
  }

  function connect(): void {
    if (stopped) return;

    const streams = symbols
      .map((s: string) => `${s.toLowerCase()}@kline_${timeframe}`)
      .join('/');
    const url = `${normalizedWsBase}/stream?streams=${streams}`;

    ws = new WebSocket(url);

    ws.onmessage = (event: MessageEvent) => {
      let msg: {
        data?: {
          s?: string;
          k?: {
            x?: boolean;
            t: number;
            o: string | number;
            h: string | number;
            l: string | number;
            c: string | number;
            v: string | number;
            s?: string;
          };
        };
      };
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }

      const k = msg && msg.data && msg.data.k;
      if (!k || k.x !== true) return; // only closed klines

      const bar: BinanceLiveBar = {
        timestamp: new Date(k.t).toISOString(),
        open: Number(k.o),
        high: Number(k.h),
        low: Number(k.l),
        close: Number(k.c),
        volume: Number(k.v),
      };

      const symbol = (msg.data?.s || k.s || '').toUpperCase();

      const { mergeWriteBin } = require('../../../research/contracts/analysis/validation.ts') as {
        mergeWriteBin: (dir: string, meta: Record<string, unknown>, bars: BinanceLiveBar[]) => void;
      };
      const dir = getStorageDir();
      const meta = { symbol, timeframe, family: 'crypto', provider: 'binance', count: 1 };
      try {
        mergeWriteBin(dir, meta, [bar]);
      } catch (err: unknown) {
        if (onError) onError(err);
        else console.error('[binance] mergeWriteBin error:', err);
      }

      if (onBar) onBar(symbol, bar);
    };

    ws.onerror = (event: Event) => {
      const err = (event as { error?: unknown }).error || new Error('WebSocket error');
      if (onError) onError(err);
      else console.error('[binance] WebSocket error:', err);
    };

    ws.onclose = () => {
      if (stopped) return;
      if (onError) onError(new Error('WebSocket closed — reconnecting'));
      setTimeout(connect, reconnectMs);
    };
  }

  connect();

  return {
    stop() {
      stopped = true;
      if (ws) {
        ws.onclose = null; // prevent reconnect loop
        ws.close();
        ws = null;
      }
    },
  };
}

export { fetchBinanceBaseCandles, startBinanceLiveFeed };
