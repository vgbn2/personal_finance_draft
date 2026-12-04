import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AAPL_ASSET, buildEquity3mShadow } = require('../../../../../../backend/research/analytics/analysis/services/equity_3m_shadow.ts');
type FactorResult = Record<string, any>;

const secArtifact: unknown = JSON.parse(readFileSync(new URL('../../../../../../backend/research/analytics/analysis/fixtures/sec_companyfacts_aapl_recorded.json', import.meta.url), 'utf8'));
const sec = secArtifact as { provenance: { retrieved_at: string } };
function factor(domain: FactorResult['domain'], score: number): FactorResult {
  return {
    domain, score, strength: Math.max(0.2, Math.abs(score)), coverage: 1, quality: 'verified',
    data_as_of: '2026-05-02T00:00:00.000Z', valid_until: '2026-08-30T00:00:00.000Z',
    evidence_ids: [`source-edge:${domain}`], drivers: ['recorded fixture source parity'],
  };
}
const base = {
  assetDescriptor: AAPL_ASSET,
  secArtifact,
  asOf: sec.provenance.retrieved_at,
  macroFactor: factor('macro', 0.1),
  dataQualityFactor: factor('data_quality', 0.8),
};

test('absent optional factor slots are validated by the equity policy rather than omitted', () => {
  for (const input of [base, { ...base, technicalFactor: factor('technical', 0.2), dataQualityFactor: undefined }]) {
    const result = buildEquity3mShadow(input);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error_code, 'invalid_factor');
  }
});

test('successful raw recorded SEC input preserves source provenance unchanged', () => {
  const result = buildEquity3mShadow({ ...base, technicalFactor: factor('technical', 0.2) });
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.provenance.sec, secArtifact && (secArtifact as { provenance: unknown }).provenance);
});
