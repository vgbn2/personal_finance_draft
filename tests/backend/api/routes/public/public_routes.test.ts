import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertIsolatedArtifactDir, loadArtifactModule } from '../../public_artifact_test_fixture.ts';

const { ARTIFACTS_DIR, generatePublicMarketArtifacts } = await loadArtifactModule<typeof import('../../../../../backend/api/services/public_artifact_publisher.ts')>('backend/api/services/public_artifact_publisher.ts');
const { default: publicMarketSummary } = await loadArtifactModule<typeof import('../../../../../backend/api/routes/public/public_market_summary.ts')>('backend/api/routes/public/public_market_summary.ts');
const { default: publicFreshness } = await loadArtifactModule<typeof import('../../../../../backend/api/routes/public/public_freshness.ts')>('backend/api/routes/public/public_freshness.ts');
const { default: publicResearchSummary } = await loadArtifactModule<typeof import('../../../../../backend/api/routes/public/public_research_summary.ts')>('backend/api/routes/public/public_research_summary.ts');
assertIsolatedArtifactDir(ARTIFACTS_DIR);

test('public handlers retain source paths and map successful artifact results to 200', async () => {
  fs.rmSync(ARTIFACTS_DIR, { recursive: true, force: true });
  generatePublicMarketArtifacts();
  assert.equal(publicMarketSummary.path, '/api/public/market-summary');
  assert.equal(publicFreshness.path, '/api/public/freshness');
  assert.equal(publicResearchSummary.path, '/api/public/research-summary');

  const summary = await publicMarketSummary.handle();
  assert.equal(summary.ok, true);
  assert.equal(publicMarketSummary.status(summary), 200);
  const freshness = await publicFreshness.handle();
  assert.equal(freshness.ok, true);
  assert.equal(publicFreshness.status(freshness), 200);
  const research = await publicResearchSummary.handle();
  assert.equal(research.ok, true);
  assert.equal(publicResearchSummary.status(research), 200);
});

test('public status mappers preserve source fallback behavior', () => {
  assert.equal(publicMarketSummary.status({ status_code: 429, ok: true }), 429);
  assert.equal(publicFreshness.status({ ok: true }), 200);
  assert.equal(publicResearchSummary.status({ ok: false }), 503);
  assert.equal(publicMarketSummary.status(null), 503);
});
