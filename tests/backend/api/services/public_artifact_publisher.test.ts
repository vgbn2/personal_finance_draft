const test = require('node:test');
const os = require('node:os');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { assertIsolatedArtifactDir, loadArtifactModule } = require('../public_artifact_test_fixture.ts');

const { before } = require('node:test');
let ARTIFACTS_DIR: string;
let DELAY_MS: number;
let generatePublicMarketArtifacts: () => { ok: boolean };
let readPublicArtifact: (name: string) => { ok: boolean; status_code: number; artifact?: { delay_hours: number; research_only: boolean; live_authorized: boolean; checksum: string; as_of: string } };

before(async () => {
  const mod = await loadArtifactModule('backend/api/services/public_artifact_publisher.ts');
  ARTIFACTS_DIR = mod.ARTIFACTS_DIR;
  DELAY_MS = mod.DELAY_MS;
  generatePublicMarketArtifacts = mod.generatePublicMarketArtifacts;
  readPublicArtifact = mod.readPublicArtifact;
  assertIsolatedArtifactDir(ARTIFACTS_DIR);
  assert.ok(ARTIFACTS_DIR.startsWith(os.tmpdir() + path.sep));
});

test('publisher generates delayed static artifacts with the original payload contract', () => {
  const result = generatePublicMarketArtifacts();
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(path.join(ARTIFACTS_DIR, 'public_market_summary.json')), true);
  assert.equal(fs.existsSync(path.join(ARTIFACTS_DIR, 'public_freshness_status.json')), true);
  assert.equal(fs.existsSync(path.join(ARTIFACTS_DIR, 'public_research_summary.json')), true);

  const summary = readPublicArtifact('public_market_summary');
  assert.equal(summary.ok, true);
  assert.equal(summary.status_code, 200);
  if (summary.ok) {
    assert.equal(summary.artifact.delay_hours, 24);
    assert.equal(summary.artifact.research_only, true);
    assert.equal(summary.artifact.live_authorized, false);
    assert.ok(summary.artifact.checksum);
    assert.equal(Date.parse(summary.artifact.as_of) <= Date.now() - DELAY_MS, true);
  }
});

test('publisher lazily generates missing allowed artifacts inside its configured root', () => {
  fs.rmSync(ARTIFACTS_DIR, { recursive: true, force: true });
  const freshness = readPublicArtifact('public_freshness_status');
  assert.equal(freshness.ok, true);
  assert.equal(fs.existsSync(path.join(ARTIFACTS_DIR, 'public_freshness_status.json')), true);
});

test('publisher rejects missing names and path traversal without touching files', () => {
  const missing = readPublicArtifact('nonexistent_artifact_xyz');
  assert.equal(missing.ok, false);
  assert.equal(missing.status_code, 503);
  assert.equal(missing.error_code, 'artifact_unavailable');

  const traversal = readPublicArtifact('../../../.env');
  assert.equal(traversal.ok, false);
  assert.equal(traversal.status_code, 503);
  assert.equal(traversal.error_code, 'artifact_unavailable');

  const invalidChars = readPublicArtifact('public_market_summary;DROP TABLE');
  assert.equal(invalidChars.ok, false);
  assert.equal(invalidChars.status_code, 503);
  assert.equal(invalidChars.error_code, 'artifact_unavailable');
});

test('publisher fails closed on expired and corrupt artifacts', () => {
  generatePublicMarketArtifacts();
  const marketPath = path.join(ARTIFACTS_DIR, 'public_market_summary.json');
  const oldTime = new Date(Date.now() - 49 * 60 * 60 * 1000);
  fs.utimesSync(marketPath, oldTime, oldTime);
  const expired = readPublicArtifact('public_market_summary');
  assert.equal(expired.ok, false);
  assert.equal(expired.error_code, 'artifact_expired');

  const researchPath = path.join(ARTIFACTS_DIR, 'public_research_summary.json');
  fs.writeFileSync(researchPath, '{broken', 'utf8');
  const corrupt = readPublicArtifact('public_research_summary');
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.error_code, 'artifact_corrupt');
});
