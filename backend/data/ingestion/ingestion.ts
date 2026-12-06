
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const {
  fetchBinanceBaseCandles,
  fetchYahooBaseCandles,
  fetchFrankfurterFx,
  fetchFredLatest,
  fetchAlternativeMeFearGreed,
} = require('../providers/index.ts') as {
  fetchBinanceBaseCandles: (symbol: string, limit: number, tf: string) => Promise<unknown>;
  fetchYahooBaseCandles: (symbol: string, tf: string) => Promise<unknown>;
  fetchFrankfurterFx: (symbol: string) => Promise<Record<string, unknown>>;
  fetchFredLatest: (symbol: string) => Promise<Record<string, unknown>>;
  fetchAlternativeMeFearGreed: () => Promise<Record<string, unknown>>;
};
const { validateIngestRecord, quarantineRecord } = require('./validation/quarantine.ts') as {
  validateIngestRecord: (record: unknown, family: string) => { valid: boolean; reason?: string; error?: string };
  quarantineRecord: (record: unknown, reason: string | undefined, error: string | undefined, opts: Record<string, unknown>) => void;
};

interface FamilyManifestItem {
  id: string;
  fetcher: (provider: unknown, symbol: string, timeframe: string) => Promise<unknown>;
}

const FAMILIES_MANIFEST: FamilyManifestItem[] = [
  { id: 'equities', fetcher: async (_p, s, t) => fetchYahooBaseCandles(s, t) },
  { id: 'crypto', fetcher: async (_p, s, t) => fetchBinanceBaseCandles(s, 1000, t) },
  { id: 'fx', fetcher: async (_p, s) => [await fetchFrankfurterFx(s)] },
  { id: 'macro', fetcher: async (_p, s) => [await fetchFredLatest(s)] },
  { id: 'sentiment', fetcher: async () => [await fetchAlternativeMeFearGreed()] },
];

async function runIngestBatch(
  config: Record<string, { enabled?: boolean; symbols?: string[]; providers?: unknown[]; timeframes?: string[] }>,
  options: { family?: string; quarantineDir?: string } = {},
) {
  const snapshot: {
    mode: string;
    fetched_at: string;
    sources: Array<Record<string, unknown>>;
    errors: Array<{ family: string; message: string }>;
    provider_checks: Array<{ family: string; provider: unknown; status: string }>;
    quarantine_count: number;
  } = {
    mode: 'live',
    fetched_at: new Date().toISOString(),
    sources: [],
    errors: [],
    provider_checks: [],
    quarantine_count: 0,
  };

  for (const family of FAMILIES_MANIFEST) {
    if (options.family && options.family !== family.id) continue;
    const section = config[family.id];
    if (!section || !section.enabled) continue;

    for (const symbol of section.symbols || ['default']) {
      try {
        const records = await family.fetcher(section.providers?.[0], symbol, section.timeframes?.[0] || '1d');
        const list = Array.isArray(records) ? records : (records ? [records] : []);
        const validRecords: Array<Record<string, unknown>> = [];
        for (const r of list) {
          const validation = validateIngestRecord(r, family.id);
          if (validation.valid && r && typeof r === 'object') {
            validRecords.push({ ...(r as Record<string, unknown>), family: family.id, symbol });
          } else {
            quarantineRecord(r, validation.reason, validation.error, {
              family: family.id,
              symbol,
              storageDir: options.quarantineDir,
            });
            snapshot.quarantine_count += 1;
          }
        }
        snapshot.sources.push(...validRecords);
        snapshot.provider_checks.push({ family: family.id, provider: section.providers?.[0], status: 'ok' });
      } catch (e) {
        snapshot.errors.push({ family: family.id, message: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  return snapshot;
}

export { FAMILIES_MANIFEST, runIngestBatch };
