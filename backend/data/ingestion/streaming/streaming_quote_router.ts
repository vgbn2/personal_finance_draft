
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { calculateFeatureFrame } = require('../../../research/analytics/indicators/indicators.ts') as {
  calculateFeatureFrame: (bars: NormalizedBar[], opts: { rsi: number; atr: number; bollinger: number }) => { features?: unknown[] } | null;
};
const { MultiGrainRollupPipeline } = require('../../storage/multi_grain_rollup.ts') as {
  MultiGrainRollupPipeline: new (opts?: unknown) => RollupPipelineLike;
};

export interface StreamBar {
  symbol?: string;
  timeframe?: string;
  family?: string;
  timestamp?: string;
  close?: number | string;
  high?: number | string;
  low?: number | string;
  [key: string]: unknown;
}

export interface NormalizedBar extends StreamBar {
  symbol: string;
  timeframe: string;
  family: string;
  timestamp: string;
}

export interface RollupPipelineLike {
  onBarClosed: (cb: (event: unknown) => void) => void;
  ingest: (bar: NormalizedBar) => unknown;
  getOpenBuckets: (symbol?: string | null) => unknown[];
  flush: (options?: Record<string, unknown>) => Record<string, unknown>;
}

export interface BackpressureSubscriber {
  listener: (payload: unknown) => void;
  checkBackpressure: (() => boolean) | null;
  highWaterMark: number;
  pendingCount: number;
  coalescedPayload: unknown;
}

function resolveDefaultCapacity(override?: unknown): number {
  const num = Number(override);
  if (Number.isFinite(num) && num > 0) return Math.floor(num);
  const envNum = Number(process.env.SOVEREIGN_STREAMING_WINDOW_SIZE);
  if (Number.isFinite(envNum) && envNum > 0) return Math.floor(envNum);
  return 200;
}

class StreamingRingBuffer {
  capacity: number;
  buffer: Array<NormalizedBar | undefined>;
  head: number;
  size: number;
  rsiPeriod: number;
  prevClose: number | null;
  sumGain: number;
  sumLoss: number;
  avgGain: number;
  avgLoss: number;
  rsi: number | null;
  rsiCount: number;
  atrPeriod: number;
  prevAtrClose: number | null;
  sumTr: number;
  atr: number | null;
  atrCount: number;
  bbPeriod: number;
  bbBuffer: Float64Array;
  bbHead: number;
  bbCount: number;
  bbSum: number;
  bbSumSq: number;
  bollinger: { middle: number; upper: number; lower: number } | null;

  constructor(capacity?: number) {
    this.capacity = resolveDefaultCapacity(capacity);
    this.buffer = new Array(this.capacity);
    this.head = 0;
    this.size = 0;

    this.rsiPeriod = 14;
    this.prevClose = null;
    this.sumGain = 0;
    this.sumLoss = 0;
    this.avgGain = 0;
    this.avgLoss = 0;
    this.rsi = null;
    this.rsiCount = 0;

    this.atrPeriod = 14;
    this.prevAtrClose = null;
    this.sumTr = 0;
    this.atr = null;
    this.atrCount = 0;

    this.bbPeriod = 20;
    this.bbBuffer = new Float64Array(20);
    this.bbHead = 0;
    this.bbCount = 0;
    this.bbSum = 0;
    this.bbSumSq = 0;
    this.bollinger = null;
  }

  resize(newCapacity: number): number {
    const target = resolveDefaultCapacity(newCapacity);
    if (target === this.capacity) return this.capacity;

    const items = this.toArray();
    const kept = items.slice(Math.max(0, items.length - target));
    this.capacity = target;
    this.buffer = new Array(target);
    for (let i = 0; i < kept.length; i++) {
      this.buffer[i] = kept[i];
    }
    this.head = kept.length % target;
    this.size = kept.length;
    return this.capacity;
  }

  push(bar: NormalizedBar): void {
    this.buffer[this.head] = bar;
    this.head = (this.head + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;

    this._updateIndicators(bar);
  }

  _updateIndicators(bar: NormalizedBar): void {
    const close = Number(bar.close);
    if (!Number.isFinite(close)) return;

    if (this.prevClose === null) {
      this.prevClose = close;
    } else {
      const change = close - this.prevClose;
      const gain = change > 0 ? change : 0;
      const loss = change < 0 ? -change : 0;
      this.rsiCount++;

      if (this.rsiCount <= this.rsiPeriod) {
        this.sumGain += gain;
        this.sumLoss += loss;
        if (this.rsiCount === this.rsiPeriod) {
          this.avgGain = this.sumGain / this.rsiPeriod;
          this.avgLoss = this.sumLoss / this.rsiPeriod;
          this.rsi = this.avgLoss === 0 ? 100 : 100 - (100 / (1 + this.avgGain / this.avgLoss));
        }
      } else {
        this.avgGain = (this.avgGain * (this.rsiPeriod - 1) + gain) / this.rsiPeriod;
        this.avgLoss = (this.avgLoss * (this.rsiPeriod - 1) + loss) / this.rsiPeriod;
        this.rsi = this.avgLoss === 0 ? 100 : 100 - (100 / (1 + this.avgGain / this.avgLoss));
      }
      this.prevClose = close;
    }

    const high = Number.isFinite(Number(bar.high)) ? Number(bar.high) : close;
    const low = Number.isFinite(Number(bar.low)) ? Number(bar.low) : close;
    let tr = high - low;
    if (this.prevAtrClose !== null) {
      tr = Math.max(tr, Math.abs(high - this.prevAtrClose), Math.abs(low - this.prevAtrClose));
    }
    this.prevAtrClose = close;
    this.atrCount++;

    if (this.atrCount <= this.atrPeriod) {
      this.sumTr += tr;
      if (this.atrCount === this.atrPeriod) {
        this.atr = this.sumTr / this.atrPeriod;
      }
    } else if (this.atr !== null) {
      this.atr = (this.atr * (this.atrPeriod - 1) + tr) / this.atrPeriod;
    }

    if (this.bbCount < this.bbPeriod) {
      this.bbBuffer[this.bbHead] = close;
      this.bbHead = (this.bbHead + 1) % this.bbPeriod;
      this.bbCount++;
      this.bbSum += close;
      this.bbSumSq += close * close;
    } else {
      const oldVal = this.bbBuffer[this.bbHead] ?? 0;
      this.bbBuffer[this.bbHead] = close;
      this.bbHead = (this.bbHead + 1) % this.bbPeriod;
      this.bbSum += close - oldVal;
      this.bbSumSq += (close * close) - (oldVal * oldVal);
    }

    if (this.bbCount >= this.bbPeriod) {
      const mean = this.bbSum / this.bbPeriod;
      const variance = Math.max(0, (this.bbSumSq / this.bbPeriod) - (mean * mean));
      const stdev = Math.sqrt(variance);
      this.bollinger = {
        middle: mean,
        upper: mean + 2 * stdev,
        lower: mean - 2 * stdev,
      };
    }
  }

  getIncrementalIndicators() {
    return {
      rsi: this.rsi,
      atr: this.atr,
      bollinger_middle: this.bollinger ? this.bollinger.middle : null,
      bollinger_upper: this.bollinger ? this.bollinger.upper : null,
      bollinger_lower: this.bollinger ? this.bollinger.lower : null,
    };
  }

  toArray(): NormalizedBar[] {
    if (this.size < this.capacity) {
      return this.buffer.slice(0, this.size) as NormalizedBar[];
    }
    const result = new Array<NormalizedBar>(this.capacity);
    for (let i = 0; i < this.capacity; i++) {
      result[i] = this.buffer[(this.head + i) % this.capacity]!;
    }
    return result;
  }

  get length(): number {
    return this.size;
  }
}

class StreamingQuoteRouter {
  windowConfig: unknown;
  buffers: Map<string, StreamingRingBuffer>;
  listeners: Set<(payload: unknown) => void>;
  bpSubscribers: Set<BackpressureSubscriber>;
  bpStats: {
    total_dispatched: number;
    total_dropped: number;
    total_coalesced: number;
  };
  rollupPipeline: RollupPipelineLike | null;

  constructor(options: {
    windowSize?: unknown;
    capacity?: unknown;
    rollupPipeline?: RollupPipelineLike;
    enableRollup?: boolean;
    rollupOptions?: unknown;
  } = {}) {
    this.windowConfig = options.windowSize ?? options.capacity;
    this.buffers = new Map();
    this.listeners = new Set();
    this.bpSubscribers = new Set();
    this.bpStats = {
      total_dispatched: 0,
      total_dropped: 0,
      total_coalesced: 0,
    };
    this.rollupPipeline = options.rollupPipeline || (options.enableRollup ? new MultiGrainRollupPipeline(options.rollupOptions) : null);
    if (this.rollupPipeline) {
      this.rollupPipeline.onBarClosed((event) => {
        this._dispatchToAll(event, true);
      });
    }
  }

  _dispatchToAll(payload: unknown, isCritical = false): void {
    for (const listener of this.listeners) {
      try { listener(payload); } catch { /* ignore listener failure */ }
    }

    for (const sub of this.bpSubscribers) {
      this._dispatchToBackpressuredSub(sub, payload, isCritical);
    }
  }

  _dispatchToBackpressuredSub(sub: BackpressureSubscriber, payload: unknown, isCritical = false): void {
    const isBackpressured = typeof sub.checkBackpressure === 'function'
      ? Boolean(sub.checkBackpressure())
      : (sub.pendingCount >= sub.highWaterMark);

    if (isBackpressured && !isCritical) {
      sub.coalescedPayload = payload;
      this.bpStats.total_dropped += 1;
      this.bpStats.total_coalesced += 1;
      return;
    }

    if (sub.coalescedPayload && !isBackpressured) {
      const c = sub.coalescedPayload;
      sub.coalescedPayload = null;
      try {
        sub.listener(c);
        this.bpStats.total_dispatched += 1;
      } catch { /* ignore subscriber failure */ }
    }

    try {
      sub.listener(payload);
      this.bpStats.total_dispatched += 1;
    } catch { /* ignore subscriber failure */ }
  }

  _getKey(symbol: string, timeframe = '1m'): string {
    return `${String(symbol).toUpperCase()}:${timeframe}`;
  }

  resolveCapacity(symbol: string, timeframe = '1m', override?: unknown): number {
    if (override !== undefined) return resolveDefaultCapacity(override);
    if (typeof this.windowConfig === 'function') {
      return resolveDefaultCapacity((this.windowConfig as (s: string, t: string) => unknown)(symbol, timeframe));
    }
    if (this.windowConfig && typeof this.windowConfig === 'object') {
      const key = this._getKey(symbol, timeframe);
      const val = this.windowConfig instanceof Map
        ? this.windowConfig.get(key)
        : (this.windowConfig as Record<string, unknown>)[key];
      if (val !== undefined) return resolveDefaultCapacity(val);
    }
    return resolveDefaultCapacity(this.windowConfig);
  }

  setCapacity(symbol: string, timeframe = '1m', capacity?: number): number {
    const key = this._getKey(symbol, timeframe);
    const target = resolveDefaultCapacity(capacity);
    const existing = this.buffers.get(key);
    if (existing) {
      existing.resize(target);
    } else {
      this.buffers.set(key, new StreamingRingBuffer(target));
    }
    return target;
  }

  ingestBar(symbol: string, bar: StreamBar, timeframe = '1m', options: { capacity?: number; windowSize?: number } = {}) {
    const key = this._getKey(symbol, timeframe);
    const targetCapacity = this.resolveCapacity(symbol, timeframe, options.capacity ?? options.windowSize);

    let ring = this.buffers.get(key);
    if (!ring) {
      ring = new StreamingRingBuffer(targetCapacity);
      this.buffers.set(key, ring);
    }
    if (options.capacity || options.windowSize) {
      ring.resize(targetCapacity);
    }

    const normalizedBar: NormalizedBar = {
      ...bar,
      symbol: String(bar.symbol || symbol).toUpperCase(),
      timeframe: String(bar.timeframe || timeframe),
      family: bar.family || 'crypto',
      timestamp: bar.timestamp || new Date().toISOString(),
    };

    ring.push(normalizedBar);

    let rollupEmitted: unknown = null;
    if (this.rollupPipeline) {
      rollupEmitted = this.rollupPipeline.ingest(normalizedBar);
    }

    let features: unknown = null;
    if (ring.length >= 14) {
      const bars = ring.toArray();
      const frame = calculateFeatureFrame(bars, { rsi: 14, atr: 14, bollinger: 20 });
      if (frame && Array.isArray(frame.features) && frame.features.length > 0) {
        features = frame.features[frame.features.length - 1] ?? null;
      }
    }

    const payload = {
      symbol: normalizedBar.symbol,
      timeframe: normalizedBar.timeframe,
      bar: normalizedBar,
      window_size: ring.length,
      features,
      incremental: ring.getIncrementalIndicators(),
      ...(rollupEmitted ? { rollup: rollupEmitted } : {}),
    };

    this._dispatchToAll(payload, Boolean(rollupEmitted));

    return payload;
  }

  getOpenBuckets(symbol: string | null = null): unknown[] {
    return this.rollupPipeline ? this.rollupPipeline.getOpenBuckets(symbol) : [];
  }

  flushRollup(options: Record<string, unknown> = {}): Record<string, unknown> {
    return this.rollupPipeline ? this.rollupPipeline.flush(options) : { sources: [], counts: {} };
  }

  subscribe(listener: (payload: unknown) => void): () => void {
    if (typeof listener === 'function') {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }
    return () => {};
  }

  subscribeWithBackpressure(
    listener: (payload: unknown) => void,
    options: { checkBackpressure?: () => boolean; highWaterMark?: number } = {},
  ): () => void {
    if (typeof listener !== 'function') return () => {};
    const sub: BackpressureSubscriber = {
      listener,
      checkBackpressure: options.checkBackpressure || null,
      highWaterMark: Math.max(1, Number(options.highWaterMark) || 50),
      pendingCount: 0,
      coalescedPayload: null,
    };
    this.bpSubscribers.add(sub);
    return () => this.bpSubscribers.delete(sub);
  }

  getBackpressureStats() {
    let currentlyBackpressured = 0;
    for (const sub of this.bpSubscribers) {
      if (typeof sub.checkBackpressure === 'function' && sub.checkBackpressure()) {
        currentlyBackpressured += 1;
      }
    }
    return {
      subscribers_count: this.listeners.size + this.bpSubscribers.size,
      backpressured_subscribers: currentlyBackpressured,
      total_dispatched: this.bpStats.total_dispatched,
      total_dropped: this.bpStats.total_dropped,
      total_coalesced: this.bpStats.total_coalesced,
    };
  }
}

export { StreamingRingBuffer, StreamingQuoteRouter };
