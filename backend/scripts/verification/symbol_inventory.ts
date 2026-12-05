#!/usr/bin/env node

const { loadConfig } = require('../data_ops/ingest_market_data.ts') as {
  loadConfig: () => Promise<Record<string, unknown>>;
};
const { normalizeSymbol, inferFamily } = require('../../data/ingestion/symbols/quote_router.ts') as {
  normalizeSymbol: (symbol: string, family: string) => string;
  inferFamily: (symbol: string, family: string) => string;
};

interface InventoryBlock {
  symbols?: string[];
  providers?: string[];
  timeframes?: string[];
  enabled?: boolean;
}

interface InventoryRow {
  family: string;
  inferred_family: string;
  symbol: string;
  normalized_symbol: string;
  providers: string[];
  timeframes: string[];
  enabled: boolean;
}

function flattenInventory(config: Record<string, unknown>): InventoryRow[] {
  const sources = (config.sources && typeof config.sources === 'object' ? config.sources : config) as Record<string, unknown>;
  const rows: InventoryRow[] = [];
  for (const [family, rawBlock] of Object.entries(sources)) {
    if (!rawBlock || typeof rawBlock !== 'object') continue;
    const block = rawBlock as InventoryBlock;
    if (!Array.isArray(block.symbols)) continue;
    for (const symbol of block.symbols) {
      rows.push({
        family,
        inferred_family: inferFamily(symbol, family),
        symbol,
        normalized_symbol: normalizeSymbol(symbol, family),
        providers: block.providers || [],
        timeframes: block.timeframes || [],
        enabled: Boolean(block.enabled),
      });
    }
  }
  return rows;
}

async function main(): Promise<void> {
  const config = await loadConfig();
  const rows = flattenInventory(config);
  const families = [...new Set(rows.map((row) => row.family))].sort();
  console.log(JSON.stringify({
    families,
    symbol_count: rows.length,
    rows,
  }, null, 2));
}

main().catch((error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
