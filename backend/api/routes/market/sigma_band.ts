import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const { REPO_ROOT } = require('../../../services/runtime/paths.ts') as {
  REPO_ROOT: string;
};

const DEFAULT_SNAPSHOT = path.join(REPO_ROOT, 'storage', 'data', 'cache', 'backtest_history.json');

interface BarRecord {
  symbol?: string;
  timeframe?: string;
  timestamp?: string;
  close?: number | string;
}

interface SnapshotPayload {
  sources?: BarRecord[];
  records?: BarRecord[];
  bars?: BarRecord[];
  data?: BarRecord[];
}

function readJsonSafe(filePath: string): SnapshotPayload | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as SnapshotPayload;
  } catch {
    return null;
  }
}

function extractBars(payload: SnapshotPayload, symbol: string, timeframe: string): BarRecord[] {
  const candidates = [payload?.sources, payload?.records, payload?.bars, payload?.data];
  const records = candidates.find(Array.isArray) ?? [];
  return records
    .filter((r) => {
      const sym = String(r.symbol || '').toUpperCase();
      const tf = String(r.timeframe || '');
      // What is it? Finite close-price bar filter.
      // What does it do? Drops records with missing, empty, or non-finite close prices before sorting and counting bars.
      // Why is it needed? Without filtering here, non-finite closes pass the period-length gate and skew bars_available vs closes.length.
      const close = Number(r.close);
      return (!symbol || sym === symbol) && (!timeframe || tf === timeframe) && r.close !== '' && r.close != null && Number.isFinite(close);
    })
    .sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
}

function sigmaPredict(close: number, upper: number, middle: number, lower: number) {
  if (!upper || !lower || upper === lower) return { direction: 'neutral', confidence: 0, reason: 'flat_band' };

  const bandwidth = upper - lower;
  const position = (close - lower) / bandwidth;
  const sigmas = (close - middle) / (bandwidth / 4);

  if (position > 0.95) {
    return { direction: 'short', confidence: Math.min(0.85, 0.5 + (position - 0.9) * 3), reason: 'overbought_reversion', sigma: sigmas };
  }
  if (position < 0.05) {
    return { direction: 'long', confidence: Math.min(0.85, 0.5 + (0.1 - position) * 3), reason: 'oversold_reversion', sigma: sigmas };
  }
  if (position > 0.5) {
    return { direction: 'long', confidence: 0.3 + (position - 0.5) * 0.4, reason: 'above_midline_trend', sigma: sigmas };
  }
  return { direction: 'short', confidence: 0.3 + (0.5 - position) * 0.4, reason: 'below_midline_trend', sigma: sigmas };
}

function computeSigmaBand(query: Record<string, unknown> = {}, { snapshotPath = DEFAULT_SNAPSHOT }: { snapshotPath?: string } = {}) {
  const symbol = String(query.symbol || 'AAPL').toUpperCase();
  const timeframe = String(query.timeframe || '1d');
  const period = Math.max(5, Math.min(200, Number(query.period) || 20));
  const inputPath = snapshotPath;

  const payload = readJsonSafe(inputPath);
  if (!payload) {
    return { ok: false, error: 'snapshot_not_found' };
  }

  const bars = extractBars(payload, symbol, timeframe);
  if (bars.length < period) {
    return {
      ok: false,
      error: 'insufficient_bars',
      symbol, timeframe, period,
      bars_available: bars.length,
    };
  }

  const closes = bars.map((b) => Number(b.close)).filter(Number.isFinite);
  const window = closes.slice(-period);
  const m = window.reduce((s, v) => s + v, 0) / window.length;
  const variance = window.reduce((s, v) => s + (v - m) ** 2, 0) / window.length;
  const dev = Math.sqrt(variance);

  const upper = m + 2 * dev;
  const lower = m - 2 * dev;
  const current = closes[closes.length - 1] ?? 0;
  const prev = closes[closes.length - 2] ?? current;

  const chartLen = Math.min(100, bars.length);
  const chartBars = bars.slice(-chartLen);
  const series = chartBars.map((bar, i) => {
    const idx = closes.length - chartLen + i;
    const w = closes.slice(Math.max(0, idx - period + 1), idx + 1);
    if (w.length < 2) return null;
    const wm = w.reduce((s, v) => s + v, 0) / w.length;
    const wv = w.reduce((s, v) => s + (v - wm) ** 2, 0) / w.length;
    const wd = Math.sqrt(wv);
    return {
      t: bar.timestamp,
      close: Number(bar.close),
      upper: wm + 2 * wd,
      middle: wm,
      lower: wm - 2 * wd,
    };
  }).filter(Boolean);

  const prediction = sigmaPredict(current, upper, m, lower);

  return {
    ok: true,
    type: 'sigma_band',
    fetched_at: new Date().toISOString(),
    symbol, timeframe, period,
    bars_used: bars.length,
    current: {
      close: current,
      change_pct: prev !== 0 ? ((current - prev) / prev) : 0,
      upper: Number(upper.toFixed(4)),
      middle: Number(m.toFixed(4)),
      lower: Number(lower.toFixed(4)),
      bandwidth_pct: m !== 0 ? Number(((upper - lower) / m).toFixed(4)) : 0,
      position: Number(((current - lower) / (upper - lower)).toFixed(4)),
    },
    prediction,
    series,
  };
}

const __routeExport = {
  path: '/api/sigma-band',
  status: (payload: { ok?: boolean; error?: string } | null | undefined): number => {
    if (!payload || !payload.ok) {
      if (payload?.error === 'snapshot_not_found') return 503;
      if (payload?.error === 'insufficient_bars') return 422;
      return 503;
    }
    return 200;
  },
  handle: (query: Record<string, unknown> = {}) => computeSigmaBand(query),
  computeSigmaBand,
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;
