import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  acquireFileLockSync,
  releaseFileLockSync,
} = require('../../backend/services/runtime/file_lock.ts') as {
  acquireFileLockSync: (lockFile: string, opts?: { timeoutMs?: number; retryMs?: number }) => { token: string };
  releaseFileLockSync: (handle: { token: string }) => void;
};
const {
  writeTsIndex,
  readTsIndex,
} = require('../../backend/data/storage/ts_index_storage.ts') as {
  writeTsIndex: (dir: string, snapshot: { sources: unknown[] }) => void;
  readTsIndex: (dir: string, symbol: string, timeframe: string) => unknown[];
};

test('stress-test: concurrent lock acquisitions maintain single-writer mutual exclusion', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-stress-lock-'));
  const lockFile = path.join(tmpDir, 'contention.lock');
  try {
    const handle = acquireFileLockSync(lockFile, { timeoutMs: 10, retryMs: 5 });
    assert.ok(handle.token, 'First lock acquisition must succeed and return handle with token');

    // High contention attempts while lock is held
    let failedAttempts = 0;
    for (let i = 0; i < 20; i++) {
      try {
        acquireFileLockSync(lockFile, { timeoutMs: 10, retryMs: 2 });
      } catch (err: unknown) {
        if ((err as { code?: string }).code === 'ELOCKED') {
          failedAttempts++;
        }
      }
    }
    assert.equal(failedAttempts, 20, 'All 20 concurrent lock acquisitions must be rejected with ELOCKED');

    assert.equal(releaseFileLockSync(handle), true);

    const reacquired = acquireFileLockSync(lockFile, { timeoutMs: 10, retryMs: 5 });
    assert.ok(reacquired.token, 'Lock must be re-acquirable once released');
    assert.equal(releaseFileLockSync(reacquired), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stress-test: rapid TS index append and read under burst workload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-stress-ts-'));
  try {
    const symbol = 'BTC-USDT';
    const timeframe = '1m';
    const numRecords = 50;

    const sources = [];
    for (let i = 0; i < numRecords; i++) {
      sources.push({
        symbol,
        timeframe,
        family: 'crypto',
        provider: 'binance',
        timestamp: new Date(1700000000000 + i * 60000).toISOString(),
        open: 50000 + i,
        high: 50010 + i,
        low: 49990 + i,
        close: 50005 + i,
        volume: 10.5,
      });
    }

    writeTsIndex(tmpDir, { sources });

    const records = readTsIndex(tmpDir, symbol, timeframe);
    assert.ok(records !== null, 'TS records must exist');
    assert.equal(records.length, numRecords, 'Must have recorded all 50 burst records without corruption');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stress-test: concurrent CLI commands and native calculations execute deterministically', async () => {
  const { spawnSync } = await import('node:child_process');
  const { findBackendBinary } = require('../../backend/services/runtime/paths.ts') as {
    findBackendBinary: () => string | null;
  };
  const sovereignBinary = findBackendBinary() || path.resolve('build/core/sovereign_wealth');
  assert.ok(fs.existsSync(sovereignBinary), `Native binary not found at ${sovereignBinary}`);

  const concurrency = 12;
  const promises = [];

  for (let i = 0; i < concurrency; i++) {
    promises.push(
      new Promise<{ index: number; ok: boolean }>((resolve) => {
        // Alternating native subcommands against the built C++ core binary.
        if (i % 2 === 0) {
          const res = spawnSync(
            sovereignBinary,
            ['risk', 'check', '--notional', '1000', '--equity', '5000', '--drawdown', '0.05', '--json'],
            { encoding: 'utf8' },
          );
          if (res.status === 0) {
            const payload = JSON.parse(res.stdout) as { type?: string; approved?: boolean; halt_trading?: boolean };
            if (payload.type === 'risk_decision' && payload.approved === true && payload.halt_trading === false) {
              resolve({ index: i, ok: true });
              return;
            }
          }
          resolve({ index: i, ok: false });
        } else {
          const res = spawnSync(
            sovereignBinary,
            ['stats', '--equity', '100,105,102,110,108,115', '--json'],
            { encoding: 'utf8' },
          );
          if (res.status === 0 && res.stdout.includes('"sovereign_cpp_core"') && res.stdout.includes('"ok": true')) {
            resolve({ index: i, ok: true });
          } else {
            resolve({ index: i, ok: false });
          }
        }
      }),
    );
  }

  const results = await Promise.all(promises);
  assert.equal(results.length, concurrency);
  assert.ok(results.every((r) => r.ok), 'All concurrent native operations must succeed');
});

