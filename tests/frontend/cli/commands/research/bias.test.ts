import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { aggregateBias, assessTimeframeFreshness, computeCachedBias, TF_CONFIG } = require('../../../../../frontend/cli/commands/research/bias.ts');
const compatibility = require('../../../../../frontend/cli/commands/research/bias.ts');
const computation = require('../../../../../frontend/cli/commands/research/bias.ts');
const { commandBias } = require('../../../../../frontend/cli/commands/research/bias.ts');

type AnyRecord = Record<string, any>;

test('bias compatibility exports retain canonical computation and command identity', () => {
  assert.deepEqual(Object.keys(compatibility).sort(), [
    'TF_CONFIG',
    'aggregateBias',
    'analyzeTimeframe',
    'assessTimeframeFreshness',
    'commandBias',
    'computeCachedBias',
  ]);
  assert.equal(compatibility.TF_CONFIG, computation.TF_CONFIG);
  assert.equal(compatibility.aggregateBias, computation.aggregateBias);
  assert.equal(compatibility.analyzeTimeframe, computation.analyzeTimeframe);
  assert.equal(compatibility.assessTimeframeFreshness, computation.assessTimeframeFreshness);
  assert.equal(compatibility.computeCachedBias, computation.computeCachedBias);
  assert.equal(compatibility.commandBias, commandBias);
});

test('cached bias computation reports provenance without invoking a backfill', async () => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sovereign-empty-ts-'));
  try {
    const result = await computeCachedBias('btcusdt', {
      tsDir,
      now: Date.parse('2026-07-24T00:00:00.000Z'),
      includeMl: false,
    });

    assert.equal(result.symbol, 'BTCUSDT');
    assert.equal(result.stale, true);
    assert.deepEqual(result.provenance, {
      source: 'central_host_cached_ts_index',
      cached_only: true,
      provider_poll_triggered: false,
    });
    assert.equal(result.timeframes.length, 7);
    assert.ok(result.timeframes.every((timeframe: AnyRecord) => timeframe.error === 'insufficient data'));
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('cached bias remains stale when only part of the required timeframe set is fresh', async () => {
  const result = await computeCachedBias('BTCUSDT', {
    now: Date.parse('2026-07-24T00:00:00.000Z'),
    includeMl: false,
    timeframeConfig: [{ tf: '1h' }, { tf: '1d' }] as typeof TF_CONFIG,
    analyzeTimeframe: ({ tf }: AnyRecord) => (
      tf === '1h'
        ? {
          tf,
          bias: 'long',
          score: 0.5,
          fresh: true,
          last_bar_at: '2026-07-23T23:00:00.000Z',
        }
        : { tf, error: 'stale data', fresh: false }
    ),
  });

  assert.equal(result.aggregate.bias, 'long');
  assert.equal(result.stale, true);
  assert.equal(result.data_as_of, '2026-07-23T23:00:00.000Z');
});

test('aggregate bias preserves weighted thresholds and alignment', () => {
  const aligned = aggregateBias([
    { tf: '1m', bias: 'long', score: 0.5 },
    { tf: '1d', bias: 'long', score: 0.5 },
  ]);
  assert.deepEqual(aligned, { bias: 'long', confidence: 0.5, aligned: true, score: 0.5 });
  assert.deepEqual(aggregateBias([{ tf: '1h', error: 'stale data' }]), { bias: 'neutral', confidence: 0, aligned: false });
});

test('freshness uses the stricter policy/signal limit and keeps source null semantics', () => {
  const now = Date.parse('2026-07-24T00:00:00.000Z');
  const fresh = assessTimeframeFreshness([
    { timestamp: '2026-07-23T23:59:00.000Z', close: 1, high: 1, low: 1 },
  ], { family: 'crypto', tf: '1m', expiresBars: 3, now });
  assert.equal(fresh.fresh, true);
  assert.equal(fresh.age_ms, 60_000);
  assert.equal(fresh.freshness_limit_ms, 180_000);
  assert.equal(fresh.valid_until, '2026-07-24T00:02:00.000Z');
  assert.equal(assessTimeframeFreshness([], { family: 'unknown', tf: 'unmapped', expiresBars: 0, now }).fresh, false);
});

test('timeframe configuration retains the seven source horizons', () => {
  assert.deepEqual(TF_CONFIG.map(({ tf, lookbackDays, expiresBars }: AnyRecord) => [tf, lookbackDays, expiresBars]), [
    ['1m', 2, 3], ['5m', 4, 3], ['15m', 7, 4], ['1h', 21, 4], ['4h', 60, 3], ['1d', 400, 7], ['1w', 1460, 4],
  ]);
});

test('bias CLI dispatch routes to commandBias and produces cached json output', async () => {
  const root = path.resolve(__dirname, '../../../../../');
  const main = path.resolve(__dirname, '../../../../../frontend/cli/main.ts');
  const result = spawnSync(process.execPath, [
    main, 'bias', 'BTCUSDT', '--no-backfill', '--json',
  ], {
    cwd: root,
    env: { SOVEREIGN_SKIP_DOTENV: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(payload.symbol, 'BTCUSDT');
  assert.equal(payload.stale, true);
  assert.deepEqual(payload.provenance, {
    source: 'central_host_cached_ts_index',
    cached_only: true,
    provider_poll_triggered: false,
  });

  const flagResult = spawnSync(process.execPath, [
    main,
    'bias',
    '--symbol',
    'AAPL',
    '--no-backfill',
    '--json',
  ], {
    cwd: root,
    env: { SOVEREIGN_SKIP_DOTENV: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(flagResult.status, 0, flagResult.stderr);
  const flagPayload = JSON.parse(flagResult.stdout) as Record<string, unknown>;
  assert.equal(flagPayload.symbol, 'AAPL');
});
