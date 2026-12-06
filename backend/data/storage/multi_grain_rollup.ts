
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const {
  bucketStartFor,
  parseTimeframeMs,
} = require('../../scripts/data_ops/ingest_market_data/constants.ts') as {
  bucketStartFor: (ms: number, tf: string) => number;
  parseTimeframeMs: (tf: string) => number | null;
};
const { writeTsIndex } = require('./ts_index_storage.ts') as {
  writeTsIndex: (tsDir: string, payload: { sources: unknown[] }) => void;
};

export interface RollupBar {
  symbol: string;
  timeframe: string;
  family: string;
  provider: string;
  timestamp: string;
  timestampMs?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  coordinate_id?: string | undefined;
  config_market?: string | undefined;
  config_sector?: string | undefined;
  derived_from_timeframe?: string | undefined;
}

interface SanitizedBar extends RollupBar {
  timestampMs: number;
}

interface ActiveBucket {
  symbol: string;
  timeframe?: string;
  family: string;
  provider: string;
  startMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  count?: number;
}

const DEFAULT_ROLLUP_LADDER = ['5m', '15m', '30m', '1h', '4h', '1d'];

function sanitizeRecord(rec: Record<string, unknown> | null | undefined, defaultTimeframe = '1m'): SanitizedBar | null {
  if (!rec || typeof rec !== 'object') return null;
  const ms = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : Number(rec.timestamp || rec.openTime || rec.ms);
  if (!Number.isFinite(ms)) return null;

  const open = Number(rec.open);
  const high = Number(rec.high);
  const low = Number(rec.low);
  const close = Number(rec.close);
  const volume = Number(rec.volume);

  if (!Number.isFinite(open) || !Number.isFinite(close)) return null;

  const safeOpen = open;
  const safeClose = close;
  const safeHigh = Number.isFinite(high) ? Math.max(high, safeOpen, safeClose) : Math.max(safeOpen, safeClose);
  const safeLow = Number.isFinite(low) ? Math.min(low, safeOpen, safeClose) : Math.min(safeOpen, safeClose);
  const safeVolume = Number.isFinite(volume) && volume > 0 ? volume : 0;

  return {
    symbol: String(rec.symbol || '').toUpperCase(),
    timeframe: String(rec.timeframe || defaultTimeframe),
    family: String(rec.family || 'unknown'),
    provider: String(rec.provider || 'rollup'),
    timestamp: new Date(ms).toISOString(),
    timestampMs: ms,
    open: safeOpen,
    high: safeHigh,
    low: safeLow,
    close: safeClose,
    volume: safeVolume,
    coordinate_id: (rec.coordinate_id as string | undefined) || undefined,
    config_market: (rec.config_market as string | undefined) || undefined,
    config_sector: (rec.config_sector as string | undefined) || undefined,
    derived_from_timeframe: (rec.derived_from_timeframe as string | undefined) || undefined,
  };
}

function finalizeBucket(b: ActiveBucket, targetTf: string, baseTf: string): RollupBar {
  return {
    symbol: b.symbol,
    timeframe: targetTf,
    family: b.family,
    provider: b.provider,
    timestamp: new Date(b.startMs).toISOString(),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume,
    derived_from_timeframe: baseTf,
  };
}

function deriveMultiGrainInMemory(
  records: Array<Record<string, unknown>>,
  options: { baseTimeframe?: string; targetTimeframes?: string[]; includeBase?: boolean } = {},
) {
  if (!Array.isArray(records) || records.length === 0) {
    return { derived: {} as Record<string, RollupBar[]>, sources: [] as RollupBar[], counts: {} as Record<string, number> };
  }

  const baseTf = options.baseTimeframe || String(records[0]?.timeframe || '1m');
  const baseMs = parseTimeframeMs(baseTf) || 60000;

  const targetTfs = (options.targetTimeframes || DEFAULT_ROLLUP_LADDER).filter((tf) => {
    const ms = parseTimeframeMs(tf);
    return ms != null && ms > baseMs;
  });

  const sanitized: SanitizedBar[] = [];
  for (let i = 0; i < records.length; i++) {
    const s = sanitizeRecord(records[i], baseTf);
    if (s && s.symbol) sanitized.push(s);
  }

  if (sanitized.length === 0) {
    return { derived: {} as Record<string, RollupBar[]>, sources: [] as RollupBar[], counts: {} as Record<string, number> };
  }

  sanitized.sort((a, b) => a.timestampMs - b.timestampMs);

  const deduped: SanitizedBar[] = [];
  let prevMs = -1;
  let prevSym = '';
  for (let i = 0; i < sanitized.length; i++) {
    const cur = sanitized[i]!;
    if (cur.timestampMs === prevMs && cur.symbol === prevSym) {
      deduped[deduped.length - 1] = cur;
    } else {
      deduped.push(cur);
      prevMs = cur.timestampMs;
      prevSym = cur.symbol;
    }
  }

  const derived: Record<string, RollupBar[]> = {};
  const counts: Record<string, number> = {};
  for (const tf of targetTfs) {
    derived[tf] = [];
    counts[tf] = 0;
  }

  const bySymbol = new Map<string, SanitizedBar[]>();
  for (const bar of deduped) {
    let list = bySymbol.get(bar.symbol);
    if (!list) {
      list = [];
      bySymbol.set(bar.symbol, list);
    }
    list.push(bar);
  }

  for (const [symbol, symBars] of bySymbol) {
    const sample = symBars[0]!;
    const family = sample.family;
    const provider = sample.provider;

    for (const tf of targetTfs) {
      let currentBucket: ActiveBucket | null = null;

      for (let i = 0; i < symBars.length; i++) {
        const bar = symBars[i]!;
        const bucketStart = bucketStartFor(bar.timestampMs, tf);

        if (!currentBucket || currentBucket.startMs !== bucketStart) {
          if (currentBucket) {
            derived[tf]!.push(finalizeBucket(currentBucket, tf, baseTf));
          }
          currentBucket = {
            symbol,
            family,
            provider,
            startMs: bucketStart,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
          };
        } else {
          currentBucket.high = Math.max(currentBucket.high, bar.high);
          currentBucket.low = Math.min(currentBucket.low, bar.low);
          currentBucket.close = bar.close;
          currentBucket.volume += bar.volume;
        }
      }

      if (currentBucket) {
        derived[tf]!.push(finalizeBucket(currentBucket, tf, baseTf));
      }
      counts[tf] = derived[tf]!.length;
    }
  }

  const sources: RollupBar[] = [];
  if (options.includeBase !== false) {
    for (const bar of deduped) sources.push(bar);
  }
  for (const tf of targetTfs) {
    for (const bar of derived[tf]!) sources.push(bar);
  }

  return { derived, sources, counts };
}

class MultiGrainRollupPipeline {
  baseTimeframe: string;
  baseMs: number;
  targetTimeframes: string[];
  activeBuckets: Map<string, ActiveBucket>;
  closedBuffer: RollupBar[];
  closedListeners: Set<(payload: unknown) => void>;
  updateListeners: Set<(payload: unknown) => void>;

  constructor(options: { baseTimeframe?: string; targetTimeframes?: string[] } = {}) {
    this.baseTimeframe = options.baseTimeframe || '1m';
    this.baseMs = parseTimeframeMs(this.baseTimeframe) || 60000;
    this.targetTimeframes = (options.targetTimeframes || DEFAULT_ROLLUP_LADDER).filter(
      (tf) => (parseTimeframeMs(tf) || 0) > this.baseMs,
    );

    this.activeBuckets = new Map();
    this.closedBuffer = [];

    this.closedListeners = new Set();
    this.updateListeners = new Set();
  }

  _bucketKey(symbol: string, timeframe: string): string {
    return `${String(symbol).toUpperCase()}:${timeframe}`;
  }

  onBarClosed(callback: (payload: unknown) => void): () => void {
    if (typeof callback === 'function') {
      this.closedListeners.add(callback);
      return () => this.closedListeners.delete(callback);
    }
    return () => {};
  }

  onBarUpdated(callback: (payload: unknown) => void): () => void {
    if (typeof callback === 'function') {
      this.updateListeners.add(callback);
      return () => this.updateListeners.delete(callback);
    }
    return () => {};
  }

  ingest(rawBar: Record<string, unknown>) {
    const bar = sanitizeRecord(rawBar, this.baseTimeframe);
    if (!bar || !bar.symbol) return null;

    const emitted: { closed: unknown[]; updated: unknown[] } = {
      closed: [],
      updated: [],
    };

    for (const tf of this.targetTimeframes) {
      const bucketStart = bucketStartFor(bar.timestampMs, tf);
      const key = this._bucketKey(bar.symbol, tf);
      const active = this.activeBuckets.get(key);

      if (!active) {
        const newBucket: ActiveBucket = {
          symbol: bar.symbol,
          timeframe: tf,
          family: bar.family,
          provider: bar.provider,
          startMs: bucketStart,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          count: 1,
        };
        this.activeBuckets.set(key, newBucket);
        const updatePayload = {
          event: 'bar_updated',
          symbol: bar.symbol,
          timeframe: tf,
          bar: finalizeBucket(newBucket, tf, this.baseTimeframe),
        };
        emitted.updated.push(updatePayload);
        this._notifyUpdates(updatePayload);
      } else if (bucketStart > active.startMs) {
        const closedBar = finalizeBucket(active, tf, this.baseTimeframe);
        this.closedBuffer.push(closedBar);
        const closedPayload = {
          event: 'bar_closed',
          symbol: bar.symbol,
          timeframe: tf,
          bar: closedBar,
        };
        emitted.closed.push(closedPayload);
        this._notifyClosed(closedPayload);

        const nextBucket: ActiveBucket = {
          symbol: bar.symbol,
          timeframe: tf,
          family: bar.family,
          provider: bar.provider,
          startMs: bucketStart,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          count: 1,
        };
        this.activeBuckets.set(key, nextBucket);
        const updatePayload = {
          event: 'bar_updated',
          symbol: bar.symbol,
          timeframe: tf,
          bar: finalizeBucket(nextBucket, tf, this.baseTimeframe),
        };
        emitted.updated.push(updatePayload);
        this._notifyUpdates(updatePayload);
      } else if (bucketStart === active.startMs) {
        active.high = Math.max(active.high, bar.high);
        active.low = Math.min(active.low, bar.low);
        active.close = bar.close;
        active.volume += bar.volume;
        active.count = (active.count || 0) + 1;

        const updatePayload = {
          event: 'bar_updated',
          symbol: bar.symbol,
          timeframe: tf,
          bar: finalizeBucket(active, tf, this.baseTimeframe),
        };
        emitted.updated.push(updatePayload);
        this._notifyUpdates(updatePayload);
      } else {
        const retroPayload = {
          event: 'bar_retroactive',
          symbol: bar.symbol,
          timeframe: tf,
          bucketStartMs: bucketStart,
          bar,
        };
        this._notifyUpdates(retroPayload);
      }
    }

    return emitted;
  }

  ingestBatch(bars: Array<Record<string, unknown>>) {
    if (!Array.isArray(bars)) return [];
    const results: unknown[] = [];
    for (let i = 0; i < bars.length; i++) {
      results.push(this.ingest(bars[i]!));
    }
    return results;
  }

  _notifyClosed(payload: unknown): void {
    for (const listener of this.closedListeners) {
      try { listener(payload); } catch { /* ignore */ }
    }
  }

  _notifyUpdates(payload: unknown): void {
    for (const listener of this.updateListeners) {
      try { listener(payload); } catch { /* ignore */ }
    }
  }

  getOpenBuckets(symbol: string | null = null) {
    const targetSymbol = symbol ? String(symbol).toUpperCase() : null;
    const result: Array<RollupBar & { is_partial: boolean; count: number }> = [];
    for (const [, active] of this.activeBuckets) {
      if (!targetSymbol || active.symbol === targetSymbol) {
        const bar = finalizeBucket(active, active.timeframe || this.baseTimeframe, this.baseTimeframe);
        result.push({ ...bar, is_partial: true, count: active.count || 0 });
      }
    }
    return result;
  }

  flush(options: { includeOpenBuckets?: boolean } = {}) {
    const sources: RollupBar[] = [...this.closedBuffer];
    this.closedBuffer = [];

    if (options.includeOpenBuckets) {
      for (const openBar of this.getOpenBuckets()) {
        sources.push(openBar);
      }
    }

    const counts: Record<string, number> = {};
    for (const s of sources) {
      counts[s.timeframe] = (counts[s.timeframe] || 0) + 1;
    }

    return { sources, counts };
  }

  removeSymbol(symbol: string): void {
    const sym = String(symbol).toUpperCase();
    for (const key of Array.from(this.activeBuckets.keys())) {
      if (key.startsWith(`${sym}:`)) {
        this.activeBuckets.delete(key);
      }
    }
  }

  clear(): void {
    this.activeBuckets.clear();
    this.closedBuffer = [];
  }
}

function writeMultiGrainTsIndex(
  tsDir: string,
  snapshot: { sources?: Array<Record<string, unknown>> } | null | undefined,
  options: { baseTimeframe?: string; targetTimeframes?: string[]; includeBase?: boolean } = {},
) {
  if (!snapshot || !Array.isArray(snapshot.sources) || snapshot.sources.length === 0) {
    return { ok: false, error: 'empty_snapshot', written: 0 };
  }

  const { sources, counts } = deriveMultiGrainInMemory(snapshot.sources, options);
  writeTsIndex(tsDir, { sources });

  return {
    ok: true,
    total_records: sources.length,
    counts,
  };
}

export { DEFAULT_ROLLUP_LADDER, sanitizeRecord, deriveMultiGrainInMemory, MultiGrainRollupPipeline, writeMultiGrainTsIndex };
