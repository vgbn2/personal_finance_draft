'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const { buildRecordedAppleShadow } = require('./equity_3m_shadow.ts') as {
  buildRecordedAppleShadow: () => { rows?: any[]; [key: string]: any };
};
const { buildAllRecordedFamilyShadows } = require('./recorded_family_shadows.ts') as {
  buildAllRecordedFamilyShadows: () => Array<{ rows?: any[]; [key: string]: any }>;
};

export interface ShadowRow {
  decision_state: string;
  composite_strength: number;
  asset_descriptor: {
    symbol: string;
    family?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface ShadowEnvelope {
  ok: boolean;
  fixture_id: string;
  generated_at?: string;
  provenance?: {
    retrieved_at?: string;
    fetch_status?: string;
    sec?: { fetch_status?: string };
    [key: string]: unknown;
  };
  rows?: ShadowRow[];
}

const ALL_RECORDED_FIXTURE_ID = 'all-recorded';
const STATE_RANK: Readonly<Record<string, number>> = Object.freeze({ eligible: 0, degraded: 1, excluded: 2 });

function rankShadowRows(rows: ShadowRow[]): ShadowRow[] {
  return rows.slice().sort((left, right) => {
    const stateOrder = (STATE_RANK[left.decision_state] ?? 99) - (STATE_RANK[right.decision_state] ?? 99);
    if (stateOrder) return stateOrder;
    const strengthOrder = right.composite_strength - left.composite_strength;
    if (strengthOrder) return strengthOrder;
    return left.asset_descriptor.symbol.localeCompare(right.asset_descriptor.symbol);
  });
}

function buildAllRecordedShadowCatalog() {
  const equity = buildRecordedAppleShadow() as unknown as ShadowEnvelope;
  const families = buildAllRecordedFamilyShadows() as unknown as ShadowEnvelope[];
  const envelopes: ShadowEnvelope[] = [equity, ...families];
  const rows = rankShadowRows(envelopes.flatMap((item) => item.rows || []));
  return {
    ok: envelopes.every((item) => item.ok), type: 'analysis_shadow_catalog', schema_version: 3,
    generated_at: envelopes.map((item) => item.generated_at || item.provenance?.retrieved_at).filter((value): value is string => Boolean(value)).sort().at(-1),
    fixture_id: ALL_RECORDED_FIXTURE_ID, research_only: true, decision_ready: false,
    filters: { family: null, symbol: null, state: null },
    counts: {
      rows: rows.length,
      eligible: rows.filter((row) => row.decision_state === 'eligible').length,
      degraded: rows.filter((row) => row.decision_state === 'degraded').length,
      excluded: rows.filter((row) => row.decision_state === 'excluded').length,
      recorded_provider_envelopes: envelopes.length,
    },
    rows,
    provider_status: envelopes.map((item) => ({ fixture_id: item.fixture_id, ok: item.ok, fetch_status: item.provenance?.fetch_status || item.provenance?.sec?.fetch_status || 'recorded' })),
  };
}

function filterShadowCatalog(
  catalog: ReturnType<typeof buildAllRecordedShadowCatalog>,
  { family = '', symbol = '', state = '' }: { family?: string; symbol?: string; state?: string } = {},
) {
  const familyAliases: Readonly<Record<string, string>> = { equities: 'equity', crypto: 'cryptoasset', fx: 'fx_pair', indices: 'index', commodities: 'commodity' };
  const normalizedFamily = familyAliases[family] || family;
  const rows = rankShadowRows(catalog.rows.filter((row) => (!normalizedFamily || row.asset_descriptor.family === normalizedFamily)
    && (!symbol || row.asset_descriptor.symbol === symbol.toUpperCase())
    && (!state || row.decision_state === state)));
  return { ...catalog, filters: { family: normalizedFamily || null, symbol: symbol ? symbol.toUpperCase() : null, state: state || null }, counts: { ...catalog.counts, rows: rows.length, eligible: rows.filter((row) => row.decision_state === 'eligible').length, degraded: rows.filter((row) => row.decision_state === 'degraded').length, excluded: rows.filter((row) => row.decision_state === 'excluded').length }, rows };
}

export { ALL_RECORDED_FIXTURE_ID, buildAllRecordedShadowCatalog, filterShadowCatalog, rankShadowRows };
