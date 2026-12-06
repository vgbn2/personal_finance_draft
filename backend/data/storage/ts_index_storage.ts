
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  refreshFileLockSync,
  withFileLockSync,
} = require('../../services/runtime/file_lock.ts');
const { findBackendBinary } = require('../../services/runtime/paths.ts');
const { isCppDisabled } = require('../../services/runtime/backend_bridge.ts');
const { recordComputeEvent } = require('../../services/runtime/compute_trace.ts');
const { PROVIDER_PRIORITY } = require('../providers/provider_priority.ts') as { PROVIDER_PRIORITY: Readonly<Record<string, number>> };

const OHLCV_FAMILIES = new Set(['equities', 'indices', 'commodities', 'crypto', 'fx', 'prediction_market']);

// Binary format per file: magic(4) + count(uint32LE) + N×[ts_ms,open,high,low,close,volume](6×float64LE)
// Metadata sidecar: <symbol>_<timeframe>.meta.json — family, provider, coordinate_id, etc.
const TS_MAGIC = 'SOVT';
const TS_RECORD_BYTES = 6 * 8; // 6 float64 fields
const TS_HEADER_BYTES = 8;     // 4 magic + 4 count
const TS_LATEST_READ_RETRIES = 6;
const TS_META_MAX_BYTES = 1024 * 1024;

export interface TsIndexMeta {
  symbol: string;
  timeframe: string;
  family: string;
  provider?: string;
  coordinate_id?: string;
  config_market?: string;
  config_sector?: string;
  derived_from?: string;
  count?: number;
  last_checked?: number;
}

export interface TsOhlcvInput {
  family?: string;
  provider?: string;
  symbol?: string;
  timeframe?: string;
  timestamp: string;
  open?: number | string | null;
  high?: number | string | null;
  low?: number | string | null;
  close?: number | string | null;
  volume?: number | string | null;
  coordinate_id?: string;
  config_market?: string;
  config_sector?: string;
  derived_from_timeframe?: string;
}

export interface EncodedTsRecord {
  ms: number;
  r: TsOhlcvInput;
}

export interface TsIndexLockHandle {
  path?: string;
}

class TsIndexIntegrityError extends Error {
  reason: string;
  code?: string;
  constructor(reason: string) {
    super(`ts_index_integrity_error:${reason}`);
    this.name = 'TsIndexIntegrityError';
    this.reason = reason;
  }
}

class TsIndexRetryError extends Error {
  reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'TsIndexRetryError';
    this.reason = reason;
  }
}

function latestReadOpenFlags() {
  return fs.constants.O_RDONLY
    | (fs.constants.O_NOFOLLOW || 0)
    | (fs.constants.O_NONBLOCK || 0);
}

function openLatestReadFile(filePath: string, kind: string): number | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, latestReadOpenFlags());
  } catch (error: unknown) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'ENOENT') return null;
    if (code === 'ELOOP') throw new TsIndexIntegrityError(`${kind}_symlink_rejected`);
    throw new TsIndexIntegrityError(`${kind}_open_failed`);
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new TsIndexIntegrityError(`${kind}_not_regular_file`);
    return fd;
  } catch (error: unknown) {
    try { fs.closeSync(fd); } catch (_) { /* best effort */ }
    if (error instanceof TsIndexIntegrityError) throw error;
    throw new TsIndexIntegrityError(`${kind}_stat_failed`);
  }
}

function readExactLatest(fd: number, buffer: Buffer, position: number, reason: string): void {
  let offset = 0;
  while (offset < buffer.length) {
    const bytesRead = fs.readSync(fd, buffer, offset, buffer.length - offset, position + offset);
    if (bytesRead <= 0) throw new TsIndexRetryError(reason);
    offset += bytesRead;
  }
}

function readLatestMeta(fd: number): TsIndexMeta {
  const stat = fs.fstatSync(fd);
  if (stat.size <= 0 || stat.size > TS_META_MAX_BYTES) {
    throw new TsIndexIntegrityError('invalid_metadata_size');
  }
  const buffer = Buffer.allocUnsafe(stat.size);
  readExactLatest(fd, buffer, 0, 'metadata_short_read');
  try {
    const meta = JSON.parse(buffer.toString('utf8')) as TsIndexMeta;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      throw new Error('metadata must be an object');
    }
    return meta;
  } catch (_) {
    throw new TsIndexIntegrityError('invalid_metadata');
  }
}

function assertLatestReadRequest(tsDir: unknown, symbol: unknown, timeframe: unknown): void {
  if (typeof tsDir !== 'string' || tsDir.length === 0
    || typeof symbol !== 'string' || symbol.length === 0 || symbol.length > 128
    || typeof timeframe !== 'string' || !/^[a-zA-Z0-9_]{1,32}$/.test(timeframe)) {
    throw new TsIndexIntegrityError('invalid_read_identity');
  }
}

function decodeLatestRecord(buffer: Buffer, offset: number, meta: TsIndexMeta) {
  const values: number[] = [];
  for (let index = 0; index < 6; index += 1) values.push(buffer.readDoubleLE(offset + index * 8));
  if (!values.every(Number.isFinite)) throw new TsIndexIntegrityError('invalid_record_values');
  const [ms, open, high, low, close, volume] = values as [number, number, number, number, number, number];
  let timestamp: string;
  try {
    timestamp = new Date(ms).toISOString();
  } catch (_) {
    throw new TsIndexIntegrityError('invalid_record_timestamp');
  }
  return {
    family:                 meta.family,
    provider:               meta.provider,
    symbol:                 meta.symbol,
    timeframe:              meta.timeframe,
    timestamp,
    open,
    high,
    low,
    close,
    volume,
    coordinate_id:          meta.coordinate_id || undefined,
    config_market:          meta.config_market || undefined,
    config_sector:          meta.config_sector || undefined,
    derived_from_timeframe: meta.derived_from || undefined,
  };
}

// [Security] Path Traversal Shielding: Both symbol and timeframe are sanitized
// to prevent escaping the time-series storage root directory via '../' traversal.
function tsIndexPath(tsDir: string, symbol: unknown, timeframe: unknown) {
  const safeSymbol = String(symbol || '').replace(/[^a-zA-Z0-9_]/g, '_');
  const safeTimeframe = String(timeframe || '').replace(/[^a-zA-Z0-9_]/g, '_');
  return {
    bin:  path.join(tsDir, `${safeSymbol}_${safeTimeframe}.bin`),
    meta: path.join(tsDir, `${safeSymbol}_${safeTimeframe}.meta.json`),
  };
}

function atomicTempPath(targetPath: string): string {
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
  return `${targetPath}.${suffix}.tmp`;
}

function renameWithRetry(src: string, dest: string, retries: number = 5, delayMs: number = 50): void {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (error: unknown) {
      if (attempt === retries - 1) throw error;
      if ((error as { code?: string } | null)?.code === 'ENOENT') {
        try { fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch (_) { /* retry below */ }
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

function tsWriteLockPath(tsDir: string, symbol: unknown, timeframe: unknown): string {
  return `${tsIndexPath(tsDir, symbol, timeframe).bin}.write.lock`;
}

function tsWriteLockOptions() {
  return {
    timeoutMs: process.env.SOVEREIGN_TS_WRITE_LOCK_TIMEOUT_MS,
    staleMs: process.env.SOVEREIGN_TS_WRITE_LOCK_STALE_MS,
  };
}

function requireTsWriteLock(lockHandle: TsIndexLockHandle | null | undefined): void {
  if (refreshFileLockSync(lockHandle)) return;
  const error = new Error(`Lost ownership of time-series write lock: ${lockHandle?.path || 'unknown'}`) as Error & { code?: string };
  error.code = 'ELOCKLOST';
  throw error;
}

function encodeTsRecords(records: EncodedTsRecord[]): Buffer {
  const buffer = Buffer.allocUnsafe(records.length * TS_RECORD_BYTES);
  for (let index = 0; index < records.length; index += 1) {
    const item = records[index];
    if (!item) continue;
    const { ms, r } = item;
    const offset = index * TS_RECORD_BYTES;
    buffer.writeDoubleLE(ms, offset);
    buffer.writeDoubleLE(Number(r.open) || 0, offset + 8);
    buffer.writeDoubleLE(Number(r.high) || 0, offset + 16);
    buffer.writeDoubleLE(Number(r.low) || 0, offset + 24);
    buffer.writeDoubleLE(Number(r.close) || 0, offset + 32);
    buffer.writeDoubleLE(Number(r.volume) || 0, offset + 40);
  }
  return buffer;
}

function tryAppendBin(bin: string, metaPath: string, meta: TsIndexMeta, incoming: EncodedTsRecord[]): boolean {
  if (incoming.length === 0 || !fs.existsSync(bin) || !fs.existsSync(metaPath)) return false;

  try {
    JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch (_) {
    return false;
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(bin, 'r+');
    const header = Buffer.allocUnsafe(TS_HEADER_BYTES);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length) return false;
    if (header.toString('ascii', 0, 4) !== TS_MAGIC) return false;

    const existingCount = header.readUInt32LE(4);
    const expectedBytes = TS_HEADER_BYTES + existingCount * TS_RECORD_BYTES;
    if (fs.fstatSync(fd).size < expectedBytes) return false;

    if (existingCount > 0) {
      const lastTimestamp = Buffer.allocUnsafe(8);
      const lastOffset = TS_HEADER_BYTES + (existingCount - 1) * TS_RECORD_BYTES;
      if (fs.readSync(fd, lastTimestamp, 0, 8, lastOffset) !== 8) return false;
      const firstIncoming = incoming[0];
      if (!firstIncoming || firstIncoming.ms <= lastTimestamp.readDoubleLE(0)) return false;
    }

    const encoded = encodeTsRecords(incoming);
    fs.writeSync(fd, encoded, 0, encoded.length, expectedBytes);
    fs.ftruncateSync(fd, expectedBytes + encoded.length);
    fs.fsyncSync(fd);

    const countBuffer = Buffer.allocUnsafe(4);
    const count = existingCount + incoming.length;
    countBuffer.writeUInt32LE(count, 0);
    fs.writeSync(fd, countBuffer, 0, countBuffer.length, 4);
    fs.fsyncSync(fd);

    const tempMeta = atomicTempPath(metaPath);
    fs.writeFileSync(tempMeta, JSON.stringify({ ...meta, count }), 'utf8');
    renameWithRetry(tempMeta, metaPath);
    return true;
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* Best effort after a failed append. */ }
    }
  }
}

function classifyTailOverlap(
  bin: string,
  metaPath: string,
  incoming: EncodedTsRecord[],
): { kind: 'append' | 'duplicate'; records: EncodedTsRecord[] } | null {
  if (incoming.length === 0 || !fs.existsSync(bin) || !fs.existsSync(metaPath)) return null;

  let fd: number | undefined;
  try {
    JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    fd = fs.openSync(bin, 'r');
    const header = Buffer.allocUnsafe(TS_HEADER_BYTES);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length
      || header.toString('ascii', 0, 4) !== TS_MAGIC) return null;
    const count = header.readUInt32LE(4);
    const expectedBytes = TS_HEADER_BYTES + count * TS_RECORD_BYTES;
    if (fs.fstatSync(fd).size < expectedBytes || count === 0) return null;

    const recordAt = (index: number): Buffer | null => {
      const record = Buffer.allocUnsafe(TS_RECORD_BYTES);
      const offset = TS_HEADER_BYTES + index * TS_RECORD_BYTES;
      if (fs.readSync(fd!, record, 0, record.length, offset) !== record.length) return null;
      return record;
    };
    const timestampAt = (index: number): number | null => {
      const record = recordAt(index);
      return record ? record.readDoubleLE(0) : null;
    };
    const findTimestamp = (timestamp: number): number => {
      let low = 0;
      let high = count - 1;
      while (low <= high) {
        const middle = low + Math.floor((high - low) / 2);
        const value = timestampAt(middle);
        if (value === null) return -1;
        if (value === timestamp) return middle;
        if (value < timestamp) low = middle + 1;
        else high = middle - 1;
      }
      return -1;
    };

    const appendable: EncodedTsRecord[] = [];
    const lastTimestamp = timestampAt(count - 1);
    if (lastTimestamp === null) return null;
    for (const item of incoming) {
      if (item.ms > lastTimestamp) {
        appendable.push(item);
        continue;
      }
      const index = findTimestamp(item.ms);
      if (index < 0) return null;
      const existing = recordAt(index);
      const incomingRecord = encodeTsRecords([item]);
      if (!existing || !existing.equals(incomingRecord)) return null;
    }
    return { kind: appendable.length > 0 ? 'append' : 'duplicate', records: appendable };
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* Best effort after classification. */ }
    }
  }
}

function isValidOhlcvRecord(r: unknown): r is TsOhlcvInput {
  if (!r || typeof r !== 'object') return false;
  const rec = r as TsOhlcvInput;
  const c = Number(rec.close);
  if (!Number.isFinite(c) || c < 0) return false;
  const o = rec.open !== undefined && rec.open !== null ? Number(rec.open) : c;
  const h = rec.high !== undefined && rec.high !== null ? Number(rec.high) : Math.max(o, c);
  const l = rec.low !== undefined && rec.low !== null ? Number(rec.low) : Math.min(o, c);
  const v = rec.volume !== undefined && rec.volume !== null ? Number(rec.volume) : 0;
  return Number.isFinite(o) && Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(v)
    && o >= 0 && h >= 0 && l >= 0 && v >= 0
    && h >= l && o >= l && o <= h && c >= l && c <= h;
}

function mergeWriteBinUnlocked(
  tsDir: string,
  meta: TsIndexMeta,
  incoming: TsOhlcvInput[],
  lockHandle: TsIndexLockHandle,
): void {
  const inc: EncodedTsRecord[] = [];
  for (const r of incoming) {
    const ms = Date.parse(r.timestamp);
    if (Number.isFinite(ms) && isValidOhlcvRecord(r)) inc.push({ ms, r });
  }
  inc.sort((a, b) => a.ms - b.ms);
  const incDedup: EncodedTsRecord[] = [];
  let prevMs: number | null = null;
  for (const x of inc) {
    if (x.ms !== prevMs) { incDedup.push(x); prevMs = x.ms; }
  }

  const { bin, meta: metaPath } = tsIndexPath(tsDir, meta.symbol, meta.timeframe);

  requireTsWriteLock(lockHandle);
  // What: Case-insensitive provider priority resolution shared across append and merge paths.
  // Does: Reads existing canonical metadata before tryAppendBin and preserves the higher-priority provider in effectiveMeta.
  // Why: Prevents lower-priority writers (e.g. yahoo) from overwriting higher-priority canonical attribution (e.g. binance) on append or tie.
  let existProvider = '';
  if (fs.existsSync(metaPath)) {
    try { existProvider = String(JSON.parse(fs.readFileSync(metaPath, 'utf8')).provider || '').trim(); } catch (_) { /* keep '' */ }
  }
  const existingPriority = PROVIDER_PRIORITY[existProvider.toLowerCase()] ?? 0;
  const incomingPriority = PROVIDER_PRIORITY[String(meta.provider || '').trim().toLowerCase()] ?? 0;
  const existingWinsOnTie = existingPriority > incomingPriority;
  const effectiveMeta: TsIndexMeta = existingWinsOnTie && existProvider
    ? { ...meta, provider: existProvider }
    : meta;

  const tail = classifyTailOverlap(bin, metaPath, incDedup);
  if (tail?.kind === 'duplicate') return;
  if (tail?.kind === 'append' && tryAppendBin(bin, metaPath, effectiveMeta, tail.records)) return;

  // Fail-closed C++ streaming merger path.
  // Discovers sovereign_wealth via canonical findBackendBinary() and delegates binary TS merges strictly to C++.
  // Without fail-closed enforcement, missing or disabled C++ binaries silently fall back to a divergent JS merger.
  if (isCppDisabled()) {
    const error = new TsIndexIntegrityError('native_cpp_disabled: SOVEREIGN_DISABLE_CPP is enabled (fail-closed)');
    error.code = 'NATIVE_CPP_UNAVAILABLE';
    throw error;
  }
  const backendBin = findBackendBinary();
  if (!backendBin) {
    const error = new TsIndexIntegrityError('native_cpp_missing: sovereign_wealth binary not found via findBackendBinary() (fail-closed)');
    error.code = 'NATIVE_CPP_UNAVAILABLE';
    throw error;
  }

  const outTmp = atomicTempPath(bin);
  let tmpMeta: string | null = null;
  try {
    const incBuffer = encodeTsRecords(incDedup);
    const incHeader = Buffer.allocUnsafe(TS_HEADER_BYTES);
    incHeader.write(TS_MAGIC, 0, 'ascii');
    incHeader.writeUInt32LE(incDedup.length, 4);
    const inputBuffer = Buffer.concat([incHeader, incBuffer]);

    const args = [
      'ts-merge',
      '--incoming', '-',
      '--out', outTmp,
    ];
    if (fs.existsSync(bin)) {
      args.push('--existing', bin);
    }
    if (existingWinsOnTie) {
      args.push('--existing-wins');
    }

    const res = spawnSync(backendBin, args, {
      input: inputBuffer,
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 64 * 1024 * 1024,
      shell: false,
    });
    recordComputeEvent({ stage: 'ts_index_storage', command: args[0] || 'merge', engine: 'native_cpp', binaryPath: backendBin, ok: res.status === 0, detail: res.error?.message || null });

    if (res.error) {
      throw new TsIndexIntegrityError(`native_ts_merge_spawn_failed:${res.error.message}`);
    }
    if (res.status !== 0) {
      throw new TsIndexIntegrityError(`native_ts_merge_exit_${String(res.status)}`);
    }
    let payload: { ok?: boolean; count?: number } | null;
    try { payload = JSON.parse((res.stdout || '').trim()) as { ok?: boolean; count?: number }; } catch (_) { payload = null; }
    if (!payload || !payload.ok) {
      throw new TsIndexIntegrityError('native_ts_merge_invalid_payload');
    }
    requireTsWriteLock(lockHandle);
    // What: Staged metadata preparation prior to canonical bin publication.
    // Does: Writes tmpMeta before renaming outTmp -> bin, then immediately renames tmpMeta -> metaPath.
    // Why: Minimizes the initial-creation window where .bin exists without .meta.json under concurrent readers.
    const count = payload.count;
    tmpMeta = atomicTempPath(metaPath);
    fs.writeFileSync(tmpMeta, JSON.stringify({ ...effectiveMeta, count }), 'utf8');
    renameWithRetry(outTmp, bin);
    renameWithRetry(tmpMeta, metaPath);
  } finally {
    try { if (fs.existsSync(outTmp)) fs.unlinkSync(outTmp); } catch (_) {}
    try { if (tmpMeta && fs.existsSync(tmpMeta)) fs.unlinkSync(tmpMeta); } catch (_) {}
  }
}

function mergeWriteBin(tsDir: string, meta: TsIndexMeta, incoming: TsOhlcvInput[]) {
  const lockPath = tsWriteLockPath(tsDir, meta.symbol, meta.timeframe);
  return withFileLockSync(
    lockPath,
    (lockHandle: TsIndexLockHandle) => mergeWriteBinUnlocked(tsDir, meta, incoming, lockHandle),
    tsWriteLockOptions(),
  );
}

function writeTsIndex(tsDir: string, snapshot: { sources?: TsOhlcvInput[] } | null | undefined): void {
  if (!snapshot || !Array.isArray(snapshot.sources)) return;
  fs.mkdirSync(tsDir, { recursive: true });

  const groups = new Map<string, { records: TsOhlcvInput[]; meta: TsIndexMeta | null }>();
  for (const s of snapshot.sources) {
    if (!s.family || !OHLCV_FAMILIES.has(s.family)) continue;
    if (!s.symbol || !s.timeframe || !s.timestamp) continue;
    const key = `${s.symbol}\0${s.timeframe}`;
    let g = groups.get(key);
    if (!g) {
      g = { records: [], meta: null };
      groups.set(key, g);
    }
    g.records.push(s);
    if (!g.meta) {
      g.meta = {
        symbol: s.symbol,
        timeframe: s.timeframe,
        family: s.family,
        provider: s.provider || '',
        coordinate_id: s.coordinate_id || '',
        config_market: s.config_market || '',
        config_sector: s.config_sector || '',
        ...(s.derived_from_timeframe ? { derived_from: s.derived_from_timeframe } : {}),
      };
    }
  }

  if (process.env.SOVEREIGN_TS_STORAGE === 'segments') {
    const { appendSegment } = require('./append_only_segments.ts');
    for (const [, { records, meta }] of groups) {
      if (!meta || records.length === 0) continue;
      appendSegment(tsDir, meta, records);
    }
    return;
  }

  for (const [, { records, meta }] of groups) {
    if (!meta || records.length === 0) continue;
    mergeWriteBin(tsDir, meta, records);
  }
}

function readCanonicalTsIndex(tsDir: string, symbol: string, timeframe: string) {
  const { bin, meta: metaPath } = tsIndexPath(tsDir, symbol, timeframe);
  if (!fs.existsSync(bin) || !fs.existsSync(metaPath)) return null;

  const buf = fs.readFileSync(bin);
  if (buf.length < TS_HEADER_BYTES) return null;
  if (buf.toString('ascii', 0, 4) !== TS_MAGIC) return null;

  const count = buf.readUInt32LE(4);
  if (buf.length < TS_HEADER_BYTES + count * TS_RECORD_BYTES) return null;

  let meta: TsIndexMeta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as TsIndexMeta; } catch (_) { return null; }

  const records = [];
  for (let i = 0; i < count; i++) {
    const off = TS_HEADER_BYTES + i * TS_RECORD_BYTES;
    const ts = buf.readDoubleLE(off);
    records.push({
      family:                 meta.family,
      provider:               meta.provider,
      symbol:                 meta.symbol,
      timeframe:              meta.timeframe,
      timestamp:              new Date(ts).toISOString(),
      open:                   buf.readDoubleLE(off + 8),
      high:                   buf.readDoubleLE(off + 16),
      low:                    buf.readDoubleLE(off + 24),
      close:                  buf.readDoubleLE(off + 32),
      volume:                 buf.readDoubleLE(off + 40),
      coordinate_id:          meta.coordinate_id || undefined,
      config_market:          meta.config_market || undefined,
      config_sector:          meta.config_sector || undefined,
      derived_from_timeframe: meta.derived_from || undefined,
    });
  }
  return records;
}

function mergeCanonicalAndSegments(canonical: unknown[] | null, segments: unknown[] | null) {
  if (!canonical) return segments;
  if (!segments) return canonical;
  const { mergeRecords } = require('./append_only_segments.ts');
  return mergeRecords([canonical, segments]);
}

function readTsIndex(tsDir: string, symbol: string, timeframe: string) {
  const canonical = readCanonicalTsIndex(tsDir, symbol, timeframe);
  const { readSegments } = require('./append_only_segments.ts');
  const segments = readSegments(tsDir, symbol, timeframe);
  return mergeCanonicalAndSegments(canonical, segments);
}

function readLatestCanonicalOnce(tsDir: string, symbol: string, timeframe: string) {
  const { bin, meta: metaPath } = tsIndexPath(tsDir, symbol, timeframe);
  let binFd: number | null | undefined;
  let metaFd: number | null | undefined;
  try {
    binFd = openLatestReadFile(bin, 'canonical_bin');
    metaFd = openLatestReadFile(metaPath, 'canonical_meta');
    if (binFd === null && metaFd === null) return null;
    // What: Retryable missing-metadata check during initial canonical index creation.
    // Does: Throws TsIndexRetryError so readLatestCanonical retries before failing closed with TsIndexIntegrityError.
    // Why: Prevents transient false-positive missing_canonical_metadata errors between .bin rename and .meta.json rename.
    if (metaFd === null) throw new TsIndexRetryError('missing_canonical_metadata');

    const meta = readLatestMeta(metaFd);
    if (meta.symbol !== symbol || meta.timeframe !== timeframe) {
      throw new TsIndexIntegrityError('canonical_identity_mismatch');
    }
    if (binFd === null) {
      if (meta.count === 0 && Number.isFinite(meta.last_checked)) return null;
      throw new TsIndexIntegrityError('missing_canonical_bin');
    }

    const before = fs.fstatSync(binFd);
    const header = Buffer.allocUnsafe(TS_HEADER_BYTES);
    readExactLatest(binFd, header, 0, 'canonical_header_short_read');
    if (header.toString('ascii', 0, 4) !== TS_MAGIC) {
      throw new TsIndexIntegrityError('invalid_canonical_header');
    }
    const count = header.readUInt32LE(4);
    if (!Number.isInteger(meta.count) || meta.count !== count) {
      throw new TsIndexRetryError('canonical_metadata_count_mismatch');
    }
    const expectedBytes = TS_HEADER_BYTES + count * TS_RECORD_BYTES;
    if (before.size !== expectedBytes) throw new TsIndexRetryError('canonical_length_mismatch');
    if (count === 0) {
      const after = fs.fstatSync(binFd);
      const stableHeader = Buffer.allocUnsafe(TS_HEADER_BYTES);
      readExactLatest(binFd, stableHeader, 0, 'canonical_header_short_read');
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs
        || !stableHeader.equals(header)) {
        throw new TsIndexRetryError('canonical_changed_during_read');
      }
      return null;
    }

    const tailCount = Math.min(2, count);
    const tail = Buffer.allocUnsafe(tailCount * TS_RECORD_BYTES);
    const tailPosition = TS_HEADER_BYTES + (count - tailCount) * TS_RECORD_BYTES;
    readExactLatest(binFd, tail, tailPosition, 'canonical_tail_short_read');
    const latestOffset = (tailCount - 1) * TS_RECORD_BYTES;
    const record = decodeLatestRecord(tail, latestOffset, meta);
    const latestMs = Date.parse(record.timestamp);
    if (tailCount === 2 && tail.readDoubleLE(0) >= latestMs) {
      throw new TsIndexIntegrityError('non_monotonic_canonical_tail');
    }

    const after = fs.fstatSync(binFd);
    const stableHeader = Buffer.allocUnsafe(TS_HEADER_BYTES);
    readExactLatest(binFd, stableHeader, 0, 'canonical_header_short_read');
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs
      || !stableHeader.equals(header)) {
      throw new TsIndexRetryError('canonical_changed_during_read');
    }
    return { record, recordCount: count };
  } catch (error) {
    if (error instanceof TsIndexIntegrityError || error instanceof TsIndexRetryError) throw error;
    throw new TsIndexIntegrityError('canonical_read_failed');
  } finally {
    if (binFd !== null && binFd !== undefined) {
      try { fs.closeSync(binFd); } catch (_) { /* best effort */ }
    }
    if (metaFd !== null && metaFd !== undefined) {
      try { fs.closeSync(metaFd); } catch (_) { /* best effort */ }
    }
  }
}

function readLatestCanonical(tsDir: string, symbol: string, timeframe: string) {
  let retryReason: string | null = null;
  for (let attempt = 0; attempt < TS_LATEST_READ_RETRIES; attempt += 1) {
    try {
      return readLatestCanonicalOnce(tsDir, symbol, timeframe);
    } catch (error: unknown) {
      if (!(error instanceof TsIndexRetryError)) throw error;
      retryReason = error.reason;
    }
  }
  throw new TsIndexIntegrityError(retryReason || 'canonical_unstable');
}

function readLatestTsRecord(tsDir: string, symbol: string, timeframe: string) {
  assertLatestReadRequest(tsDir, symbol, timeframe);
  const canonical = readLatestCanonical(tsDir, symbol, timeframe);
  const { readLatestSegmentsWithMetadata } = require('./append_only_segments.ts');
  const segments = readLatestSegmentsWithMetadata(tsDir, symbol, timeframe);
  if (!canonical && !segments) return null;
  if (!segments) return { ...canonical, sourceMode: 'canonical' };
  if (!canonical) return { ...segments, sourceMode: 'segments' };

  const canonicalMs = Date.parse(canonical.record.timestamp);
  const segmentMs = Date.parse(segments.record.timestamp);
  let record = canonical.record;
  if (segmentMs > canonicalMs) {
    record = segments.record;
  } else if (segmentMs === canonicalMs) {
    const canonicalPriority = PROVIDER_PRIORITY[String(canonical.record.provider || '').toLowerCase()] || 0;
    const segmentPriority = PROVIDER_PRIORITY[String(segments.record.provider || '').toLowerCase()] || 0;
    if (segmentPriority >= canonicalPriority) record = segments.record;
  }
  return { record, recordCount: null, sourceMode: 'merged' };
}

function readCanonicalTsIndexSince(tsDir: string, symbol: string, timeframe: string, sinceMs: number) {
  if (!Number.isFinite(sinceMs)) return readTsIndex(tsDir, symbol, timeframe);
  const { bin, meta: metaPath } = tsIndexPath(tsDir, symbol, timeframe);
  if (!fs.existsSync(bin) || !fs.existsSync(metaPath)) return null;

  const buf = fs.readFileSync(bin);
  if (buf.length < TS_HEADER_BYTES) return null;
  if (buf.toString('ascii', 0, 4) !== TS_MAGIC) return null;

  const count = buf.readUInt32LE(4);
  if (buf.length < TS_HEADER_BYTES + count * TS_RECORD_BYTES) return null;

  let meta: TsIndexMeta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as TsIndexMeta; } catch (_) { return null; }

  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const ms = buf.readDoubleLE(TS_HEADER_BYTES + mid * TS_RECORD_BYTES);
    if (ms < sinceMs) lo = mid + 1; else hi = mid;
  }

  const records = [];
  for (let i = lo; i < count; i++) {
    const off = TS_HEADER_BYTES + i * TS_RECORD_BYTES;
    const ts = buf.readDoubleLE(off);
    records.push({
      family:                 meta.family,
      provider:               meta.provider,
      symbol:                 meta.symbol,
      timeframe:              meta.timeframe,
      timestamp:              new Date(ts).toISOString(),
      open:                   buf.readDoubleLE(off + 8),
      high:                   buf.readDoubleLE(off + 16),
      low:                    buf.readDoubleLE(off + 24),
      close:                  buf.readDoubleLE(off + 32),
      volume:                 buf.readDoubleLE(off + 40),
      coordinate_id:          meta.coordinate_id || undefined,
      config_market:          meta.config_market || undefined,
      config_sector:          meta.config_sector || undefined,
      derived_from_timeframe: meta.derived_from || undefined,
    });
  }
  return records;
}

function readTsIndexSince(tsDir: string, symbol: string, timeframe: string, sinceMs: number) {
  if (!Number.isFinite(sinceMs)) return readTsIndex(tsDir, symbol, timeframe);
  const canonical = readCanonicalTsIndexSince(tsDir, symbol, timeframe, sinceMs);
  const { readSegments } = require('./append_only_segments.ts');
  const segments = readSegments(tsDir, symbol, timeframe, sinceMs);
  return mergeCanonicalAndSegments(canonical, segments);
}

export { TS_MAGIC, TS_HEADER_BYTES, TS_RECORD_BYTES, OHLCV_FAMILIES, TsIndexIntegrityError, TsIndexRetryError, tsWriteLockPath, mergeWriteBin, writeTsIndex, readTsIndex, readCanonicalTsIndex, readLatestTsRecord, readTsIndexSince, tsIndexPath, atomicTempPath, renameWithRetry };
