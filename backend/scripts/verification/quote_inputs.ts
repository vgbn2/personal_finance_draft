#!/usr/bin/env node

interface ExternalQuoteRecord {
  provider?: string;
  [key: string]: unknown;
}

const { loadConfig, loadExternalQuoteInputs, dedupePreferredMarketQuotes } = require('../data_ops/ingest_market_data.ts') as {
  loadConfig: () => Promise<{ quote_feeds?: { enabled?: boolean; providers?: string[] } }>;
  loadExternalQuoteInputs: (config: Record<string, unknown>) => Promise<{ records: ExternalQuoteRecord[]; errors: unknown[] }>;
  dedupePreferredMarketQuotes: (records: ExternalQuoteRecord[]) => { records: ExternalQuoteRecord[] };
};

async function main(): Promise<void> {
  const config = await loadConfig();
  const imported = await loadExternalQuoteInputs(config);
  const deduped = dedupePreferredMarketQuotes(imported.records);
  const providers = (config.quote_feeds?.providers || ['headway_mt5', 'mt5', 'webull']).map((provider) => {
    const upper = String(provider).toUpperCase();
    const sovKey = `SOVEREIGN_${upper}_QUOTES_PATH`;
    const baseKey = `${upper}_QUOTES_PATH`;
    return {
      provider,
      configured: Boolean(process.env[sovKey] || process.env[baseKey]),
      env_key: process.env[sovKey] ? sovKey : (process.env[baseKey] ? baseKey : null),
      records: imported.records.filter((record) => record.provider === provider).length,
    };
  });

  console.log(JSON.stringify({
    enabled: Boolean(config.quote_feeds?.enabled),
    providers,
    total_records: imported.records.length,
    deduped_records: deduped.records.length,
    errors: imported.errors,
    sample_records: imported.records.slice(0, 10),
    sample_deduped: deduped.records.slice(0, 10),
  }, null, 2));
}

main().catch((error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
