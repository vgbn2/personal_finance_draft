import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  acquireFileLockSync,
  releaseFileLockSync,
  refreshFileLockSync,
  withFileLockSync,
} from '../../../../backend/services/runtime/file_lock.ts';

test('file lock creates an exclusive owner file and releases only its owner token', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-file-lock-'));
  const lockPath = path.join(directory, 'nested', 'writer.lock');
  try {
    const handle = acquireFileLockSync(lockPath);
    assert.equal(fs.statSync(lockPath).mode & 0o777, 0o600);
    assert.equal(refreshFileLockSync(handle), true);
    assert.equal(refreshFileLockSync({ ...handle, token: 'not-owner' }), false);
    assert.equal(releaseFileLockSync({ ...handle, token: 'not-owner' }), false);
    assert.equal(fs.existsSync(lockPath), true);
    assert.equal(releaseFileLockSync(handle), true);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('withFileLockSync returns the callback result and releases after callback failure', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-file-lock-callback-'));
  const lockPath = path.join(directory, 'writer.lock');
  try {
    assert.equal(withFileLockSync(lockPath, (handle) => {
      assert.equal(fs.existsSync(handle.path), true);
      return 42;
    }), 42);
    assert.throws(() => withFileLockSync(lockPath, () => {
      throw new Error('callback failure');
    }), /callback failure/);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
