import assert from 'node:assert/strict';
import test from 'node:test';
import fx from '../../../../../../backend/research/analytics/analysis/fixtures/providers/fx_macro_recorded.json' with { type: 'json' };
import eia from '../../../../../../backend/research/analytics/analysis/fixtures/providers/eia_energy_recorded.json' with { type: 'json' };
import defi from '../../../../../../backend/research/analytics/analysis/fixtures/providers/defillama_aave_recorded.json' with { type: 'json' };
import { buildDefillamaProtocolFactor, buildEiaEnergyFactor, buildFxMacroFactor } from '../../../../../../backend/research/analytics/analysis/analyzers/recorded_provider_factors.ts';

test('recorded FX, EIA, and DefiLlama payloads produce validated family factors', () => {
  const fxFactor = buildFxMacroFactor(fx);
  const energyFactor = buildEiaEnergyFactor(eia);
  const defiFactor = buildDefillamaProtocolFactor(defi);
  assert.equal(fxFactor.ok, true);
  assert.equal(energyFactor.ok, true);
  assert.equal(defiFactor.ok, true);
  if (!fxFactor.ok || !energyFactor.ok || !defiFactor.ok) return;
  assert.equal(fxFactor.diagnostics.treasury_records, 7);
  assert.equal(energyFactor.diagnostics.rows, 6);
  assert.equal(defiFactor.diagnostics.records, 10);
  assert.equal(fxFactor.factor_result.domain, 'macro');
  assert.equal(energyFactor.factor_result.domain, 'supply_demand');
  assert.equal(defiFactor.factor_result.domain, 'onchain');
});

test('recorded provider factors use evidence time rather than fixture retrieval time', () => {
  const fxResult = buildFxMacroFactor(fx);
  const energyResult = buildEiaEnergyFactor(eia);
  const defiResult = buildDefillamaProtocolFactor(defi);
  assert.ok(fxResult.ok && energyResult.ok && defiResult.ok);
  if (!fxResult.ok || !energyResult.ok || !defiResult.ok) return;
  const factors = [[fxResult.factor_result, fx], [energyResult.factor_result, eia], [defiResult.factor_result, defi]] as const;
  assert.equal(fxResult.factor_result.data_as_of, '2026-07-10T00:00:00.000Z');
  assert.equal(energyResult.factor_result.data_as_of, '2026-07-03T00:00:00.000Z');
  assert.equal(defiResult.factor_result.data_as_of, new Date(defi.payload.tvl.at(-1)!.date * 1000).toISOString());
  for (const [factor, fixture] of factors) {
    assert.ok(Date.parse(factor.data_as_of) < Date.parse(fixture.provenance!.retrieved_at!));
    assert.equal(Date.parse(factor.valid_until) > Date.parse(factor.data_as_of), true);
  }
});

test('recorded provider artifacts are invisible before their retrieval time', () => {
  const before = (fixture: { provenance?: { retrieved_at?: string } }) => new Date(Date.parse(fixture.provenance!.retrieved_at!) - 1).toISOString();
  const fxResult = buildFxMacroFactor(fx, { asOf: before(fx) });
  const eiaResult = buildEiaEnergyFactor(eia, { asOf: before(eia) });
  const defiResult = buildDefillamaProtocolFactor(defi, { asOf: before(defi) });
  assert.ok(!fxResult.ok && fxResult.error.code === 'fx_macro_not_yet_available');
  assert.ok(!eiaResult.ok && eiaResult.error.code === 'eia_not_yet_available');
  assert.ok(!defiResult.ok && defiResult.error.code === 'defillama_not_yet_available');
});
