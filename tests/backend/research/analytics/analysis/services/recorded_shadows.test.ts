import assert from 'node:assert/strict';
import test from 'node:test';
import { getFamilySections, validateScorecardRow } from '../../../../../../backend/research/contracts/analysis/index.ts';
import { buildAllRecordedFamilyShadows, buildDefiShadow, buildEnergyShadow, buildFxShadow, buildIndexShadow, buildNativeChainShadows } from '../../../../../../backend/research/analytics/analysis/services/recorded_family_shadows.ts';
import { buildAllRecordedShadowCatalog, filterShadowCatalog } from '../../../../../../backend/research/analytics/analysis/services/shadow_catalog.ts';

function firstRow(shadow: { rows: { decision_state: string; exclusion_reasons: string[]; asset_descriptor: { family: string; subtype: string; symbol: string }; factor_results: { domain: string }[] }[] }) {
  const row = shadow.rows[0];
  assert.ok(row);
  return row;
}

test('recorded family shadows validate and unavailable feeds fail closed', () => {
  for (const shadow of [buildFxShadow(), buildEnergyShadow(), buildDefiShadow()]) {
    assert.equal(shadow.ok, true);
    assert.equal(shadow.research_only, true);
    assert.equal(shadow.decision_ready, false);
    assert.equal(validateScorecardRow(firstRow(shadow)).ok, true);
    assert.equal(firstRow(shadow).decision_state, 'degraded');
  }
  const index = buildIndexShadow();
  assert.equal(index.ok, true);
  assert.equal(firstRow(index).decision_state, 'excluded');
  assert.ok(firstRow(index).exclusion_reasons.includes('missing required breadth factor'));
  const native = buildNativeChainShadows();
  assert.equal(native.length, 2);
  assert.ok(native.every((shadow) => firstRow(shadow).decision_state === 'excluded'));
  assert.ok(native.every((shadow) => firstRow(shadow).exclusion_reasons.includes('missing required onchain factor')));
});

test('recorded family expansion has six correctly classified rows and explicit sections', () => {
  const shadows = buildAllRecordedFamilyShadows();
  assert.equal(shadows.length, 6);
  assert.deepEqual(shadows.map((item) => firstRow(item).asset_descriptor.symbol), ['EURUSD', 'SPX', 'CL', 'BTC', 'ETH', 'AAVE']);
  assert.equal(shadows.filter((item) => firstRow(item).decision_state === 'excluded').length, 3);
  assert.equal(shadows.filter((item) => firstRow(item).decision_state === 'degraded').length, 3);
  assert.ok(shadows.every((item) => firstRow(item).decision_state !== 'eligible'));
  for (const item of shadows) {
    const row = firstRow(item);
    const sections = getFamilySections(row.asset_descriptor.family, row.asset_descriptor.subtype);
    assert.ok(sections && sections.length > 0);
    for (const factor of row.factor_results) assert.ok(sections.includes(factor.domain));
    if (row.asset_descriptor.family !== 'cryptoasset') assert.equal(sections.includes('onchain'), false);
  }
});

test('recorded catalog ranks seven rows, retains provider status, and remains research-only', () => {
  const catalog = buildAllRecordedShadowCatalog();
  assert.equal(catalog.ok, true);
  assert.equal(catalog.research_only, true);
  assert.equal(catalog.decision_ready, false);
  assert.deepEqual(catalog.counts, { rows: 7, eligible: 0, degraded: 4, excluded: 3, recorded_provider_envelopes: 7 });
  assert.equal(catalog.provider_status.length, 7);
  assert.deepEqual(catalog.rows.map((row) => row.decision_state), ['degraded', 'degraded', 'degraded', 'degraded', 'excluded', 'excluded', 'excluded']);
  assert.deepEqual(filterShadowCatalog(catalog, { family: 'crypto' }).rows.map((row) => row.asset_descriptor.symbol), ['AAVE', 'BTC', 'ETH']);
  assert.deepEqual(filterShadowCatalog(catalog, { symbol: 'aapl' }).rows.map((row) => row.asset_descriptor.symbol), ['AAPL']);
});
