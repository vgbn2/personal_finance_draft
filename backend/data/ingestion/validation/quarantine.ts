
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { STORAGE_DATA_DIR } = require('../../../services/runtime/paths.ts') as { STORAGE_DATA_DIR: string };

const DEFAULT_QUARANTINE_DIR = path.join(STORAGE_DATA_DIR, 'quarantine');

const QUARANTINE_REASONS = Object.freeze({
  NON_FINITE_PRICE: 'NON_FINITE_PRICE',
  NEGATIVE_SPREAD: 'NEGATIVE_SPREAD',
  TIME_JUMP: 'TIME_JUMP',
  MISSING_PREDECESSOR: 'MISSING_PREDECESSOR',
  DUPLICATE_PAYLOAD_CONFLICT: 'DUPLICATE_PAYLOAD_CONFLICT',
  MALFORMED_ROW: 'MALFORMED_ROW',
} as const);

function computePayloadHash(record: unknown): string {
  const hash = crypto.createHash('sha256');
  try {
    hash.update(typeof record === 'string' ? record : JSON.stringify(record));
  } catch {
    hash.update(String(record));
  }
  return hash.digest('hex');
}

function validateIngestRecord(record: unknown, family = 'general'): { valid: boolean; reason?: string; error?: string } {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return {
      valid: false,
      reason: QUARANTINE_REASONS.MALFORMED_ROW,
      error: 'Record must be a non-null object',
    };
  }
  const rec = record as Record<string, unknown>;

  const priceFields = ['open', 'high', 'low', 'close', 'value', 'price'];
  for (const field of priceFields) {
    if (field in rec && rec[field] !== undefined && rec[field] !== null) {
      const value = Number(rec[field]);
      const signedMacroValue = family === 'macro' && field === 'value';
      if (!Number.isFinite(value) || (!signedMacroValue && value <= 0)) {
        return {
          valid: false,
          reason: QUARANTINE_REASONS.NON_FINITE_PRICE,
          error: signedMacroValue
            ? `Macro value must be finite, got ${String(rec[field])}`
            : `Price field "${field}" must be finite and positive, got ${String(rec[field])}`,
        };
      }
    }
  }

  if (rec.high !== undefined && rec.high !== null && rec.low !== undefined && rec.low !== null) {
    const high = Number(rec.high);
    const low = Number(rec.low);
    const open = rec.open !== undefined && rec.open !== null ? Number(rec.open) : low;
    const close = rec.close !== undefined && rec.close !== null ? Number(rec.close) : low;
    if (high < low || open < low || open > high || close < low || close > high) {
      return {
        valid: false,
        reason: QUARANTINE_REASONS.NEGATIVE_SPREAD,
        error: `Inverted OHLC bar envelope: L=${low} O=${open} C=${close} H=${high}`,
      };
    }
  }
  if (rec.volume !== undefined && rec.volume !== null) {
    const volume = Number(rec.volume);
    if (!Number.isFinite(volume) || volume < 0) {
      return {
        valid: false,
        reason: QUARANTINE_REASONS.MALFORMED_ROW,
        error: `Invalid volume: ${String(rec.volume)}`,
      };
    }
  }

  if (rec.bid !== undefined && rec.ask !== undefined) {
    const bid = Number(rec.bid);
    const ask = Number(rec.ask);
    if (Number.isFinite(bid) && Number.isFinite(ask) && ask < bid) {
      return {
        valid: false,
        reason: QUARANTINE_REASONS.NEGATIVE_SPREAD,
        error: `Inverted spread: ask (${ask}) < bid (${bid})`,
      };
    }
  }

  if (rec.timestamp !== undefined) {
    const tsMs = typeof rec.timestamp === 'number'
      ? rec.timestamp
      : Date.parse(String(rec.timestamp));
    if (!Number.isFinite(tsMs)) {
      return {
        valid: false,
        reason: QUARANTINE_REASONS.TIME_JUMP,
        error: `Invalid unparseable timestamp: ${String(rec.timestamp)}`,
      };
    }

    const maxFutureMs = Date.now() + 5 * 60 * 1000;
    if (tsMs > maxFutureMs) {
      return {
        valid: false,
        reason: QUARANTINE_REASONS.TIME_JUMP,
        error: `Timestamp exceeds 5-minute forward clock skew threshold: ${String(rec.timestamp)}`,
      };
    }
  }

  return { valid: true };
}

function resolveDateString(now: Date | string | number = new Date()): string {
  const d = now instanceof Date ? now : new Date(now);
  return d.toISOString().slice(0, 10);
}

function quarantineRecord(
  record: unknown,
  reasonCode?: string,
  errorMessage?: string,
  options: { storageDir?: string; family?: string; symbol?: string; now?: Date | string | number } = {},
) {
  const storageDir = options.storageDir || DEFAULT_QUARANTINE_DIR;
  const family = options.family || 'general';
  const recSymbol = record && typeof record === 'object' ? (record as { symbol?: string }).symbol : undefined;
  const symbol = options.symbol || recSymbol || 'UNKNOWN';
  const now = options.now ? new Date(options.now) : new Date();
  const dateStr = resolveDateString(now);

  const payloadHash = computePayloadHash(record);
  const event = {
    schema_version: 1,
    quarantined_at: now.toISOString(),
    family,
    symbol,
    reason_code: reasonCode || QUARANTINE_REASONS.MALFORMED_ROW,
    error: errorMessage || 'Validation failed',
    payload_hash: payloadHash,
    raw_payload: record,
  };

  try {
    fs.mkdirSync(storageDir, { recursive: true });
    const targetFile = path.join(storageDir, `${family}_${dateStr}.jsonl`);
    fs.appendFileSync(targetFile, JSON.stringify(event) + '\n', 'utf8');
  } catch (err) {
    console.error(`[QUARANTINE] Failed to persist quarantine log: ${err instanceof Error ? err.message : String(err)}`);
  }

  return event;
}

function readQuarantineRecords(options: { storageDir?: string; family?: string; date?: string } = {}) {
  const storageDir = options.storageDir || DEFAULT_QUARANTINE_DIR;
  const targetFamily = options.family || null;
  const targetDate = options.date || null;
  const records: unknown[] = [];

  if (!fs.existsSync(storageDir)) return records;

  try {
    const files = fs.readdirSync(storageDir);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      if (targetFamily && !file.startsWith(`${targetFamily}_`)) continue;
      if (targetDate && !file.includes(targetDate)) continue;

      const content = fs.readFileSync(path.join(storageDir, file), 'utf8');
      const lines = content.split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          records.push(JSON.parse(line));
        } catch (err) {
          console.error(`[QUARANTINE] Corrupted line in ${file}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err) {
    console.error(`[QUARANTINE] Failed to read directory ${storageDir}: ${err instanceof Error ? err.message : String(err)}`);
  }

  return records;
}

function getQuarantineMetrics(options: { storageDir?: string } = {}) {
  const storageDir = options.storageDir || DEFAULT_QUARANTINE_DIR;
  const metrics = {
    total_quarantined: 0,
    file_count: 0,
    by_reason: {} as Record<string, number>,
    by_family: {} as Record<string, number>,
    latest_anomaly: null as Record<string, unknown> | null,
  };

  for (const reason of Object.values(QUARANTINE_REASONS)) {
    metrics.by_reason[reason] = 0;
  }

  if (!fs.existsSync(storageDir)) return metrics;

  try {
    const files = fs.readdirSync(storageDir).filter((f) => f.endsWith('.jsonl'));
    metrics.file_count = files.length;

    let latestTime = 0;
    for (const file of files) {
      const filePath = path.join(storageDir, file);
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const evt = JSON.parse(line) as { reason_code?: string; family?: string; quarantined_at?: string } & Record<string, unknown>;
          metrics.total_quarantined += 1;
          const r = evt.reason_code;
          if (r) {
            metrics.by_reason[r] = (metrics.by_reason[r] || 0) + 1;
          }
          const f = evt.family || 'general';
          metrics.by_family[f] = (metrics.by_family[f] || 0) + 1;

          const t = Date.parse(evt.quarantined_at || '') || 0;
          if (t >= latestTime) {
            latestTime = t;
            metrics.latest_anomaly = evt;
          }
        } catch (err) {
          console.error(`[QUARANTINE] Corrupt metric entry in ${file}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err) {
    console.error(`[QUARANTINE] Error reading metrics from ${storageDir}: ${err instanceof Error ? err.message : String(err)}`);
  }

  return metrics;
}

function pruneQuarantineRecords(daysToKeep = 30, options: { storageDir?: string; now?: Date | string | number } = {}) {
  const storageDir = options.storageDir || DEFAULT_QUARANTINE_DIR;
  const now = options.now ? new Date(options.now) : new Date();
  const cutoffMs = now.getTime() - Number(daysToKeep) * 24 * 60 * 60 * 1000;

  let prunedFiles = 0;
  let freedBytes = 0;

  if (!fs.existsSync(storageDir)) {
    return { pruned_files: 0, freed_bytes: 0 };
  }

  try {
    const files = fs.readdirSync(storageDir);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const match = file.match(/_(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (!match || !match[1]) continue;

      const fileDateMs = Date.parse(match[1]);
      if (Number.isFinite(fileDateMs) && fileDateMs < cutoffMs) {
        const fullPath = path.join(storageDir, file);
        try {
          const stat = fs.statSync(fullPath);
          freedBytes += stat.size;
          fs.unlinkSync(fullPath);
          prunedFiles += 1;
        } catch (err) {
          console.error(`[QUARANTINE] Failed to unlink ${fullPath}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err) {
    console.error(`[QUARANTINE] Pruning failed in ${storageDir}: ${err instanceof Error ? err.message : String(err)}`);
  }

  return { pruned_files: prunedFiles, freed_bytes: freedBytes };
}

export { QUARANTINE_REASONS, computePayloadHash, validateIngestRecord, quarantineRecord, readQuarantineRecords, getQuarantineMetrics, pruneQuarantineRecords };
