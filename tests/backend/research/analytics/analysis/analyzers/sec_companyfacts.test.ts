const assert = require('node:assert/strict');
const test = require('node:test');
const artifact = require('../../../../../../backend/research/analytics/analysis/fixtures/sec_companyfacts_aapl_recorded.json');
const { availabilityAfterFiled, buildSecFundamentalFactor, normalizeSecCompanyFacts } = require('../../../../../../backend/research/analytics/analysis/analyzers/sec_companyfacts.ts');

const AS_OF = artifact.provenance.retrieved_at;
type Artifact = typeof artifact;

test('recorded SEC Company Facts artifact has provenance and normalizes real Apple facts', () => {
  assert.equal(artifact.provenance.source_url, 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json');
  assert.equal(artifact.provenance.cik, '0000320193');
  assert.equal(artifact.provenance.entity_name, 'Apple Inc.');
  assert.equal(artifact.payload.entityName, 'Apple Inc.');
  assert.ok(Object.keys(artifact.payload.facts['us-gaap']).length >= 500);
  assert.equal(availabilityAfterFiled('2026-05-01'), '2026-05-02T00:00:00.000Z');
  const normalized = normalizeSecCompanyFacts(artifact, { asOf: AS_OF });
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  assert.equal(normalized.company.cik, '0000320193');
  assert.deepEqual(normalized.missing_metrics, []);
  assert.ok(normalized.observations.length > 1_000);
  assert.equal(new Set(normalized.observations.map((item: Record<string, any>) => item.metric_id)).size, 8);
  assert.ok(normalized.observations.every((item: Record<string, any>) => Date.parse(item.available_at) <= Date.parse(AS_OF)));
  assert.ok(normalized.observations.every((item: Record<string, any>) => item.provider_ref.includes(String(item.metadata?.accession))));
});

test('SEC restatements are selected as-of and missing required facts fail closed', () => {
  const future = structuredClone(artifact) as Artifact;
  const concept = future.payload.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax;
  concept.units.USD.push({ ...concept.units.USD.at(-1)!, val: 999999999999, filed: '2099-01-01', accn: 'future-restatement' });
  const normalized = normalizeSecCompanyFacts(future, { asOf: AS_OF });
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  assert.equal(normalized.observations.some((item: Record<string, any>) => item.provider_ref.includes('future-restatement')), false);
  const missing = structuredClone(artifact) as Artifact;
  const gaap = missing.payload.facts['us-gaap'] as Record<string, unknown>;
  for (const name of ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet']) delete gaap[name];
  const degraded = normalizeSecCompanyFacts(missing, { asOf: AS_OF });
  assert.ok(degraded.ok && degraded.missing_metrics.includes('revenue'));
  const rejected = buildSecFundamentalFactor(degraded, { asOf: AS_OF });
  assert.equal(rejected.ok, false);
  if (rejected.ok) return;
  assert.equal(rejected.error.code, 'missing_required_fundamentals');
  assert.ok((rejected.error.missing_metrics as string[]).includes('revenue'));
});

test('recorded observations produce a validated research-only fundamental factor', () => {
  const normalized = normalizeSecCompanyFacts(artifact, { asOf: AS_OF });
  assert.ok(normalized.ok);
  if (!normalized.ok) return;
  const built = buildSecFundamentalFactor(normalized, { asOf: AS_OF });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.factor_result.domain, 'fundamental');
  assert.equal(built.factor_result.quality, 'verified');
  assert.ok(built.factor_result.evidence_ids.length >= 6);
  assert.ok(built.diagnostics.revenue_growth > 0 && built.diagnostics.revenue_growth < 0.5);
  assert.ok(built.diagnostics.operating_margin > 0 && built.diagnostics.operating_margin < 1);
  assert.ok(built.factor_result.drivers.includes('research heuristic; not decision-ready'));
  const stale = buildSecFundamentalFactor(normalized, { asOf: '2027-01-01T00:00:00.000Z' });
  assert.ok(!stale.ok && stale.error.code === 'stale_fundamentals');
});
