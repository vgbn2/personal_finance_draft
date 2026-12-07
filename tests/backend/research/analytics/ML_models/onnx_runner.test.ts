const { pathToFileURL: __pathToFileURL } = require('node:url');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { predict, precomputeForFeatures } = require('../../../../../backend/research/analytics/ML_models/onnx_runner.ts');

const REPO_ROOT = fileURLToPath(new URL('../../../../../', __pathToFileURL(__filename).href));
const MODEL_PATH = path.resolve(REPO_ROOT, 'storage/models/logistic_v1.onnx');
const MODEL_AVAILABLE = fs.existsSync(MODEL_PATH);

test('predict() returns valid direction and confidence (all-median features)', { skip: !MODEL_AVAILABLE }, async () => {
  const result = await predict('logistic_v1', {});
  assert.ok(['up', 'flat', 'down'].includes(result.direction ?? ''), `unexpected direction: ${result.direction}`);
  assert.ok(result.confidence >= 0 && result.confidence <= 1, `confidence out of range: ${result.confidence}`);
  assert.ok(Array.isArray(result.class_probs) && result.class_probs.length === 3);
});

test('predict() with partial features (only rsi+close) still returns valid output', { skip: !MODEL_AVAILABLE }, async () => {
  const result = await predict('logistic_v1', { rsi: 65, close: 50000 });
  assert.ok(['up', 'flat', 'down'].includes(result.direction ?? ''));
  assert.ok(result.confidence >= 0 && result.confidence <= 1);
});

test('precomputeForFeatures() attaches _onnxPred to each row', { skip: !MODEL_AVAILABLE }, async () => {
  const features: Record<string, unknown>[] = [
    { symbol: 'BTCUSDT', as_of: '2026-01-01', rsi: 40, close: 50000 },
    { symbol: 'BTCUSDT', as_of: '2026-01-02', rsi: 60, close: 52000 },
  ];
  await precomputeForFeatures('logistic_v1', features);
  for (const feature of features) {
    const prediction = feature._onnxPred as { direction: string; confidence: number } | undefined;
    assert.ok(prediction, `_onnxPred not set on row ${String(feature.as_of)}`);
    assert.ok(['up', 'flat', 'down'].includes(prediction.direction));
    assert.ok(prediction.confidence >= 0 && prediction.confidence <= 1);
  }
});

test('precomputeForFeatures() handles empty array without error', { skip: !MODEL_AVAILABLE }, async () => {
  await assert.doesNotReject(() => precomputeForFeatures('logistic_v1', []));
});
