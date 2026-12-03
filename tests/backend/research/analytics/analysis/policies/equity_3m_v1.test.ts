import assert from 'node:assert/strict';
import test from 'node:test';
import artifact from '../../../../../../backend/research/analytics/analysis/fixtures/sec_companyfacts_aapl_recorded.json' with { type: 'json' };
import { POLICY, composeEquity3mShadow } from '../../../../../../backend/research/analytics/analysis/policies/equity_3m_v1.ts';
import { buildSecFundamentalFactor, normalizeSecCompanyFacts } from '../../../../../../backend/research/analytics/analysis/analyzers/sec_companyfacts.ts';
import type { AssetDescriptor, FactorResult } from '../../../../../../backend/research/contracts/analysis/index.ts';

const AS_OF = '2026-07-10T00:00:00.000Z';
const assetDescriptor: AssetDescriptor = {
  asset_id: 'equity:US:AAPL', symbol: 'AAPL', family: 'equity', subtype: 'common_stock',
  market: 'US', sector: 'technology', quote_currency: 'USD', region: 'US', provider_ids: { sec_cik: '0000320193' },
};
function factor(domain: FactorResult['domain'], score: number, quality: FactorResult['quality'] = 'verified'): FactorResult {
  return {
    domain, score, strength: Math.abs(score) || 0.5, coverage: 1, quality,
    data_as_of: AS_OF, valid_until: '2026-08-30T00:00:00.000Z', evidence_ids: [`recorded:${domain}:AAPL`], drivers: [`recorded ${domain} fixture`],
  };
}

test('equity 3m policy composes without renormalizing missing weight', () => {
  const normalized = normalizeSecCompanyFacts(artifact, { asOf: artifact.provenance.retrieved_at });
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  const built = buildSecFundamentalFactor(normalized, { asOf: artifact.provenance.retrieved_at });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const fundamental = built.factor_result;
  const factors = [factor('technical', 0.4), fundamental, factor('macro', 0.1, 'estimated'), factor('data_quality', 0.8)];
  const composed = composeEquity3mShadow({ assetDescriptor, factors, now: AS_OF });
  assert.equal(composed.ok, true);
  if (!composed.ok) return;
  assert.equal(composed.policy.research_only, true);
  assert.equal(composed.policy.decision_ready, false);
  assert.equal(composed.scorecard_row.coverage, 0.95);
  assert.equal(composed.scorecard_row.decision_state, 'eligible');
  const expected = 0.4 * (POLICY.weights.technical ?? 0) + fundamental.score * (POLICY.weights.fundamental ?? 0) + 0.1 * (POLICY.weights.macro ?? 0) + 0.8 * (POLICY.weights.data_quality ?? 0);
  assert.ok(Math.abs(composed.scorecard_row.composite_strength - expected) < 1e-12);
  const excluded = composeEquity3mShadow({ assetDescriptor, factors: factors.filter((item) => item.domain !== 'fundamental'), now: AS_OF });
  assert.equal(excluded.ok, true);
  if (!excluded.ok) return;
  assert.equal(excluded.scorecard_row.decision_state, 'excluded');
  assert.equal(excluded.scorecard_row.coverage, 0.6);
  assert.ok(excluded.scorecard_row.exclusion_reasons.includes('missing required fundamental factor'));
});
