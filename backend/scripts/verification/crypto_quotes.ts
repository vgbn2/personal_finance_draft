#!/usr/bin/env node

const { loadConfig, fetchCryptoSnapshot } = require('../data_ops/ingest_market_data.ts') as {
  loadConfig: () => Promise<{
    crypto?: {
      enabled?: boolean;
      symbols?: string[];
      providers?: string[];
      timeframes?: string[];
    };
  }>;
  fetchCryptoSnapshot: (provider: string, symbol: string, timeframes: string[]) => Promise<unknown[]>;
};

async function main(): Promise<void> {
  const config = await loadConfig();
  const crypto = config.crypto || {};
  const symbols = Array.isArray(crypto.symbols) ? crypto.symbols.slice(0, 5) : [];
  const providers = Array.isArray(crypto.providers) ? crypto.providers : [];
  const timeframes = Array.isArray(crypto.timeframes) && crypto.timeframes.length ? crypto.timeframes : ['5m'];
  const samples: Array<Record<string, unknown>> = [];

  for (const symbol of symbols) {
    for (const provider of providers) {
      try {
        const records = await fetchCryptoSnapshot(provider, symbol, timeframes);
        samples.push({
          family: 'crypto',
          provider,
          symbol,
          record_count: records.length,
          sample: records.slice(0, 3),
        });
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        samples.push({
          family: 'crypto',
          provider,
          symbol,
          error: err.message,
        });
      }
    }
  }

  console.log(JSON.stringify({
    enabled: Boolean(crypto.enabled),
    providers,
    symbols,
    timeframes,
    samples,
  }, null, 2));
}

main().catch((error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
