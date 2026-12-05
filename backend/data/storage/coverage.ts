
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { familyFreshnessThresholdMs } = require('../../research/contracts/analysis/validation.ts') as {
  familyFreshnessThresholdMs: (input: { family: string; timeframe: string }) => number | null;
};

export interface CoverageInfo {
  exists: boolean;
  count: number;
  lastBarMs: number | null;
  firstBarMs: number | null;
  ageMs: number | null;
  notFoundCheckedMs: number | null;
  provider?: string;
  derivedFrom?: string | null;
}

const DEAD_SYMBOL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GRAIN_MIN_SPAN_MS = 730 * 24 * 60 * 60 * 1000;
const GRAIN_DENSITY_FLOOR: Readonly<Record<string, number>> = { '5m': 10, '15m': 5, '30m': 3, '1h': 2, '4h': 1.5 };
const GRAIN_SAMPLE_SIZE = 512;
const GRAIN_SESSION_FAMILIES = new Set(['equities', 'indices', 'commodities']);
const GRAIN_SESSION_ACTIVE_DAY_FLOOR: Readonly<Record<string, number>> = { '5m': 10, '15m': 5, '30m': 3, '1h': 2, '4h': 1.5 };
const GRAIN_TIMEFRAME_MINUTES: Readonly<Record<string, number>> = { '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 };
const GRAIN_MAX_GAP_MULTIPLIER = 2;

function isGrainSuspect(timeframe: string, count: number, firstBarMs: number | null, lastBarMs: number | null) {
  const floor = GRAIN_DENSITY_FLOOR[timeframe];
  if (floor === undefined || !count || firstBarMs == null || lastBarMs == null) {
    return { suspect: false, barsPerDay: null as number | null, spanDays: null as number | null, floor: floor ?? null };
  }
  const spanMs = lastBarMs - firstBarMs;
  const spanDays = spanMs / 86400000;
  const barsPerDay = spanDays > 0 ? count / spanDays : count;
  const suspect = spanMs > GRAIN_MIN_SPAN_MS && barsPerDay < floor;
  return { suspect, barsPerDay: +barsPerDay.toFixed(2), spanDays: Math.round(spanDays), floor };
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? null;
}

function classifyRecentGrainCadence(timeframe: string, family: string, timestamps: number[]) {
  const floor = GRAIN_SESSION_ACTIVE_DAY_FLOOR[timeframe] ?? null;
  const timeframeMinutes = GRAIN_TIMEFRAME_MINUTES[timeframe] ?? null;
  const policy = {
    sample_size: GRAIN_SAMPLE_SIZE,
    min_bars_per_active_day: floor,
    max_median_within_day_gap_minutes: timeframeMinutes === null
      ? null
      : timeframeMinutes * GRAIN_MAX_GAP_MULTIPLIER,
  };

  if (!GRAIN_SESSION_FAMILIES.has(family)) {
    return {
      status: 'unexplained',
      blocking: true,
      reason: 'continuous_market_density_below_floor',
      policy,
    };
  }

  const finite = [...new Set((timestamps || []).filter(Number.isFinite))].sort((a, b) => a - b);
  const byDay = new Map<string, number[]>();
  for (const timestamp of finite) {
    const day = new Date(timestamp).toISOString().slice(0, 10);
    let list = byDay.get(day);
    if (!list) {
      list = [];
      byDay.set(day, list);
    }
    list.push(timestamp);
  }

  const daySamples = [...byDay.values()];
  const completeDays = daySamples.length > 2 ? daySamples.slice(1, -1) : daySamples;
  const dailyCounts = completeDays.map((day) => day.length);
  const withinDayGaps: number[] = [];
  for (const day of completeDays) {
    for (let index = 1; index < day.length; index += 1) {
      withinDayGaps.push(((day[index] ?? 0) - (day[index - 1] ?? 0)) / 60000);
    }
  }

  const sampledBars = dailyCounts.reduce((sum, count) => sum + count, 0);
  const barsPerActiveDay = completeDays.length > 0 ? sampledBars / completeDays.length : null;
  const medianWithinDayGapMinutes = median(withinDayGaps);
  const sample = {
    bars: finite.length,
    active_days: daySamples.length,
    complete_active_days: completeDays.length,
    bars_per_active_day: barsPerActiveDay === null ? null : +barsPerActiveDay.toFixed(2),
    median_bars_per_active_day: median(dailyCounts),
    median_within_day_gap_minutes: medianWithinDayGapMinutes,
  };

  if (completeDays.length < 5 || barsPerActiveDay === null || medianWithinDayGapMinutes === null || floor === null || policy.max_median_within_day_gap_minutes === null) {
    return {
      status: 'unexplained',
      blocking: true,
      reason: 'insufficient_recent_cadence_sample',
      policy,
      sample,
    };
  }

  const densityMatches = barsPerActiveDay >= floor;
  const gapMatches = medianWithinDayGapMinutes <= policy.max_median_within_day_gap_minutes;
  const status = densityMatches && gapMatches ? 'cadence_plausible' : 'unexplained';
  const reason = status === 'cadence_plausible'
    ? 'recent_session_cadence_matches_timeframe'
    : !densityMatches && !gapMatches
      ? 'recent_density_and_gap_mismatch'
      : !densityMatches
        ? 'recent_active_day_density_below_floor'
        : 'recent_within_day_gap_exceeds_timeframe';

  return {
    status,
    blocking: status === 'unexplained',
    reason,
    policy,
    sample,
  };
}

const TS_MAGIC = 'SOVT';
const TS_HEADER_BYTES = 8;
const TS_RECORD_BYTES = 6 * 8;

function binPaths(tsDir: string, symbol: string, timeframe: string): { bin: string; meta: string } {
  const safe = String(symbol).replace(/[^a-zA-Z0-9_]/g, '_');
  return {
    bin: path.join(tsDir, `${safe}_${timeframe}.bin`),
    meta: path.join(tsDir, `${safe}_${timeframe}.meta.json`),
  };
}

function readCoverage(tsDir: string, symbol: string, timeframe: string, now = Date.now()): CoverageInfo {
  const empty: CoverageInfo = { exists: false, count: 0, lastBarMs: null, firstBarMs: null, ageMs: null, notFoundCheckedMs: null };
  const { bin, meta } = binPaths(tsDir, symbol, timeframe);
  try {
    const { readManifest } = require('./append_only_segments.ts') as {
      readManifest: (dir: string, sym: string, tf: string) => unknown;
    };
    if (readManifest(tsDir, symbol, timeframe)) {
      const { readTsIndex } = require('../../research/contracts/analysis/validation.ts') as {
        readTsIndex: (dir: string, sym: string, tf: string) => Array<{ timestamp: string; provider?: string; derived_from_timeframe?: string }> | null;
      };
      const records = readTsIndex(tsDir, symbol, timeframe);
      if (!records || records.length === 0) return { ...empty, exists: true };
      const firstBarMs = Date.parse(records[0]!.timestamp);
      const last = records[records.length - 1]!;
      const lastBarMs = Date.parse(last.timestamp);
      return {
        exists: true,
        count: records.length,
        firstBarMs,
        lastBarMs,
        ageMs: Number.isFinite(lastBarMs) ? now - lastBarMs : null,
        notFoundCheckedMs: null,
        provider: last.provider || 'unknown',
        derivedFrom: last.derived_from_timeframe || null,
      };
    }
  } catch {
    return empty;
  }
  if (!fs.existsSync(bin)) {
    try {
      const { segmentCoverage } = require('./append_only_segments.ts') as {
        segmentCoverage: (dir: string, sym: string, tf: string) => CoverageInfo | null;
      };
      const segment = segmentCoverage(tsDir, symbol, timeframe);
      if (segment) {
        return {
          ...segment,
          ageMs: segment.lastBarMs === null ? null : now - segment.lastBarMs,
          notFoundCheckedMs: null,
        };
      }
    } catch { /* retain the canonical empty result if segment metadata is invalid */ }
    if (fs.existsSync(meta)) {
      try {
        const m = JSON.parse(fs.readFileSync(meta, 'utf8')) as { last_checked?: number };
        if (m.last_checked) {
          return { exists: true, count: 0, lastBarMs: null, firstBarMs: null, ageMs: null, notFoundCheckedMs: m.last_checked };
        }
      } catch { /* ignore */ }
    }
    return empty;
  }
  if (!fs.existsSync(meta)) return empty;

  let fd: number | undefined;
  try {
    fd = fs.openSync(bin, 'r');
    const header = Buffer.allocUnsafe(TS_HEADER_BYTES);
    const headRead = fs.readSync(fd, header, 0, TS_HEADER_BYTES, 0);
    if (headRead < TS_HEADER_BYTES || header.toString('ascii', 0, 4) !== TS_MAGIC) return empty;

    const count = header.readUInt32LE(4);
    if (count === 0) return { exists: true, count: 0, lastBarMs: null, firstBarMs: null, ageMs: null, notFoundCheckedMs: null };

    const firstBuf = Buffer.allocUnsafe(8);
    const firstRead = fs.readSync(fd, firstBuf, 0, 8, TS_HEADER_BYTES);
    const firstBarMs = firstRead >= 8 ? firstBuf.readDoubleLE(0) : null;

    const lastRecOff = TS_HEADER_BYTES + (count - 1) * TS_RECORD_BYTES;
    const tsBuf = Buffer.allocUnsafe(8);
    const tsRead = fs.readSync(fd, tsBuf, 0, 8, lastRecOff);
    if (tsRead < 8) return { exists: true, count, lastBarMs: null, firstBarMs, ageMs: null, notFoundCheckedMs: null };

    const lastBarMs = tsBuf.readDoubleLE(0);
    const ageMs = Number.isFinite(lastBarMs) ? now - lastBarMs : null;

    let provider = 'unknown';
    let derivedFrom: string | null = null;
    try {
      const m = JSON.parse(fs.readFileSync(meta, 'utf8')) as { provider?: string; derived_from?: string };
      if (m.provider) provider = m.provider;
      if (m.derived_from) derivedFrom = m.derived_from;
    } catch { /* ignore */ }

    return { exists: true, count, lastBarMs, firstBarMs, ageMs, notFoundCheckedMs: null, provider, derivedFrom };
  } catch {
    return empty;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

function readRecentTimestamps(tsDir: string, symbol: string, timeframe: string, limit = GRAIN_SAMPLE_SIZE): number[] {
  const { bin } = binPaths(tsDir, symbol, timeframe);
  try {
    const { readManifest } = require('./append_only_segments.ts') as {
      readManifest: (dir: string, sym: string, tf: string) => unknown;
    };
    if (readManifest(tsDir, symbol, timeframe)) {
      const { readTsIndex } = require('../../research/contracts/analysis/validation.ts') as {
        readTsIndex: (dir: string, sym: string, tf: string) => Array<{ timestamp: string }> | null;
      };
      const records = readTsIndex(tsDir, symbol, timeframe) || [];
      return records.slice(-Math.max(1, Math.min(4096, Math.floor(limit))))
        .map((record) => Date.parse(record.timestamp))
        .filter(Number.isFinite);
    }
  } catch {
    return [];
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(bin, 'r');
    const header = Buffer.allocUnsafe(TS_HEADER_BYTES);
    if (fs.readSync(fd, header, 0, TS_HEADER_BYTES, 0) < TS_HEADER_BYTES) return [];
    if (header.toString('ascii', 0, 4) !== TS_MAGIC) return [];

    const count = header.readUInt32LE(4);
    const sampleCount = Math.min(count, Math.max(1, Math.min(4096, Math.floor(limit))));
    if (sampleCount === 0) return [];

    const startRecord = count - sampleCount;
    const buffer = Buffer.allocUnsafe(sampleCount * TS_RECORD_BYTES);
    const bytesRead = fs.readSync(
      fd,
      buffer,
      0,
      buffer.length,
      TS_HEADER_BYTES + startRecord * TS_RECORD_BYTES,
    );
    const timestamps: number[] = [];
    for (let offset = 0; offset + 8 <= bytesRead; offset += TS_RECORD_BYTES) {
      const timestamp = buffer.readDoubleLE(offset);
      if (Number.isFinite(timestamp)) timestamps.push(timestamp);
    }
    return timestamps;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

function assessGrainIntegrity(tsDir: string, symbol: string, timeframe: string, family: string, coverage: CoverageInfo | null = null) {
  const cov = coverage || readCoverage(tsDir, symbol, timeframe);
  const raw = isGrainSuspect(timeframe, cov.count, cov.firstBarMs, cov.lastBarMs);
  const coverageDetails = {
    count: cov.count,
    first_bar_at: cov.firstBarMs !== null && Number.isFinite(cov.firstBarMs) ? new Date(cov.firstBarMs).toISOString() : null,
    last_bar_at: cov.lastBarMs !== null && Number.isFinite(cov.lastBarMs) ? new Date(cov.lastBarMs).toISOString() : null,
    provider: cov.provider || null,
    derived_from: cov.derivedFrom || null,
  };
  if (!raw.suspect) {
    return { ...raw, ...coverageDetails, status: 'clear', blocking: false, reason: null };
  }

  const cadence = classifyRecentGrainCadence(
    timeframe,
    family,
    readRecentTimestamps(tsDir, symbol, timeframe),
  );
  return { ...raw, ...coverageDetails, ...cadence };
}

function grainCadencePolicy() {
  return {
    initial_span_days: GRAIN_MIN_SPAN_MS / 86400000,
    initial_calendar_density_floor: { ...GRAIN_DENSITY_FLOOR },
    recent_sample_size: GRAIN_SAMPLE_SIZE,
    session_active_day_floor: { ...GRAIN_SESSION_ACTIVE_DAY_FLOOR },
    max_within_day_gap_multiplier: GRAIN_MAX_GAP_MULTIPLIER,
  };
}

function isFresh(tsDir: string, symbol: string, timeframe: string, family: string, now = Date.now()) {
  const cov = readCoverage(tsDir, symbol, timeframe, now);
  const thresholdMs = familyFreshnessThresholdMs({ family, timeframe });
  if (!cov.exists) return { fresh: false, reason: 'missing', ageMs: null as number | null, thresholdMs, count: 0, lastBarMs: null as number | null };
  if (cov.count === 0) {
    if (cov.notFoundCheckedMs && (now - cov.notFoundCheckedMs) < DEAD_SYMBOL_TTL_MS) {
      const ageMs = now - cov.notFoundCheckedMs;
      return { fresh: true, reason: 'not_found', ageMs, thresholdMs: DEAD_SYMBOL_TTL_MS, count: 0, lastBarMs: null as number | null };
    }
    return { fresh: false, reason: 'empty', ageMs: cov.ageMs, thresholdMs, count: cov.count, lastBarMs: cov.lastBarMs };
  }
  if (cov.lastBarMs === null) {
    return { fresh: false, reason: 'empty', ageMs: cov.ageMs, thresholdMs, count: cov.count, lastBarMs: cov.lastBarMs };
  }
  if (thresholdMs === null) {
    return { fresh: false, reason: 'no-threshold', ageMs: cov.ageMs, thresholdMs, count: cov.count, lastBarMs: cov.lastBarMs };
  }
  const fresh = cov.ageMs !== null && cov.ageMs <= thresholdMs;
  return {
    fresh,
    reason: fresh ? 'fresh' : 'stale',
    ageMs: cov.ageMs,
    thresholdMs,
    count: cov.count,
    lastBarMs: cov.lastBarMs,
  };
}

function summarizeUniverse(tsDir: string, jobs: Array<{ symbol: string; family: string; timeframe: string }>, now = Date.now()) {
  if (!Array.isArray(jobs)) return [];
  return jobs.map((j) => {
    const f = isFresh(tsDir, j.symbol, j.timeframe, j.family, now);
    return {
      symbol: j.symbol,
      family: j.family,
      timeframe: j.timeframe,
      exists: f.reason !== 'missing',
      count: f.count,
      lastBarMs: f.lastBarMs,
      ageMs: f.ageMs,
      fresh: f.fresh,
      reason: f.reason,
    };
  });
}

export { readCoverage, readRecentTimestamps, isFresh, summarizeUniverse, isGrainSuspect, classifyRecentGrainCadence, assessGrainIntegrity, grainCadencePolicy };
