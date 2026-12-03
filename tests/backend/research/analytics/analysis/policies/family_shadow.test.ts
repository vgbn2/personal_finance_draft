import assert from 'node:assert/strict';
import test from 'node:test';
import { ENERGY_3M_V1, FX_3M_V1, INDEX_3M_V1, NATIVE_CHAIN_3M_V1, DEFI_PROTOCOL_3M_V1 } from '../../../../../../backend/research/analytics/analysis/policies/family_policies_v1.ts';
import { composeFamilyShadow } from '../../../../../../backend/research/analytics/analysis/policies/family_shadow.ts';
import type { AssetDescriptor, FactorResult } from '../../../../../../backend/research/contracts/analysis/index.ts';

const now = '2026-07-10T00:00:00.000Z';
const assetDescriptor: AssetDescriptor = {
  asset_id: 'fx_pair:EURUSD', symbol: 'EURUSD', family: 'fx_pair', subtype: 'fx_pair', market: 'FX',
  quote_currency: 'USD', region: 'global', provider_ids: {},
};
function factor(domain: FactorResult['domain'], score: number): FactorResult {
  return { domain, score, strength: Math.abs(score), coverage: 1, quality: 'verified', data_as_of: now, valid_until: '2026-08-30T00:00:00.000Z', evidence_ids: [`recorded:${domain}`], drivers: [`recorded ${domain}`] };
}

test('family policy literals remain research-only and shadow scores retain declared coverage', () => {
  assert.deepEqual([FX_3M_V1.id, INDEX_3M_V1.id, ENERGY_3M_V1.id, NATIVE_CHAIN_3M_V1.id, DEFI_PROTOCOL_3M_V1.id], ['fx', 'index', 'energy', 'native_chain', 'defi_protocol']);
  for (const policy of [FX_3M_V1, INDEX_3M_V1, ENERGY_3M_V1, NATIVE_CHAIN_3M_V1, DEFI_PROTOCOL_3M_V1]) {
    assert.equal(policy.version, '3m-v1-shadow');
    assert.equal(policy.research_only, true);
    assert.equal(policy.decision_ready, false);
  }
  const result = composeFamilyShadow({ assetDescriptor, factors: [factor('technical', 0.4), factor('data_quality', 0.5)], policy: FX_3M_V1, now });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.policy.research_only, true);
  assert.equal(result.policy.decision_ready, false);
  assert.equal(result.scorecard_row.coverage, 0.35);
  assert.equal(result.scorecard_row.decision_state, 'excluded');
  assert.ok(result.scorecard_row.exclusion_reasons.includes('missing required macro factor'));
  assert.ok(Math.abs(result.scorecard_row.composite_strength - 0.15) < 1e-12);
});
