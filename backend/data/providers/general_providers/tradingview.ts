
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
interface TradingViewQuotePayload {
  lp?: number;
  bid?: number;
  ask?: number;
  volume?: number;
  sector?: string | null;
  industry?: string | null;
  description?: string | null;
  local_description?: string | null;
}

interface TradingViewQuoteResult {
  symbol: string | undefined;
  exchange: string | undefined;
  full_symbol: string;
  provider: string;
  timestamp: string;
  price: number | undefined;
  bid: number | undefined;
  ask: number | undefined;
  volume: number | undefined;
  sector: string | null;
  industry: string | null;
  description: string | null;
  source: string;
}

interface TradingViewTicker {
  onData: (cb: (data: TradingViewQuotePayload) => void) => void;
  onError: (cb: (err: unknown) => void) => void;
  close: () => void;
}

interface TradingViewClient {
  Session: {
    Quote: new () => {
      Market: new (symbol: string) => TradingViewTicker;
    };
  };
  end: () => void;
}

interface TradingViewModule {
  getQuotes?: (opts: { symbols: string[]; timeout: number }) => Promise<Record<string, TradingViewQuotePayload>>;
  Client: new () => TradingViewClient;
}

let TradingView: TradingViewModule | null = null;
try { TradingView = require('@mathieuc/tradingview') as TradingViewModule; } catch { /* optional dep — not installed in all envs */ }

/**
 * Fetches real-time or delayed quotes and metadata (sector/industry) for a list of symbols.
 */
async function fetchTradingViewQuotes(symbols: string[]): Promise<TradingViewQuoteResult[]> {
  if (!TradingView) return [];
  if (!symbols || symbols.length === 0) return [];

  if (typeof TradingView.getQuotes === 'function') {
    const quotes = await TradingView.getQuotes({ symbols, timeout: 15000 }).catch((err: unknown) => {
      console.error('[TradingView] Quote fetch error:', err instanceof Error ? err.message : err);
      return {} as Record<string, TradingViewQuotePayload>;
    });
    return Object.entries(quotes).map(([fullSymbol, data]: [string, TradingViewQuotePayload]) => ({
      symbol: fullSymbol.split(':').pop(),
      exchange: fullSymbol.split(':')[0],
      full_symbol: fullSymbol,
      provider: 'tradingview',
      timestamp: new Date().toISOString(),
      price: data.lp,
      bid: data.bid,
      ask: data.ask,
      volume: data.volume,
      sector: data.sector || null,
      industry: data.industry || null,
      description: data.description || data.local_description || null,
      source: 'tradingview-ws'
    }));
  }

  const tv = TradingView;
  return new Promise((resolve) => {
    const client = new tv.Client();
    const results: TradingViewQuoteResult[] = [];
    let receivedCount = 0;

    // Timeout to prevent hanging
    const timeout = setTimeout(() => {
      client.end();
      resolve(results);
    }, 15000);

    symbols.forEach((symbol: string) => {
      const chart = new client.Session.Quote();
      const ticker = new chart.Market(symbol);

      ticker.onData((data: TradingViewQuotePayload) => {
        results.push({
          symbol: symbol.split(':').pop(),
          exchange: symbol.split(':')[0],
          full_symbol: symbol,
          provider: 'tradingview',
          timestamp: new Date().toISOString(),
          price: data.lp,
          bid: data.bid,
          ask: data.ask,
          volume: data.volume,
          sector: data.sector || null,
          industry: data.industry || null,
          description: data.description || null,
          source: 'tradingview-ws'
        });

        receivedCount++;
        ticker.close(); // Close this ticker once data is received

        if (receivedCount === symbols.length) {
          clearTimeout(timeout);
          client.end();
          resolve(results);
        }
      });

      ticker.onError((err: unknown) => {
        console.error(`[TradingView] Error for ${symbol}:`, err);
        receivedCount++;
        if (receivedCount === symbols.length) {
          clearTimeout(timeout);
          client.end();
          resolve(results);
        }
      });
    });
  });
}

export { fetchTradingViewQuotes };
