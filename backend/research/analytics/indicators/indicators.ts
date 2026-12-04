
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { OHLCV_FAMILIES, isFiniteNumber } = require('../../contracts/analysis/validation.ts');
const {
  calculateSmartMoneyConceptSignals,
  calculateDivergenceSignals,
  calculateSessionVolumeProfile,
} = require('./price_action.ts');

export interface OhlcvBar {
  family: string;
  provider?: string | null;
  symbol: string;
  timeframe: string;
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source?: string;
}

export interface IndicatorPeriods {
  returnFast: number;
  returnSlow: number;
  volatility: number;
  rsi: number;
  atr: number;
  bollinger: number;
  structure: number;
  divergence: number;
  sessionBins: number;
  sessionMinimumBars: number;
  sessionStartHour: number;
  sessionTimezoneOffsetMinutes: number;
  [key: string]: number;
}

export interface ManifestIndicatorSpec {
  id: string;
  method: string;
  input_type?: string;
  params?: Record<string, unknown> | null;
  output_key?: string;
  output_keys?: Record<string, string>;
}

function groupOhlcv(sources: OhlcvBar[] | { sources?: OhlcvBar[] }): Map<string, OhlcvBar[]> {
  const records = Array.isArray(sources) ? sources : sources?.sources;
  if (!Array.isArray(records)) {
    throw new TypeError('groupOhlcv expected an array of source records or an object with sources[]');
  }

  const groups = new Map<string, OhlcvBar[]>();
  for (const record of records) {
    if (!OHLCV_FAMILIES.has(record.family) || !record.symbol || !record.timeframe) {
      continue;
    }
    const key = `${record.symbol}:${record.timeframe}`;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(record);
  }
  for (const bars of groups.values()) {
    bars.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  }
  return groups;
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function stddev(values: number[]): number | null {
  if (values.length < 2) return null;
  const avg = mean(values) ?? 0;
  const variance = mean(values.map((value) => (value - avg) ** 2)) ?? 0;
  return Math.sqrt(variance);
}

function pearsonCorrelation(valuesA: number[], valuesB: number[]): number {
  if (!Array.isArray(valuesA) || !Array.isArray(valuesB)) return 0;
  if (!valuesA.length || valuesA.length !== valuesB.length) return 0;
  if (valuesA.some((v) => !Number.isFinite(v)) || valuesB.some((v) => !Number.isFinite(v))) return 0;
  const avgA = mean(valuesA) ?? 0;
  const avgB = mean(valuesB) ?? 0;
  let numerator = 0;
  let sumSqA = 0;
  let sumSqB = 0;
  for (let i = 0; i < valuesA.length; i++) {
    const dA = (valuesA[i] ?? 0) - avgA;
    const dB = (valuesB[i] ?? 0) - avgB;
    numerator += dA * dB;
    sumSqA += dA * dA;
    sumSqB += dB * dB;
  }
  const denominator = Math.sqrt(sumSqA * sumSqB);
  return denominator === 0 ? 0 : numerator / denominator;
}

function rollingCorrelation(seriesA: number[], seriesB: number[], period: number): number | null {
  if (seriesA.length < period || seriesA.length !== seriesB.length) return null;
  const winA = seriesA.slice(-period);
  const winB = seriesB.slice(-period);
  return pearsonCorrelation(winA, winB);
}

function returns(closes: number[], period: number): number | null {
  const prev = closes[closes.length - 1 - period];
  const last = closes[closes.length - 1];
  if (closes.length <= period || prev === undefined || prev === 0 || last === undefined) return null;
  return last / prev - 1;
}

function returnsSeries(closes: number[], period: number): Array<number | null> {
  const result: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = period; i < closes.length; i++) {
    const prev = closes[i - period];
    const curr = closes[i];
    if (prev !== undefined && prev !== 0 && curr !== undefined) {
      result[i] = curr / prev - 1;
    }
  }
  return result;
}

function rollingVolatility(closes: number[], period: number): number | null {
  if (closes.length <= period) return null;
  const rets: number[] = [];
  for (let i = closes.length - period; i < closes.length; i += 1) {
    const prev = closes[i - 1];
    const curr = closes[i];
    if (prev !== undefined && prev !== 0 && curr !== undefined) rets.push(curr / prev - 1);
  }
  return stddev(rets);
}

function rollingVolatilitySeries(closes: number[], period: number): Array<number | null> {
  const result: Array<number | null> = new Array(closes.length).fill(null);
  const rets: number[] = new Array(closes.length).fill(0);
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    const curr = closes[i];
    rets[i] = prev !== undefined && prev !== 0 && curr !== undefined ? curr / prev - 1 : 0;
  }
  for (let i = period; i < closes.length; i++) {
    const win = rets.slice(i - period + 1, i + 1);
    result[i] = stddev(win);
  }
  return result;
}

function rsi(closes: number[], period: number = 14): number | null {
  if (!Array.isArray(closes) || closes.length <= period) return null;
  if (closes.some((v) => !Number.isFinite(v))) return null;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i += 1) {
    const change = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    if (change >= 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

function rsiSeries(closes: number[], period: number = 14): Array<number | null> {
  const result: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;
  for (let i = period; i < closes.length; i++) {
    let gains = 0;
    let losses = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const change = (closes[j] ?? 0) - (closes[j - 1] ?? 0);
      if (change >= 0) gains += change;
      else losses -= change;
    }
    if (losses === 0) {
      result[i] = gains === 0 ? 50 : 100;
    } else {
      const rs = gains / losses;
      result[i] = 100 - 100 / (1 + rs);
    }
  }
  return result;
}

function macdSeries(closes: number[]): { macd: Array<number | null> } | null {
  if (closes.length < 26) return null;
  const fast = emaSeries(closes, 12);
  const slow = emaSeries(closes, 26);
  const macdLine: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = 0; i < closes.length; i++) {
    const f = fast[i];
    const s = slow[i];
    if (f !== null && f !== undefined && s !== null && s !== undefined) {
      macdLine[i] = f - s;
    }
  }
  return { macd: macdLine };
}

function emaSeries(values: number[], period: number): Array<number | null> {
  const result: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return result;
  const multiplier = 2 / (period + 1);
  let current = mean(values.slice(0, period)) ?? 0;
  result[period - 1] = current;
  for (let i = period; i < values.length; i++) {
    current = (values[i] ?? 0) * multiplier + current * (1 - multiplier);
    result[i] = current;
  }
  return result;
}

function atrSeries(bars: OhlcvBar[], period: number = 14): Array<number | null> {
  const result: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length <= period) return result;
  const tr: number[] = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i++) {
    const prevBar = bars[i - 1];
    const bar = bars[i];
    if (!prevBar || !bar) continue;
    const prevClose = prevBar.close;
    tr[i] = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - prevClose),
      Math.abs(bar.low - prevClose)
    );
  }
  for (let i = period; i < bars.length; i++) {
    result[i] = mean(tr.slice(i - period + 1, i + 1));
  }
  return result;
}

function bollingerBandsSeries(
  closes: number[],
  period: number = 20,
): { upper: Array<number | null>; middle: Array<number | null>; lower: Array<number | null> } | null {
  if (closes.length < period) return null;
  const upper: Array<number | null> = new Array(closes.length).fill(null);
  const middle: Array<number | null> = new Array(closes.length).fill(null);
  const lower: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const win = closes.slice(i - period + 1, i + 1);
    const m = mean(win);
    const sd = stddev(win);
    if (m !== null && sd !== null) {
      middle[i] = m;
      upper[i] = m + 2 * sd;
      lower[i] = m - 2 * sd;
    }
  }
  return { upper, middle, lower };
}

function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const multiplier = 2 / (period + 1);
  let current = mean(values.slice(0, period)) ?? 0;
  for (let i = period; i < values.length; i += 1) {
    current = (values[i] ?? 0) * multiplier + current * (1 - multiplier);
  }
  return current;
}

function macd(closes: number[]): number | null {
  if (closes.length < 26) return null;
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  return fast !== null && slow !== null ? fast - slow : null;
}

function atr(bars: OhlcvBar[], period: number = 14): number | null {
  if (bars.length <= period) return null;
  const ranges: number[] = [];
  for (let i = bars.length - period; i < bars.length; i += 1) {
    const prevBar = bars[i - 1];
    const bar = bars[i];
    if (!prevBar || !bar) continue;
    const previousClose = prevBar.close;
    ranges.push(Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previousClose),
      Math.abs(bar.low - previousClose),
    ));
  }
  return mean(ranges);
}

function bollingerBands(
  closes: number[],
  period: number = 20,
): { middle: number; upper: number; lower: number } | null {
  if (closes.length < period) return null;
  const window = closes.slice(-period);
  const center = mean(window);
  const deviation = stddev(window);
  if (center === null || deviation === null) return null;
  return { middle: center, upper: center + 2 * deviation, lower: center - 2 * deviation };
}

const DEFAULT_PERIODS: IndicatorPeriods = {
  returnFast: 1,
  returnSlow: 5,
  volatility: 20,
  rsi: 14,
  atr: 14,
  bollinger: 20,
  structure: 2,
  divergence: 14,
  sessionBins: 24,
  sessionMinimumBars: 5,
  sessionStartHour: 0,
  sessionTimezoneOffsetMinutes: 0,
};

function mergePeriods(periods: Partial<IndicatorPeriods> = {}): IndicatorPeriods {
  return { ...DEFAULT_PERIODS, ...periods } as IndicatorPeriods;
}

/**
 * Registry of available indicator methods.
 */
const IndicatorMethods: Record<string, (...args: any[]) => unknown> = {
  returns,
  rollingVolatility,
  rsi,
  macd,
  atr,
  bollingerBands,
  calculateSmartMoneyConceptSignals,
  calculateDivergenceSignals,
  calculateSessionVolumeProfile,
};

const _warnedIndicatorIds = new Set<string>();

let _cachedManifest: Record<string, ManifestIndicatorSpec> | null = null;
/**
 * Loads the indicator manifest from configs/system/indicator_manifest.yaml.
 */
function getIndicatorManifest() {
  if (_cachedManifest) return _cachedManifest;
  try {
    const fs = require('node:fs');
    const path = require('node:path');
    const { REPO_ROOT } = require('../../../services/runtime/paths.ts');
    const { parseYamlRecursive } = require('../../../services/runtime/config_loader.ts');
    const manifestPath = path.join(REPO_ROOT, 'configs', 'system', 'indicator_manifest.yaml');
    if (fs.existsSync(manifestPath)) {
      const lines = fs.readFileSync(manifestPath, 'utf8').split(/\r?\n/);
      const [config] = parseYamlRecursive(lines);
      if (config && config.indicators) {
        _cachedManifest = config.indicators;
      }
    }
  } catch (err) {
    // Fail silently to fallback to legacy hardcoded path if needed
  }
  return _cachedManifest;
}

/**
 * Resiliently applies an indicator defined in the manifest.
 */
function applyManifestIndicator(
  ind: ManifestIndicatorSpec,
  window: OhlcvBar[],
  closes: number[],
  periods: IndicatorPeriods,
): Record<string, unknown> {
  const fn = IndicatorMethods[ind.method];
  if (!fn) return {};

  // Guard: params must be an object (not a string from failed YAML inline-map parse)
  let safeParams = ind.params;
  if (safeParams !== undefined && safeParams !== null && typeof safeParams !== 'object') {
    const warnKey = `params:${ind.id}`;
    if (!_warnedIndicatorIds.has(warnKey)) {
      _warnedIndicatorIds.add(warnKey);
      console.warn(`[indicators] manifest params for "${ind.id}" did not parse as a map; ignoring params`);
    }
    safeParams = {};
  }

  const input = ind.input_type === 'window' ? window : closes;
  let result: unknown;

  try {
    if (ind.method.startsWith('calculate')) {
      // Modern object-based parameter style
      const options: Record<string, unknown> = {};
      for (const [pKey, pVal] of Object.entries(safeParams || {})) {
        options[pKey] = typeof pVal === 'string' && periods[pVal] !== undefined ? periods[pVal] : pVal;
      }
      result = fn(input, options);
    } else {
      // Legacy positional parameter style
      const pValues = Object.values(safeParams || {}).map((v) => (typeof v === 'string' && periods[v] !== undefined ? periods[v] : v));
      result = fn(input, ...pValues);
    }

    if (result === null || result === undefined) return {};

    const output: Record<string, unknown> = {};
    if (ind.output_key) {
      output[ind.output_key] = result;
    } else if (ind.output_keys) {
      for (const [resKey, outKey] of Object.entries(ind.output_keys)) {
        // Support nested property access (e.g., signals.bullish_structure_break)
        const parts = resKey.split('.');
        let val: unknown = result;
        for (const part of parts) {
          val = val !== null && typeof val === 'object' ? (val as Record<string, unknown>)[part] : null;
        }
        output[outKey] = val;
      }
    }
    return output;
  } catch (err: unknown) {
    const warnKey = `fail:${ind.id}`;
    if (!_warnedIndicatorIds.has(warnKey)) {
      _warnedIndicatorIds.add(warnKey);
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[indicators] manifest indicator "${ind.id}" failed: ${msg}`);
    }
    return {};
  }
}

function featureFromWindow(key: string, window: OhlcvBar[], periods: IndicatorPeriods = DEFAULT_PERIODS): Record<string, unknown> {
  const lastBar = window[window.length - 1];
  if (!lastBar) {
    throw new Error(`featureFromWindow expected non-empty window for ${key}`);
  }
  const closes = window.map((bar) => bar.close).filter(isFiniteNumber);

  const feature: Record<string, unknown> = {
    key,
    symbol: lastBar.symbol,
    family: lastBar.family,
    provider: lastBar.provider || null,
    timeframe: lastBar.timeframe,
    as_of: lastBar.timestamp,
    bars: window.length,
    close: closes[closes.length - 1],
  };

  const manifest = getIndicatorManifest();
  if (manifest) {
    for (const ind of Object.values(manifest)) {
      Object.assign(feature, applyManifestIndicator(ind, window, closes, periods));
    }
    return feature;
  }

  // Legacy Hardcoded Fallback
  const bands = bollingerBands(closes, periods.bollinger);
  const smc = calculateSmartMoneyConceptSignals(window, { structureStrength: periods.structure });
  const divergence = calculateDivergenceSignals(window, {
    structureStrength: periods.structure,
    rsiPeriod: periods.divergence,
  });
  const sessionProfile = calculateSessionVolumeProfile(window, {
    binCount: periods.sessionBins,
    minimumBars: periods.sessionMinimumBars,
    sessionStartHour: periods.sessionStartHour,
    timezoneOffsetMinutes: periods.sessionTimezoneOffsetMinutes,
  });

  return {
    ...feature,
    return_fast: returns(closes, periods.returnFast),
    return_slow: returns(closes, periods.returnSlow),
    volatility: rollingVolatility(closes, periods.volatility),
    rsi: rsi(closes, periods.rsi),
    macd: macd(closes),
    atr: atr(window, periods.atr),
    bollinger_upper: bands ? bands.upper : null,
    bollinger_middle: bands ? bands.middle : null,
    bollinger_lower: bands ? bands.lower : null,
    smc_score: smc ? smc.score : null,
    smc_bias: smc ? smc.bias : null,
    smc_bullish_structure_break: smc ? smc.signals.bullish_structure_break : null,
    smc_bearish_structure_break: smc ? smc.signals.bearish_structure_break : null,
    smc_bullish_liquidity_sweep: smc ? smc.signals.bullish_liquidity_sweep : null,
    smc_bearish_liquidity_sweep: smc ? smc.signals.bearish_liquidity_sweep : null,
    smc_bullish_fair_value_gap: smc ? smc.signals.bullish_fair_value_gap : null,
    smc_bearish_fair_value_gap: smc ? smc.signals.bearish_fair_value_gap : null,
    divergence_score: divergence ? divergence.score : null,
    divergence_bullish: divergence ? divergence.bullish : null,
    divergence_bearish: divergence ? divergence.bearish : null,
    rsi_bullish_divergence: divergence ? divergence.rsi.bullish : null,
    rsi_bearish_divergence: divergence ? divergence.rsi.bearish : null,
    macd_bullish_divergence: divergence ? divergence.macd.bullish : null,
    macd_bearish_divergence: divergence ? divergence.macd.bearish : null,
    session_volume_profile_session_key: sessionProfile ? sessionProfile.session_key : null,
    session_volume_profile_poc: sessionProfile ? sessionProfile.poc_price : null,
    session_volume_profile_vah: sessionProfile ? sessionProfile.value_area_high : null,
    session_volume_profile_val: sessionProfile ? sessionProfile.value_area_low : null,
    session_volume_profile_vwap: sessionProfile ? sessionProfile.vwap : null,
    session_volume_profile_position: sessionProfile ? sessionProfile.position : null,
    session_volume_profile_imbalance: sessionProfile ? sessionProfile.imbalance : null,
    session_volume_profile_acceptance: sessionProfile ? sessionProfile.acceptance : null,
  };
}

function calculateFeatureFrame(
  sources: OhlcvBar[] | { sources?: OhlcvBar[] },
  periods: Partial<IndicatorPeriods> = {},
) {
  const mergedPeriods = mergePeriods(periods);
  const groups = groupOhlcv(sources);
  const features: Array<Record<string, unknown>> = [];
  const skipped: Array<{ key: string; reason: string; bars: number }> = [];

  for (const [key, bars] of groups.entries()) {
    if (bars.length < 2) {
      skipped.push({ key, reason: 'insufficient_history', bars: bars.length });
      continue;
    }
    features.push(featureFromWindow(key, bars, mergedPeriods));
  }

  return {
    generated_at: new Date().toISOString(),
    indicator_periods: mergedPeriods,
    feature_count: features.length,
    skipped,
    features,
  };
}

function calculateRollingFeatureFrame(
  sources: OhlcvBar[] | { sources?: OhlcvBar[] },
  minimumBars: number = 2,
  periods: Partial<IndicatorPeriods> = {},
) {
  const mergedPeriods = mergePeriods(periods);
  const groups = groupOhlcv(sources);
  const features: Array<Record<string, unknown>> = [];
  const skipped: Array<{ key: string; reason: string; bars: number }> = [];

  for (const [key, bars] of groups.entries()) {
    if (bars.length < minimumBars) {
      skipped.push({ key, reason: 'insufficient_history', bars: bars.length });
      continue;
    }

    const closes = bars.map((b) => b.close);
    const retFast = returnsSeries(closes, mergedPeriods.returnFast);
    const retSlow = returnsSeries(closes, mergedPeriods.returnSlow);
    const volSeries = rollingVolatilitySeries(closes, mergedPeriods.volatility);
    const rsiArr = rsiSeries(closes, mergedPeriods.rsi);
    const macdObj = macdSeries(closes);
    const atrArr = atrSeries(bars, mergedPeriods.atr);
    const bands = bollingerBandsSeries(closes, mergedPeriods.bollinger);

    const maxWindow = Math.max(
      200,
      (mergedPeriods.bollinger || 20) * 3,
      (mergedPeriods.rsi || 14) * 3,
      (mergedPeriods.volatility || 20) * 3,
      (mergedPeriods.atr || 14) * 3
    );

    for (let end = minimumBars; end <= bars.length; end += 1) {
      const idx = end - 1;
      const lastBar = bars[idx];
      const start = Math.max(0, end - maxWindow);
      const window = bars.slice(start, end);
      const baseFeature = featureFromWindow(key, window, mergedPeriods);
      baseFeature.bars = end;
      features.push({
        ...baseFeature,
        return_fast: retFast[idx] ?? baseFeature.return_fast ?? null,
        return_slow: retSlow[idx] ?? baseFeature.return_slow ?? null,
        volatility: volSeries[idx] ?? baseFeature.volatility ?? null,
        rsi: rsiArr[idx] ?? baseFeature.rsi ?? null,
        macd: macdObj ? macdObj.macd[idx] ?? baseFeature.macd ?? null : baseFeature.macd ?? null,
        atr: atrArr[idx] ?? baseFeature.atr ?? null,
        bollinger_upper: bands ? bands.upper[idx] ?? baseFeature.bollinger_upper ?? null : baseFeature.bollinger_upper ?? null,
        bollinger_middle: bands ? bands.middle[idx] ?? baseFeature.bollinger_middle ?? null : baseFeature.bollinger_middle ?? null,
        bollinger_lower: bands ? bands.lower[idx] ?? baseFeature.bollinger_lower ?? null : baseFeature.bollinger_lower ?? null,
      });
    }
  }

  return {
    generated_at: new Date().toISOString(),
    indicator_periods: mergedPeriods,
    feature_count: features.length,
    skipped,
    features,
  };
}

function symbolHash(symbol: string): number {
  let h = 5381;
  for (let j = 0; j < symbol.length; j++) h = (Math.imul(h, 31) + symbol.charCodeAt(j)) | 0;
  return Math.abs(h);
}

function generateSampleBars(symbol: string = 'SPY', count: number = 96, timeframe: string = '1d'): OhlcvBar[] {
  const bars: OhlcvBar[] = [];
  const start = Date.parse('2025-01-01T00:00:00.000Z');
  const seed = symbolHash(symbol);
  // Per-symbol price dynamics — deterministic but genuinely different across assets
  const startPrice = 20 + (seed % 480);              // $20–$500
  const drift      = 0.0001 + (seed % 12) * 0.0001;  // 0.01%–0.13% daily drift
  const cycleFreq  = 3 + (seed % 9);                 // cycle period 3–11 bars
  const cycleMag   = 0.005 + (seed % 8) * 0.001;     // cycle amplitude 0.5%–1.2%
  const shockEvery = 13 + (seed % 17);               // shock every 13–29 bars
  const shockSize  = -(0.008 + (seed % 10) * 0.001); // shock -0.8%–-1.7%
  let close = startPrice;
  const minutesPerBar: Record<string, number> = { '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 };
  const stepMs = (minutesPerBar[timeframe] || 1440) * 60 * 1000;
  for (let i = 0; i < count; i += 1) {
    const cycle = Math.sin(i / cycleFreq) * cycleMag;
    const shock = i % shockEvery === 0 ? shockSize : 0;
    const nextClose = close * (1 + drift + cycle + shock);
    const open = close;
    const high = Math.max(open, nextClose) * 1.004;
    const low = Math.min(open, nextClose) * 0.996;
    bars.push({
      family: 'equities',
      provider: 'sample',
      symbol,
      timeframe,
      timestamp: new Date(start + i * stepMs).toISOString(),
      open,
      high,
      low,
      close: nextClose,
      volume: 1000000 + i * 1000,
      source: 'deterministic-sample',
    });
    close = nextClose;
  }
  return bars;
}

function generateSyntheticLTF(bar: OhlcvBar, targetCount: number = 24, seed: string | number | null = null): OhlcvBar[] {
  // Deterministic LCG — same algorithm as createSeededRandom in backtest.js.
  // Default seed: bar timestamp, so identical inputs always produce identical output.
  let s = 2166136261;
  const seedStr = String(seed !== null ? seed : bar.timestamp);
  for (let i = 0; i < seedStr.length; i++) { s ^= seedStr.charCodeAt(i); s = Math.imul(s, 16777619); }
  const rand = () => { s += s << 13; s ^= s >>> 7; s += s << 3; s ^= s >>> 17; s += s << 5; return (s >>> 0) / 4294967296; };

  const bars: OhlcvBar[] = [];
  const { open, high, low, close, timestamp } = bar;
  const startTs = Date.parse(timestamp);
  const durationMs = 24 * 60 * 60 * 1000; // Assume 1d source
  const stepMs = durationMs / targetCount;

  let currentOpen = open;
  const totalRange = high - low;
  const volatility = totalRange / Math.sqrt(targetCount);

  for (let i = 0; i < targetCount; i++) {
    const isLast = i === targetCount - 1;
    const drift = (close - currentOpen) / (targetCount - i);
    const shock = (rand() - 0.5) * volatility;
    const subClose = isLast ? close : currentOpen + drift + shock;

    // Sub-bar high/low constrained by parent high/low
    const subHigh = Math.min(high, Math.max(currentOpen, subClose) + rand() * (volatility / 2));
    const subLow = Math.max(low, Math.min(currentOpen, subClose) - rand() * (volatility / 2));

    bars.push({
      ...bar,
      timestamp: new Date(startTs + i * stepMs).toISOString(),
      timeframe: `syn_${targetCount}`,
      open: Number(currentOpen.toFixed(4)),
      high: Number(subHigh.toFixed(4)),
      low: Number(subLow.toFixed(4)),
      close: Number(subClose.toFixed(4)),
      volume: Number((bar.volume / targetCount).toFixed(0)),
      source: 'synthetic-ltf',
    });
    currentOpen = subClose;
  }
  return bars;
}

function calculateCorrelationDivergence(
  seriesA: number[],
  seriesB: number[],
  shortPeriod: number = 20,
  longPeriod: number = 100,
) {
  if (seriesA.length < longPeriod || seriesA.length !== seriesB.length) return null;

  const currentCorr = rollingCorrelation(seriesA, seriesB, shortPeriod) ?? 0;

  // Calculate historical baseline (mean of rolling correlations)
  const correlations: number[] = [];
  for (let i = longPeriod; i > shortPeriod; i--) {
    const endOffset = -i + shortPeriod;
    const winA = seriesA.slice(-i, endOffset);
    const winB = seriesB.slice(-i, endOffset);
    correlations.push(pearsonCorrelation(winA, winB));
  }

  const baselineCorr = mean(correlations) ?? 0;
  const divergence = currentCorr - baselineCorr;

  return {
    current: Number(currentCorr.toFixed(4)),
    baseline: Number(baselineCorr.toFixed(4)),
    divergence: Number(divergence.toFixed(4)),
    isBreaking: Math.abs(divergence) > 0.3 // Threshold for "regime shift"
  };
}

function calculateCryptoStableSentiment(cryptoSeries: number[], stableSeries: number[], period: number = 20) {
  if (cryptoSeries.length < period || cryptoSeries.length !== stableSeries.length) return null;

  const corr = rollingCorrelation(cryptoSeries, stableSeries, period) ?? 0;
  const cryptoReturns = returns(cryptoSeries, period) ?? 0;
  const stableReturns = returns(stableSeries, period) ?? 0;

  // Interpretation:
  // Usually Crypto and Stablecoin Dominance/Cap are inversely correlated (~ -0.8)
  // If correlation shifts towards 0 or positive, it indicates a liquidity regime shift.
  
  let sentiment = 'NEUTRAL';
  let signal = 'WAIT';

  if (corr < -0.7) {
    sentiment = cryptoReturns > 0 ? 'BULLISH_STABLE' : 'BEARISH_FLIGHT';
    signal = cryptoReturns > 0 ? 'HOLD' : 'DE-RISK';
  } else if (corr > 0) {
    sentiment = (cryptoReturns > 0 && stableReturns > 0) ? 'LOCKED_GROWTH' : 'DIVERGENT';
    signal = (cryptoReturns > 0 && stableReturns > 0) ? 'ACCUMULATE' : 'CAUTION';
  }

  return {
    correlation: Number(corr.toFixed(4)),
    crypto_return: Number((cryptoReturns * 100).toFixed(2)) + '%',
    stable_return: Number((stableReturns * 100).toFixed(2)) + '%',
    sentiment,
    signal
  };
}

export { atr, bollingerBands, calculateDivergenceSignals, calculateCorrelationDivergence, calculateCryptoStableSentiment, calculateFeatureFrame, calculateSmartMoneyConceptSignals, calculateSessionVolumeProfile, calculateRollingFeatureFrame, DEFAULT_PERIODS, generateSampleBars, generateSyntheticLTF, groupOhlcv, mergePeriods, macd, pearsonCorrelation, returns, rollingCorrelation, rollingVolatility, rsi };
