
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { fetchCoinGeckoMcapSeries } = require('../providers/crypto_exchanges/coingecko.ts') as {
  fetchCoinGeckoMcapSeries: (symbol: string, days: number) => Promise<Map<string, number>>;
};

const DEFAULT_UNIVERSE = [
  'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX',
  'LINK', 'TRX', 'DOT', 'SUI', 'NEAR', 'POL',
];
const DEFAULT_STABLECOINS = ['USDT', 'USDC', 'DAI'];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CryptoAggregateOptions {
  universe?: string[];
  stablecoins?: string[];
  days?: number;
  throttleMs?: number;
  minCoins?: number;
  fetchMcapSeries?: (symbol: string, days: number) => Promise<Map<string, number>>;
}

async function buildCryptoAggregateSeries(opts: CryptoAggregateOptions = {}) {
  const universe = opts.universe || DEFAULT_UNIVERSE;
  const stablecoins = opts.stablecoins || DEFAULT_STABLECOINS;
  const days = opts.days || 365;
  const throttleMs = opts.throttleMs != null ? opts.throttleMs : 1500;
  const minCoins = opts.minCoins || Math.ceil(universe.length / 2);
  const fetchMcap = opts.fetchMcapSeries || fetchCoinGeckoMcapSeries;

  const all = [...new Set([...universe, ...stablecoins])];
  const stableSet = new Set(stablecoins.map((s) => s.toUpperCase()));
  const universeSet = new Set(universe.map((s) => s.toUpperCase()));

  const seriesBySymbol = new Map<string, Map<string, number>>();
  const errors: Array<{ symbol: string; error: string }> = [];
  for (let i = 0; i < all.length; i += 1) {
    const sym = all[i]!;
    try {
      seriesBySymbol.set(sym.toUpperCase(), await fetchMcap(sym, days));
    } catch (err) {
      errors.push({ symbol: sym, error: err instanceof Error ? err.message : String(err) });
    }
    if (throttleMs && i < all.length - 1) await sleep(throttleMs);
  }

  const dates = new Set<string>();
  for (const m of seriesBySymbol.values()) for (const d of m.keys()) dates.add(d);

  const total: Array<{ date: string; value: number }> = [];
  const dominance: Array<{ date: string; value: number }> = [];
  const stable: Array<{ date: string; value: number }> = [];
  for (const date of [...dates].sort()) {
    let totalMcap = 0;
    let stableMcap = 0;
    let coinCount = 0;
    let btcMcap: number | null = null;
    for (const [sym, m] of seriesBySymbol) {
      const v = m.get(date);
      if (v === undefined || !Number.isFinite(v)) continue;
      totalMcap += v;
      if (sym === 'BTC') btcMcap = v;
      if (stableSet.has(sym)) stableMcap += v;
      if (universeSet.has(sym)) coinCount += 1;
    }
    if (btcMcap == null || coinCount < minCoins || totalMcap <= 0) continue;
    total.push({ date, value: totalMcap });
    dominance.push({ date, value: btcMcap / totalMcap });
    stable.push({ date, value: stableMcap });
  }

  return {
    total_mcap: total,
    btc_dominance: dominance,
    stablecoin_mcap: stable,
    meta: {
      universe,
      stablecoins,
      days,
      coins_fetched: seriesBySymbol.size,
      days_emitted: total.length,
      errors,
    },
  };
}

export { DEFAULT_UNIVERSE, DEFAULT_STABLECOINS, buildCryptoAggregateSeries };
