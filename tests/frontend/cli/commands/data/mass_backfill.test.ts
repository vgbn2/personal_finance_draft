import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { inspectMassBackfillJob, buildMassBackfillExecutionPlan, classifyBackfillError, summarizeMassBackfillByFamily, renderMassBackfillReport } = require('../../../../../frontend/cli/commands/data/data_mass_backfill.ts');
const { writeTsIndex } = require('../../../../../backend/data/storage/ts_index_storage.ts');
const cliData = require('../../../../../frontend/cli/commands/data/data.ts');

test('freshness inspection reads genuine SOVT data and applies weekend exemption only to daily market data', () => {
  const tsDir = mkdtempSync(path.join(os.tmpdir(), 'mass-backfill-freshness-'));
  try {
    const nowMs = Date.UTC(2026, 6, 6, 12);
    writeTsIndex(tsDir, { sources: [{
      family: 'equities', provider: 'test', symbol: 'TST', timeframe: '1d',
      timestamp: new Date(Date.UTC(2026, 6, 3, 12)).toISOString(),
      open: 10, high: 11, low: 9, close: 10, volume: 1,
    }] });
    const future = inspectMassBackfillJob({ symbol: 'TST', timeframe: '1d', family: 'equities' }, { tsDir, nowMs });
    assert.equal(future.skip, true);
    assert.equal(future.reason, 'fresh');
    assert.equal(future.records, 1);

    const missing = inspectMassBackfillJob({ symbol: 'MISS', timeframe: '1d', family: 'equities' }, { tsDir, nowMs });
    assert.deepEqual(missing, { skip: false, reason: 'missing', last_timestamp: null, records: 0 });
  } finally {
    rmSync(tsDir, { recursive: true, force: true });
  }
});

test('execution plans preserve symbol/timeframe order, freshness skips and force semantics', () => {
  const calls: string[] = [];
  const inspect = (job: { symbol: string; timeframe: string; family: string }) => {
    calls.push(`${job.symbol}:${job.timeframe}`);
    return { skip: job.symbol === 'A', reason: job.symbol === 'A' ? 'fresh' : 'missing', last_timestamp: null, records: 0 };
  };
  const plan = buildMassBackfillExecutionPlan({ symbols: ['A', 'B'], timeframes: ['1d', '1h'], familyBySymbol: { A: 'equities' }, inspectJob: inspect });
  assert.deepEqual(calls, ['A:1d', 'A:1h', 'B:1d', 'B:1h']);
  assert.equal(plan.total_jobs, 4);
  assert.deepEqual(plan.jobs.map((job: Record<string, any>) => `${job.symbol}:${job.timeframe}`), ['B:1d', 'B:1h']);
  assert.deepEqual(plan.skipped.map((job: Record<string, any>) => `${job.symbol}:${job.timeframe}`), ['A:1d', 'A:1h']);
  const forced = buildMassBackfillExecutionPlan({ symbols: ['A'], timeframes: ['1d'], force: true, inspectJob: inspect });
  assert.deepEqual(forced.jobs.map((job: Record<string, any>) => job.reason), ['forced']);
  assert.equal(forced.skipped.length, 0);
});

test('error classes, family summaries and report rendering retain their public output signals', () => {
  assert.equal(classifyBackfillError, cliData.classifyBackfillError);
  assert.equal(summarizeMassBackfillByFamily, cliData.summarizeMassBackfillByFamily);
  assert.equal(classifyBackfillError('EPERM during rename'), 'filesystem_rename_eperm');
  assert.equal(classifyBackfillError('fetch failed: ECONNRESET'), 'provider_transport');
  assert.equal(classifyBackfillError('HTTP 429 rate limit'), 'provider_rate_limit');
  assert.equal(classifyBackfillError('invalid response'), 'error');
  assert.equal(classifyBackfillError('429 fetch failed during rename EPERM'), 'filesystem_rename_eperm');
  assert.equal(classifyBackfillError('429 fetch failed'), 'provider_transport');
  assert.deepEqual(summarizeMassBackfillByFamily(), {});
  assert.deepEqual(summarizeMassBackfillByFamily([{}]), {
    unknown: {
      jobs: 1, ok: 0, failed: 1, records: 0, provider_errors: 0,
      timeframes: { unknown: { jobs: 1, ok: 0, failed: 1, records: 0, provider_errors: 0 } },
    },
  });
  const families = summarizeMassBackfillByFamily([
    { ok: true, family: 'equities', timeframe: '1d', records: 4, provider_errors: 1 },
    { ok: false, family: 'equities', timeframe: '1d', records: 0, provider_errors: 0 },
  ]);
  assert.deepEqual(families.equities, {
    jobs: 2, ok: 1, failed: 1, records: 4, provider_errors: 1,
    timeframes: { '1d': { jobs: 2, ok: 1, failed: 1, records: 4, provider_errors: 1 } },
  });
  const report = renderMassBackfillReport({
    ok: false, fetched_at: 'fixed', successful: 1, jobs: 2, errors: 1, skipped_jobs: 3,
    records: 4, timeframes: ['1d'], days: 7300, concurrency: 2, families,
    failure_codes: ['filesystem_rename_eperm'],
  });
  assert.match(report, /Coverage: 1\/2 jobs OK \| failed: 1 \| skipped: 3 \| records: 4/);
  assert.match(report, /serialize backfills or add a ts-index\/cache write lock/);
});
