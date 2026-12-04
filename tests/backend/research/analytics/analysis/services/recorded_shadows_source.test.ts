const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { getFamilySections, validateScorecardRow } = require('../../../../../../shared/contracts/analysis/index.ts');
const { buildAllRecordedFamilyShadows, buildDefiShadow, buildEnergyShadow, buildFxShadow, buildIndexShadow, buildNativeChainShadows } = require('../../../../../../backend/research/analytics/analysis/services/recorded_family_shadows.ts');
type RecordedProviderFixture = Record<string, any>;

function recordedFixture(name: string): RecordedProviderFixture {
  return JSON.parse(readFileSync(path.resolve(__dirname, `../../../../../../backend/research/analytics/analysis/fixtures/providers/${name}`), 'utf8')) as RecordedProviderFixture;
}
const fx = recordedFixture('fx_macro_recorded.json');
const eia = recordedFixture('eia_energy_recorded.json');
const defi = recordedFixture('defillama_aave_recorded.json');

test('family shadows validate and unavailable official feeds fail closed', () => {
  const fxShadow = buildFxShadow();
  const energyShadow = buildEnergyShadow();
  const defiShadow = buildDefiShadow();
  for (const shadow of [fxShadow, energyShadow, defiShadow]) {
    assert.equal(shadow.ok, true);
    assert.equal(shadow.research_only, true);
    assert.equal(shadow.decision_ready, false);
    assert.equal(validateScorecardRow(shadow.rows[0]!).ok, true);
    assert.equal(shadow.rows[0]!.decision_state, 'degraded');
  }

  const indexShadow = buildIndexShadow();
  assert.equal(indexShadow.ok, true);
  assert.equal(indexShadow.rows[0]!.decision_state, 'excluded');
  assert.ok(indexShadow.rows[0]!.exclusion_reasons.includes('missing required breadth factor'));
  const native = buildNativeChainShadows();
  assert.equal(native.length, 2);
  assert.ok(native.every((shadow: Record<string, any>) => shadow.rows[0]!.decision_state === 'excluded'));
  assert.ok(native.every((shadow: Record<string, any>) => shadow.rows[0]!.exclusion_reasons.includes('missing required onchain factor')));
  console.log(`family shadows: degraded=3 excluded=${1 + native.length} official_unavailable=index,coinmetrics`);
});

test('family expansion produces one canonical six-row shadow inventory', () => {
  const shadows = buildAllRecordedFamilyShadows();
  assert.equal(shadows.length, 6);
  assert.deepEqual(shadows.map((item: Record<string, any>) => item.rows[0]!.asset_descriptor.symbol), ['EURUSD', 'SPX', 'CL', 'BTC', 'ETH', 'AAVE']);
  assert.equal(shadows.filter((item: Record<string, any>) => item.rows[0]!.decision_state === 'excluded').length, 3);
  assert.equal(shadows.filter((item: Record<string, any>) => item.rows[0]!.decision_state === 'degraded').length, 3);
  assert.ok(shadows.every((item: Record<string, any>) => item.rows[0]!.decision_state !== 'eligible'));
  console.log('family inventory: rows=6 eligible=0 degraded=3 excluded=3');
});

test('every expanded family exposes explicit applicable and inapplicable sections', () => {
  const rows = buildAllRecordedFamilyShadows().map((item: Record<string, any>) => item.rows[0]!);
  for (const row of rows) {
    const sections = getFamilySections(row.asset_descriptor.family, row.asset_descriptor.subtype);
    assert.ok(Array.isArray(sections) && sections.length > 0);
    for (const factor of row.factor_results) assert.ok(sections.includes(factor.domain), `${row.asset_descriptor.symbol}:${factor.domain} must be applicable`);
    if (row.asset_descriptor.family !== 'cryptoasset') assert.equal(sections.includes('onchain'), false);
  }
  console.log(`family applicability: rows=${rows.length} explicit_sections=${rows.length} inapplicable_factors=0`);
});
