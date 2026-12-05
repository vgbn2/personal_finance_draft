'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);

const fs = require('node:fs');
const path = require('node:path');

const LOCK_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * PID-staleness file lock. Same pattern as backend/execution/src/bot_state.ts's
 * acquireLock/releaseLock, generalized so non-Polymarket callers (e.g. the Alpaca
 * bot cycle) don't have to re-derive it.
 */
function acquireLock(lockPath: string, maxAgeMs = LOCK_MAX_AGE_MS) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });

  try {
    fs.writeFileSync(lockPath, payload, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'EEXIST') {
      try {
        const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        const age = Date.now() - new Date(lock.startedAt).getTime();
        if (age < maxAgeMs) {
          try {
            process.kill(lock.pid, 0);
            return false; // process alive, lock is valid
          } catch (e) {
            if (!(e && typeof e === 'object' && 'code' in e) || e.code !== 'ESRCH') return false; // unexpected error — stay cautious
          }
        }
        // stale lock -> unlink and retry once atomically
        fs.unlinkSync(lockPath);
        fs.writeFileSync(lockPath, payload, { flag: 'wx', mode: 0o600 });
        return true;
      } catch (_) {
        return false;
      }
    }
    return false;
  }
}

function releaseLock(lockPath: string) {
  try {
    if (fs.existsSync(lockPath)) {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (lock && lock.pid === process.pid) {
        fs.unlinkSync(lockPath);
      }
    }
  } catch { /* already gone or unreadable */ }
}

export { acquireLock, releaseLock, LOCK_MAX_AGE_MS };
