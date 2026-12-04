const {
  fetchFinnhubSnapshot,
  fetchTwelveDataSnapshot,
  fetchFredHistory,
  fetchFredLatest,
  fetchNasaPowerWeather,
  fetchAlternativeMeFearGreed,
  fetchWorldBankHistory,
  fetchWorldBankLatest,
  fetchFrankfurterHistory,
  fetchFrankfurterFx,
  fetchEcbFx,
  fetchEcbHistory,
} = require('../../../data/providers/index.ts');

const {
  fetchPolymarketMarkets,
  fetchPolymarketHistoricalPrices,
  fetchKalshiPredictionMarket,
} = require('./providers/prediction.ts');

type AnyRecord = Record<string, any>;
type ManifestFetcher = (
  p: string,
  s: string,
  t: string[],
  cfg: AnyRecord,
  opts?: AnyRecord,
) => Promise<AnyRecord[]>;

interface FamilyManifestEntry {
  id: string;
  configKey: string;
  itemsKey: string | null;
  availability?: { status: string; provider: string };
  fetcher: ManifestFetcher;
}

// These cross back into index.js (the "not extractable" snapshot fetchers + the two
// resolver helpers, which are tangled with provider-chain logic that stays put). index.js
// requires this module at its own top level, so a top-level require here would be
// circular — lazy-require on every call instead (cheap: Node caches the module).
function fetchEquityOrIndexSnapshot(...args: unknown[]): Promise<AnyRecord[]> {
  return require('./index.ts').fetchEquityOrIndexSnapshot(...args);
}
function fetchCommoditySnapshot(...args: unknown[]): Promise<AnyRecord[]> {
  return require('./index.ts').fetchCommoditySnapshot(...args);
}
function fetchFxSnapshot(...args: unknown[]): Promise<AnyRecord[]> {
  return require('./index.ts').fetchFxSnapshot(...args);
}
function fetchCryptoSnapshot(...args: unknown[]): Promise<AnyRecord[]> {
  return require('./index.ts').fetchCryptoSnapshot(...args);
}
function fetchYahooOptionsSnapshot(...args: unknown[]): Promise<AnyRecord[]> {
  return require('./index.ts').fetchYahooOptionsSnapshot(...args);
}
function resolveFredSeries(...args: unknown[]): string | null {
  return require('./index.ts').resolveFredSeries(...args);
}
function resolveWorldBankIndicator(...args: unknown[]): string | null {
  return require('./index.ts').resolveWorldBankIndicator(...args);
}

function notImplementedProvider(provider: string, family: string): never {
  const err = new Error(`${provider} ${family} provider is not implemented`) as Error & {
    code?: string;
    provider?: string;
    family?: string;
  };
  err.code = 'not_implemented';
  err.provider = provider;
  err.family = family;
  throw err;
}

// Provider adapters that still need full extraction share this narrow boundary.
async function fetchOpenSkyRegion(_region?: string): Promise<never> { return notImplementedProvider('opensky', 'flight'); }
async function fetchBlockchairStats(_chain?: string): Promise<never> { return notImplementedProvider('blockchair', 'crypto_tx'); }
async function fetchBlockchairOnchain(_chain?: string): Promise<never> { return notImplementedProvider('blockchair', 'onchain'); }
async function fetchSecHoldingsSnapshot(_symbol?: string, _cfg?: AnyRecord): Promise<never> { return notImplementedProvider('sec', 'holdings'); }
async function fetchSpGlobalFlashPmi(): Promise<never> { return notImplementedProvider('spglobal', 'pmi'); }
async function fetchFxApiFx(_symbol?: string): Promise<never> { return notImplementedProvider('fxapi', 'fx'); }
async function fetchYahooBreadthProxy(_metric?: string, _cfg?: AnyRecord): Promise<never> { return notImplementedProvider('yahoo', 'breadth'); }

const FAMILIES_MANIFEST: FamilyManifestEntry[] = [
  { id: 'equities', configKey: 'equities', itemsKey: 'symbols', fetcher: async (p, s, t, cfg, opts) => {
        if (p === 'tradingview') {
          const { fetchTradingViewQuotes } = require('../../../data/providers/general_providers/tradingview.ts');
          return fetchTradingViewQuotes([s]);
        }
        if (p === 'finnhub') return fetchFinnhubSnapshot('equities', s, t, opts);
        if (p === 'twelve') return fetchTwelveDataSnapshot('equities', s, t, opts);
        return fetchEquityOrIndexSnapshot('equities', p, s, t, cfg, opts);
      }
    },
  { id: 'indices', configKey: 'indices', itemsKey: 'symbols', fetcher: async (p, s, t, cfg, opts) => {
        if (p === 'tradingview') {
          const { fetchTradingViewQuotes } = require('../../../data/providers/general_providers/tradingview.ts');
          return fetchTradingViewQuotes([s]);
        }
        if (p === 'twelve') return fetchTwelveDataSnapshot('indices', s, t, opts);
        if (p === 'fred') {
          const id = resolveFredSeries('indices', s, cfg);
          if (!id) throw new Error(`No FRED series mapping for ${s}`);
          if (opts?.historyDays) {
              const records = await fetchFredHistory(id, opts.historyDays);
            return records.map((r: AnyRecord) => ({ ...r, family: 'indices', symbol: s }));
        }
        return [{ ...await fetchFredLatest(id), family: 'indices', symbol: s }];
      }
      return fetchEquityOrIndexSnapshot('indices', p, s, t, cfg, opts);
    }
  },
  { id: 'commodities', configKey: 'commodities', itemsKey: 'symbols', fetcher: async (p, s, t, cfg, opts) => {
        if (p === 'tradingview') {
          const { fetchTradingViewQuotes } = require('../../../data/providers/general_providers/tradingview.ts');
          return fetchTradingViewQuotes([s]);
        }
        if (p === 'twelve') return fetchTwelveDataSnapshot('commodities', s, t, opts);
        return fetchCommoditySnapshot('commodities', p, s, t, cfg, opts);
      }
    },
  { id: 'fx', configKey: 'fx', itemsKey: 'symbols', fetcher: async (p, s, t, cfg, opts) => {
      if (p === 'tradingview') {
        const { fetchTradingViewQuotes } = require('../../../data/providers/general_providers/tradingview.ts');
        return fetchTradingViewQuotes([s]);
      }
        if (p === 'yahoo') return fetchFxSnapshot('fx', p, s, t, cfg, opts);
        if (p === 'frankfurter') {
          if (opts?.historyDays) {
            return fetchFrankfurterHistory(s, opts.historyDays);
          }
          return [await fetchFrankfurterFx(s)];
        }
        if (p === 'finnhub') return fetchFinnhubSnapshot('fx', s, t, opts);
        if (p === 'twelve') return fetchTwelveDataSnapshot('fx', s, t, opts);
        if (p === 'fxapi') return [await fetchFxApiFx(s)];
        if (p === 'ecb') {
          if (opts?.historyDays) {
            return fetchEcbHistory(s, opts.historyDays);
          }
          return [await fetchEcbFx(s)];
        }
        return [await fetchEcbFx(s)];
      }
    },
  { id: 'crypto', configKey: 'crypto', itemsKey: 'symbols', fetcher: async (p, s, t, cfg, opts) => {
        if (p === 'tradingview') {
          const { fetchTradingViewQuotes } = require('../../../data/providers/general_providers/tradingview.ts');
          return fetchTradingViewQuotes([s]);
        }
        if (p === 'finnhub') return fetchFinnhubSnapshot('crypto', s, t, opts);
        if (p === 'twelve') return fetchTwelveDataSnapshot('crypto', s, t, opts);
        return fetchCryptoSnapshot(p, s, t, 'crypto', opts);
      }
    },
  { id: 'pmi', configKey: 'pmi', itemsKey: 'series', availability: { status: 'not_implemented', provider: 'spglobal' }, fetcher: async (p, s, t, cfg) => fetchSpGlobalFlashPmi() },
  { id: 'macro', configKey: 'macro', itemsKey: 'series', fetcher: async (p, s, t, cfg, opts) => {
      const id = resolveFredSeries('macro', s, cfg);
      if (!id) throw new Error(`No FRED series mapping for ${s}`);
      if (opts?.historyDays) {
        const records = await fetchFredHistory(id, opts.historyDays);
        return records.map((r: AnyRecord) => ({ ...r, family: 'macro', series: s }));
      }
      return [{ ...await fetchFredLatest(id), family: 'macro', series: s }];
    }
  },
  { id: 'weather', configKey: 'weather', itemsKey: 'locations', fetcher: (_p, s, _t, _cfg) => fetchNasaPowerWeather(s).then((r: AnyRecord) => [r]) },
  { id: 'flight', configKey: 'flight', itemsKey: 'regions', availability: { status: 'not_implemented', provider: 'opensky' }, fetcher: (_p, s, _t, _cfg) => fetchOpenSkyRegion(s).then((r: AnyRecord) => [r]) },
  { id: 'crypto_tx', configKey: 'crypto_tx', itemsKey: 'chains', availability: { status: 'not_implemented', provider: 'blockchair' }, fetcher: (_p, s, _t, _cfg) => fetchBlockchairStats(s).then((r: AnyRecord) => [r]) },
  { id: 'sentiment', configKey: 'sentiment', itemsKey: null, fetcher: (_p, _s, _t, _cfg) => fetchAlternativeMeFearGreed().then((r: AnyRecord) => [r]) },
  { id: 'holdings', configKey: 'holdings', itemsKey: 'symbols', availability: { status: 'not_implemented', provider: 'sec' }, fetcher: (_p, s, _t, cfg) => fetchSecHoldingsSnapshot(s, cfg).then((r: AnyRecord) => [r]) },
  { id: 'reserves', configKey: 'reserves', itemsKey: 'countries', fetcher: async (p, s, t, cfg, opts) => {
      const results: AnyRecord[] = [];
      for (const m of cfg.reserves.metrics) {
        const indicator = resolveWorldBankIndicator(m, cfg);
        if (opts?.historyDays) {
          const records = await fetchWorldBankHistory(s, indicator, opts.historyDays);
          results.push(...records.map((r: AnyRecord) => ({ ...r, family: 'reserves', country: s, metric: m })));
        } else {
          results.push({ ...await fetchWorldBankLatest(s, indicator, cfg), family: 'reserves', country: s, metric: m });
        }
      }
      return results;
    }
  },
  { id: 'onchain', configKey: 'onchain', itemsKey: 'chains', availability: { status: 'not_implemented', provider: 'blockchair' }, fetcher: (_p, s, _t, _cfg) => fetchBlockchairOnchain(s).then((r: AnyRecord) => [r]) },
  { id: 'breadth', configKey: 'breadth', itemsKey: 'metrics', availability: { status: 'not_implemented', provider: 'yahoo' }, fetcher: (_p, s, _t, cfg) => fetchYahooBreadthProxy(s, cfg).then((r: AnyRecord) => [r]) },
  { id: 'prediction_market', configKey: 'prediction_market', itemsKey: 'events', fetcher: async (p, s, t, cfg, opts) => {
      if (p === 'polymarket') {
        if (opts?.historyDays || opts?.history || opts?.backfill) {
          return fetchPolymarketHistoricalPrices(s, cfg, opts);
        }
        return fetchPolymarketMarkets(s, cfg, opts);
      }
      if (opts?.historyDays || opts?.history || opts?.backfill) {
        return notImplementedProvider('kalshi', 'prediction_market_history');
      }
      const record = await fetchKalshiPredictionMarket(s, cfg);
      return record ? [record] : [];
    }
  },
];

const OPTIONS_MANIFEST: FamilyManifestEntry[] = [
  { id: 'equities_options', configKey: 'equities_options', itemsKey: 'underlyings', fetcher: (p, s, _t, _cfg) => fetchYahooOptionsSnapshot('equities_options', p, s) },
  { id: 'stock_options', configKey: 'stock_options', itemsKey: 'underlyings', fetcher: (p, s, _t, _cfg) => fetchYahooOptionsSnapshot('stock_options', p, s) },
];

function getIngestFamilyAvailability(familyId: string) {
  const family = FAMILIES_MANIFEST.find((entry) => entry.id === familyId);
  if (!family || !family.availability) return null;
  return {
    available: false,
    family: family.id,
    ...family.availability,
  };
}

module.exports = {
  notImplementedProvider,
  fetchOpenSkyRegion,
  fetchBlockchairStats,
  fetchBlockchairOnchain,
  fetchSecHoldingsSnapshot,
  fetchSpGlobalFlashPmi,
  fetchEcbFx,
  fetchFxApiFx,
  fetchYahooBreadthProxy,
  getIngestFamilyAvailability,
  FAMILIES_MANIFEST,
  OPTIONS_MANIFEST,
};
