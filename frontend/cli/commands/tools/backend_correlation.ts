'use strict';
const path = require('node:path') as typeof import('node:path');
const os = require('node:os') as typeof import('node:os');
const fs = require('node:fs') as typeof import('node:fs');

interface UniverseEntry {
  symbol: string;
  family?: string;
  market?: string;
  sector?: string;
}

interface SourceRecord {
  symbol?: string;
  series?: string;
  series_id?: string;
  family?: string;
  timeframe?: string;
  timestamp: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  price?: number;
  value?: number;
  volume?: number;
  source?: string;
}

interface CliUtils {
  REPO_ROOT: string;
  DEFAULT_HISTORY: string;
  optionValue(args: string[], name: string, fallback: string): string;
  optionValue(args: string[], name: string, fallback?: string | null): string | null;
  hasFlag: (args: string[], name: string) => boolean;
  isRichTerminal: () => boolean;
  get_Current_Universe_Symbols: () => UniverseEntry[];
  resolveSymbols: (symbols: string, universe: UniverseEntry[]) => string[];
}

const utils = require('../../lib/utils.ts') as CliUtils;
const {
  optionValue,
  hasFlag,
  DEFAULT_HISTORY,
} = utils;
const { readTsIndex } = require('../../../../shared/lib/market/validation.js') as {
  readTsIndex: (tsIndexPath: string, symbol: string, timeframe: string) => SourceRecord[] | null | undefined;
};
const DEFAULT_TS_INDEX = path.join(utils.REPO_ROOT, 'storage', 'data', 'ts');

// Session-scoped timing record: last actual correlation duration per symbol count.
// Used to calibrate the progress bar estimate on repeated runs.
const _correlationTimingMs = new Map<number, number>();

interface FormulaConfig {
  components: string[];
  calculate: (c: Record<string, number>) => number;
}

interface SymbolCoverage {
  dates: number;
  first: string | null;
  last: string | null;
}

interface CorrelationPreflightPayload {
  ok: false;
  type: string;
  engine: string;
  schema_version: number;
  code: string;
  error: string;
  timeframe: string;
  symbols: string[];
  quality: {
    ok: false;
    coverage: Record<string, SymbolCoverage>;
    hint?: string;
    blockers?: string[];
    [key: string]: unknown;
  };
}

interface FocusedSnapshotResult {
  tmpPath: string;
  lastPrices: Record<string, number>;
  symbols: string[];
  droppedSymbols: string[];
  coverage: Record<string, SymbolCoverage>;
}

// Load equity symbols from data sources config
function getDefaultEquitySymbols() {
  try {
    const configPath = path.join(utils.REPO_ROOT, 'configs', 'markets', 'data_sources.yaml');
    const content = fs.readFileSync(configPath, 'utf8');
    // Parse YAML section: equities.symbols: [...]
    const match = content.match(/equities:\s*[\s\S]*?symbols:\s*\[([\s\S]*?)\]/);
    if (!match || !match[1]) return 'AAPL,MSFT,SPY';
    const symbolsStr = match[1];
    const symbols = symbolsStr
      .split(',')
      .map(s => s.trim().replace(/"/g, '').replace(/'/g, ''))
      .filter(s => s && s.length > 0);
    return symbols.slice(0, 10).join(','); // Default to first 10 equities
  } catch (e) {
    return 'AAPL,MSFT,SPY'; // Fallback
  }
}

/**
 * Synthesizes daily OHLC bars for macro/pmi series that typically only
 * report monthly or quarterly. Uses forward-filling to create a daily
 * step-function series that the C++ correlation engine can process.
 */
//
function synthesizeDailyMacroBars(allSources: SourceRecord[], symbolSet: Set<string>, timeframe: string): SourceRecord[] {
  if (timeframe !== '1d') return allSources;

  const scalarFamilies = new Set(['macro', 'pmi', 'macro_alt', 'sentiment']);
  const macroRecords = allSources.filter(s => {
    const sym = s.symbol || s.series || s.series_id || '';
    return symbolSet.has(sym) && (scalarFamilies.has(s.family || '') || (!s.open && !s.close && typeof s.value === 'number'));
  });

  if (macroRecords.length === 0) return allSources;

  const nonMacroRecords = allSources.filter(s => !macroRecords.includes(s));
  const bySymbol: Record<string, SourceRecord[]> = {};
  for (const s of macroRecords) {
    const sym = s.symbol || s.series || s.series_id || '';
    let bucket = bySymbol[sym];
    if (!bucket) {
      bucket = [];
      bySymbol[sym] = bucket;
    }
    bucket.push(s);
  }

  const synthesized = [...nonMacroRecords];
  const now = new Date();

  for (const [sym, records] of Object.entries(bySymbol)) {
    // Dedup by timestamp to avoid double-synthesis
    const seen = new Set<number>();
    const uniqueRecords = records.filter(r => {
      const ts = new Date(r.timestamp).getTime();
      if (seen.has(ts)) return false;
      seen.add(ts);
      return true;
    });

    uniqueRecords.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    for (let i = 0; i < uniqueRecords.length; i++) {
      const current = uniqueRecords[i];
      if (!current) continue;
      const next = uniqueRecords[i + 1];
      const val = typeof current.value === 'number' ? current.value : (current.close || 0);

      const startDate = new Date(current.timestamp);
      // Fill until next record OR today (max 31 days to avoid runaway for stale series)
      let endDate = next ? new Date(next.timestamp) : now;

      // Limit forward fill to avoid extreme extrapolation if series is stale
      const maxFillMs = 45 * 24 * 60 * 60 * 1000; // 45 days
      if (!next && (now.getTime() - startDate.getTime()) > maxFillMs) {
          endDate = new Date(startDate.getTime() + maxFillMs);
      }

      let d = new Date(startDate);
      while (d < endDate) {
        synthesized.push({
          ...current,
          symbol: sym,
          family: current.family || 'macro',
          timeframe: '1d',
          timestamp: d.toISOString(),
          open: val,
          high: val,
          low: val,
          close: val,
          volume: 0,
          source: (current.source || 'fred') + '-synthesized'
        });
        d.setDate(d.getDate() + 1);
      }
    }
  }
  return synthesized;
}

/**
 * Registry of synthetic formula-based series.
 * Components must exist in the standard universe or be other formulas.
 */
const FORMULA_REGISTRY: Record<string, FormulaConfig> = {
  'DXY': {
    components: ['EURUSD', 'USDJPY', 'GBPUSD', 'USDCAD', 'USDSEK', 'USDCHF'],
    calculate: (c) => 50.14348112 *
      Math.pow(c.EURUSD!, -0.576) *
      Math.pow(c.USDJPY!, 0.136) *
      Math.pow(c.GBPUSD!, -0.119) *
      Math.pow(c.USDCAD!, 0.091) *
      Math.pow(c.USDSEK!, 0.042) *
      Math.pow(c.USDCHF!, 0.036)
  },
  'EURJPY': {
    components: ['EURUSD', 'USDJPY'],
    calculate: (c) => c.EURUSD! * c.USDJPY!
  },
  'GBPJPY': {
    components: ['GBPUSD', 'USDJPY'],
    calculate: (c) => c.GBPUSD! * c.USDJPY!
  },
  'EURGBP': {
    components: ['EURUSD', 'GBPUSD'],
    calculate: (c) => c.EURUSD! / c.GBPUSD!
  },
  'AUDJPY': {
    components: ['AUDUSD', 'USDJPY'],
    calculate: (c) => c.AUDUSD! * c.USDJPY!
  },
  'GOLDSILVER': {
    components: ['XAUUSD', 'XAGUSD'],
    calculate: (c) => c.XAUUSD! / c.XAGUSD!
  },
  'GOLD_OIL': {
    components: ['XAUUSD', 'USOIL'],
    calculate: (c) => c.XAUUSD! / c.USOIL!
  },
  'EXY': {
    // Euro Index: Weighted geometric mean of EUR against 5 major currencies
    components: ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDSEK'],
    calculate: (c) => 34.38805726 *
      Math.pow(c.EURUSD!, 0.3155) *
      Math.pow(c.EURUSD! / c.GBPUSD!, 0.3056) *
      Math.pow(c.EURUSD! * c.USDJPY!, 0.1891) *
      Math.pow(c.EURUSD! * c.USDCHF!, 0.1113) *
      Math.pow(c.EURUSD! * c.USDSEK!, 0.0785)
  },
  'JXY': {
    // JPY Index: Simple inverse of USDJPY, EURJPY, GBPJPY weights
    components: ['USDJPY', 'EURUSD', 'GBPUSD'],
    calculate: (c) => 10000 / (
      Math.pow(c.USDJPY!, 0.4) *
      Math.pow(c.EURUSD! * c.USDJPY!, 0.3) *
      Math.pow(c.GBPUSD! * c.USDJPY!, 0.3)
    )
  }
};

/**
 * Synthesizes series based on mathematical formulas (e.g. DXY, Cross-rates).
 * Aligns component timestamps and computes daily OHLC bars.
 */
function synthesizeFormulaSeries(allSources: SourceRecord[], symbolSet: Set<string>, timeframe: string): SourceRecord[] {
  const requestedFormulas = [...symbolSet].filter(s => FORMULA_REGISTRY[s]);
  if (requestedFormulas.length === 0) return allSources;

  const synthesized = [...allSources];

  // Group available data by symbol then timestamp for fast lookup
  // Use YYYY-MM-DD as key for daily alignment to avoid string format micro-mismatches
  const dataMap: Record<string, Record<string, { val: number; fullTs: string }>> = {};
  for (const s of allSources) {
    const sym = s.symbol || s.series || s.series_id || '';
    let symMap = dataMap[sym];
    if (!symMap) {
      symMap = {};
      dataMap[sym] = symMap;
    }
    const dateKey = s.timestamp.split('T')[0] || '';
    symMap[dateKey] = {
      val: s.close || s.price || s.value || 0,
      fullTs: s.timestamp
    };
  }

  for (const formulaSym of requestedFormulas) {
    const config = FORMULA_REGISTRY[formulaSym];
    if (!config) continue;
    const components = config.components;

    // Find common dates across all components
    const componentData = components.map(c => dataMap[c] || {});
    const firstComp = componentData[0] || {};
    const commonDates = Object.keys(firstComp).filter(dateKey =>
      components.every(c => dataMap[c] && dataMap[c][dateKey] !== undefined)
    ).sort();

    for (const dateKey of commonDates) {
      const values: Record<string, number> = {};
      components.forEach(c => { values[c] = dataMap[c]![dateKey]!.val; });
      const firstCompName = components[0];
      const fullTs = firstCompName ? dataMap[firstCompName]![dateKey]!.fullTs : '';

      try {
        const result = config.calculate(values);
        if (Number.isFinite(result)) {
          synthesized.push({
            symbol: formulaSym,
            family: 'synthetic',
            timeframe: timeframe || '1d',
            timestamp: fullTs,
            open: result,
            high: result,
            low: result,
            close: result,
            price: result,
            volume: 0,
            source: 'formula-synthesis'
          });
        }
      } catch (e) {}
    }
  }

  return synthesized;
}

function summarizeCoverage(symbols: string[], bySym: Record<string, Set<string>>): Record<string, SymbolCoverage> {
  const coverage: Record<string, SymbolCoverage> = {};
  for (const sym of symbols) {
    const dates = [...(bySym[sym] || new Set<string>())].sort();
    coverage[sym] = {
      dates: dates.length,
      first: dates[0] || null,
      last: dates[dates.length - 1] || null,
    };
  }
  return coverage;
}

function commonDateCount(symbols: string[], bySym: Record<string, Set<string>>): number {
  let common: Set<string> | null = null;
  for (const sym of symbols) {
    const dates = bySym[sym] || new Set<string>();
    if (common === null) {
      common = new Set(dates);
      continue;
    }
    for (const d of common) {
      if (!dates.has(d)) common.delete(d);
    }
  }
  return common ? common.size : 0;
}

function noOverlapBlockers(symbols: string[], bySym: Record<string, Set<string>>): string[] {
  if (symbols.length <= 2) return symbols;
  return symbols.filter((sym) => commonDateCount(symbols.filter((s) => s !== sym), bySym) > 0);
}

function commonDatesFor(symbols: string[], bySym: Record<string, Set<string>>): Set<string> | null {
  let common: Set<string> | null = null;
  for (const sym of symbols) {
    const dates = bySym[sym] || new Set<string>();
    if (common === null) {
      common = new Set(dates);
      continue;
    }
    for (const d of common) {
      if (!dates.has(d)) common.delete(d);
    }
  }
  return common;
}

function focusedCorrelationError(
  code: string,
  error: string,
  symbols: string[],
  timeframe: string,
  bySym: Record<string, Set<string>>,
  extra: Record<string, unknown> = {},
): CorrelationPreflightPayload {
  return {
    ok: false,
    type: 'correlation_matrix',
    engine: 'sovereign_cli_preflight',
    schema_version: 1,
    code,
    error,
    timeframe,
    symbols,
    quality: {
      ok: false,
      coverage: summarizeCoverage(symbols, bySym),
      ...extra,
    },
  };
}

function renderCorrelationPreflightError(payload: CorrelationPreflightPayload): string {
  const lines: string[] = [];
  lines.push('Correlation preflight failed');
  lines.push(`Reason: ${payload.error || payload.code || 'unknown'}`);
  if (payload.quality?.hint) lines.push(`Hint: ${payload.quality.hint}`);
  if (Array.isArray(payload.quality?.blockers) && payload.quality.blockers.length > 0) {
    lines.push(`Blockers: ${payload.quality.blockers.join(', ')}`);
  }
  const coverage = payload.quality?.coverage || {};
  const symbols = payload.symbols || Object.keys(coverage);
  if (symbols.length > 0) {
    lines.push('');
    lines.push('Coverage:');
    lines.push('symbol           dates  first        last');
    for (const sym of symbols) {
      const c = coverage[sym] || { dates: 0, first: null, last: null };
      lines.push(`${sym.padEnd(15)} ${String(c.dates || 0).padStart(5)}  ${c.first || '-'}  ${c.last || '-'}`);
    }
  }
  lines.push('');
  lines.push('Next: remove blockers, pass --drop-non-overlap, or choose a broader timeframe.');
  return lines.join('\n');
}

function renderDroppedCorrelationSymbols(symbols: string[] = []): string {
  if (!symbols.length) return '';
  return `Dropped non-overlapping symbols: ${symbols.join(', ')}`;
}

function expandFormulaComponents(symbolSet: Set<string>): Set<string> {
  const expandedSet = new Set(symbolSet);
  for (const symbol of symbolSet) {
    const formula = FORMULA_REGISTRY[symbol];
    if (!formula) continue;
    for (const component of formula.components) expandedSet.add(component);
  }
  return expandedSet;
}

function loadIndexedSources(expandedSet: Set<string>, timeframe: string, tsIndexPath: string) {
  const sources: SourceRecord[] = [];
  const missingSymbols = new Set<string>();
  if (!fs.existsSync(tsIndexPath)) {
    for (const symbol of expandedSet) missingSymbols.add(symbol);
    return { sources, missingSymbols };
  }

  for (const symbol of expandedSet) {
    const records = readTsIndex(tsIndexPath, symbol, timeframe);
    if (!records || records.length === 0) {
      missingSymbols.add(symbol);
      continue;
    }
    for (const record of records) sources.push(record);
  }
  return { sources, missingSymbols };
}

function fallbackFamilies(missingSymbols: Set<string>, universe: UniverseEntry[]): Set<string> {
  const families = new Set<string>();
  for (const item of universe) {
    if (missingSymbols.has(item.symbol) && item.family) families.add(item.family);
  }
  families.add('fx');
  families.add('macro');
  return families;
}

function loadFallbackSources(
  missingSymbols: Set<string>,
  expandedSet: Set<string>,
  timeframe: string,
  universe: UniverseEntry[],
  historyPath: string,
): SourceRecord[] {
  if (missingSymbols.size === 0 || !fs.existsSync(historyPath)
      || !fs.statSync(historyPath).isDirectory()) return [];

  const sources: SourceRecord[] = [];
  const families = fallbackFamilies(missingSymbols, universe);
  const familiesToScan = families.size > 0 ? [...families] : fs.readdirSync(historyPath);
  for (const family of familiesToScan) {
    const familyHistory = path.join(historyPath, family, 'backtest_history.json');
    if (!fs.existsSync(familyHistory)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(familyHistory, 'utf8')) as { sources?: SourceRecord[] };
      for (const source of (data.sources || [])) {
        const symbol = source.symbol || source.series || source.series_id || '';
        const matchesTimeframe = !timeframe || !source.timeframe
          || source.timeframe === timeframe || source.timeframe === 'point';
        if (expandedSet.has(symbol) && matchesTimeframe) sources.push(source);
      }
    } catch (_) {}
  }
  return sources;
}

function loadFocusedSources(
  symbolSet: Set<string>,
  timeframe: string,
  universe: UniverseEntry[],
  options: { tsIndexPath: string; historyPath: string },
) {
  const expandedSet = expandFormulaComponents(symbolSet);
  const indexed = loadIndexedSources(expandedSet, timeframe, options.tsIndexPath);
  const fallback = loadFallbackSources(
    indexed.missingSymbols,
    expandedSet,
    timeframe,
    universe,
    options.historyPath,
  );
  return { expandedSet, sources: [...indexed.sources, ...fallback] };
}

function indexCorrelationDates(symbolSet: Set<string>, sources: SourceRecord[]): Record<string, Set<string>> {
  const bySymbol: Record<string, Set<string>> = {};
  for (const symbol of symbolSet) bySymbol[symbol] = new Set<string>();
  for (const source of sources) {
    const symbol = source.symbol || source.series || source.series_id || '';
    const dateKey = source.timestamp.split('T')[0];
    if (symbolSet.has(symbol) && dateKey) bySymbol[symbol]?.add(dateKey);
  }
  return bySymbol;
}

type AlignEligibleResult =
  | { complete: true; result: CorrelationPreflightPayload | null }
  | { complete: false; commonDates: Set<string>; droppedSymbols: string[] };

function alignEligibleSymbols(
  symbolSet: Set<string>,
  timeframe: string,
  bySymbol: Record<string, Set<string>>,
  dropNonOverlap: boolean,
  vlog: (...args: unknown[]) => void,
  vwarn: (...args: unknown[]) => void,
): AlignEligibleResult {
  const minimumDates = 30;
  const thinSymbols = [...symbolSet].filter((symbol) => (bySymbol[symbol]?.size ?? 0) < minimumDates);
  let eligibleSymbols = [...symbolSet].filter((symbol) => (bySymbol[symbol]?.size ?? 0) >= minimumDates);
  const droppedSymbols: string[] = [];

  if (thinSymbols.length > 0) {
    vwarn(`[VISIBILITY] Excluded ${thinSymbols.length} symbols with < ${minimumDates} dates: ${thinSymbols.join(', ')}`);
  }
  if (eligibleSymbols.length < 2) {
    vwarn(`[VISIBILITY] Not enough symbols with sufficient data for correlation (need >= 2, got ${eligibleSymbols.length})`);
    const result = symbolSet.size >= 2
      ? focusedCorrelationError(
        'insufficient_correlation_coverage',
        `Need at least 2 symbols with >= ${minimumDates} ${timeframe} dates for correlation.`,
        [...symbolSet],
        timeframe,
        bySymbol,
        {
          minimum_dates: minimumDates,
          thin_symbols: thinSymbols,
          eligible_symbols: eligibleSymbols,
        },
      )
      : null;
    return { complete: true, result };
  }

  let commonDates: Set<string> | null = null;
  for (const symbol of eligibleSymbols) {
    const symDates = bySymbol[symbol] || new Set<string>();
    if (commonDates === null) {
      commonDates = new Set(symDates);
    } else {
      for (const date of commonDates) {
        if (!symDates.has(date)) commonDates.delete(date);
      }
    }
    vlog(`[VISIBILITY] Aligned ${symbol}: ${symDates.size} dates, Intersection so far: ${commonDates.size}`);
  }

  if (!commonDates || commonDates.size === 0) {
    vwarn(`[VISIBILITY] Intersection failed! No common dates among eligible symbols: ${eligibleSymbols.join(', ')}`);
    const blockers = noOverlapBlockers(eligibleSymbols, bySymbol);
    const retained = eligibleSymbols.filter((symbol) => !blockers.includes(symbol));
    const retainedDates = retained.length >= 2 ? commonDatesFor(retained, bySymbol) : null;
    if (dropNonOverlap && blockers.length > 0 && retained.length >= 2
        && retainedDates && retainedDates.size > 0) {
      for (const blocker of blockers) {
        symbolSet.delete(blocker);
        droppedSymbols.push(blocker);
      }
      eligibleSymbols = retained;
      commonDates = retainedDates;
    } else {
      return {
        complete: true,
        result: focusedCorrelationError(
          'no_common_correlation_dates',
          `No common ${timeframe} dates across selected symbols. Remove stale/non-overlapping symbols or choose a broader timeframe.`,
          eligibleSymbols,
          timeframe,
          bySymbol,
          {
            blockers,
            hint: blockers.length > 0
              ? `Try removing: ${blockers.slice(0, 6).join(', ')}${blockers.length > 6 ? ' +' + (blockers.length - 6) + ' more' : ''}`
              : 'Try a smaller symbol set or a broader timeframe.',
          },
        ),
      };
    }
  }

  for (const symbol of thinSymbols) symbolSet.delete(symbol);
  return { complete: false, commonDates, droppedSymbols };
}

function buildAlignedSources(sources: SourceRecord[], symbolSet: Set<string>, commonDates: Set<string>): SourceRecord[] {
  const finalMap: Record<string, SourceRecord> = {};
  for (const source of sources) {
    const symbol = source.symbol || source.series || source.series_id || '';
    const date = source.timestamp.split('T')[0] || '';
    if (!symbolSet.has(symbol) || !commonDates.has(date)) continue;
    const key = `${symbol}:${date}`;
    const existing = finalMap[key];
    if (!existing || source.family === 'synthetic'
        || (source.family === 'macro' && existing.family !== 'synthetic')) {
      finalMap[key] = source;
    }
  }
  return Object.values(finalMap);
}

function lastAlignedPrices(symbolSet: Set<string>, alignedSources: SourceRecord[]): Record<string, number> {
  const lastPrices: Record<string, number> = {};
  for (const symbol of symbolSet) {
    const bars = alignedSources.filter((source) => (
      source.symbol === symbol && typeof source.close === 'number' && isFinite(source.close)
    ));
    if (bars.length === 0) continue;
    bars.sort((left, right) => (left.timestamp < right.timestamp ? -1 : 1));
    const lastBar = bars[bars.length - 1];
    if (lastBar && typeof lastBar.close === 'number') lastPrices[symbol] = lastBar.close;
  }
  return lastPrices;
}

/**
 * Builds a focused temp snapshot for the C++ engine containing only the
 * requested symbols+timeframe. Read strategy (fastest first):
 *   1. Binary ts index (storage/data/ts/<sym>_<tf>.bin) — microseconds per symbol
 *   2. Family JSON partition fallback — for symbols not yet indexed
 * Returns { tmpPath, lastPrices } or null if no data found.
 */
function buildFocusedSnapshot(
  symbolSet: Set<string>,
  timeframe: string,
  universe: UniverseEntry[] = [],
  verbose = false,
  options: { tsIndexPath?: string; historyPath?: string; dropNonOverlap?: boolean } = {},
): FocusedSnapshotResult | CorrelationPreflightPayload | null {
  const vlog = (...args: unknown[]) => { if (verbose) console.log(...args); };
  const vwarn = (...args: unknown[]) => { if (verbose) console.warn(...args); };
  const sourceOptions = {
    tsIndexPath: options.tsIndexPath || DEFAULT_TS_INDEX,
    historyPath: options.historyPath || DEFAULT_HISTORY,
  };
  const loaded = loadFocusedSources(symbolSet, timeframe, universe, sourceOptions);
  vlog(`[VISIBILITY] Loaded ${loaded.sources.length} total records from ${loaded.expandedSet.size} potential series`);

  let sources = synthesizeDailyMacroBars(loaded.sources, loaded.expandedSet, timeframe);
  sources = synthesizeFormulaSeries(sources, loaded.expandedSet, timeframe);
  const bySymbol = indexCorrelationDates(symbolSet, sources);
  const alignment = alignEligibleSymbols(
    symbolSet,
    timeframe,
    bySymbol,
    Boolean(options.dropNonOverlap),
    vlog,
    vwarn,
  );
  if (alignment.complete) return alignment.result;

  const alignedSources = buildAlignedSources(sources, symbolSet, alignment.commonDates);
  vlog(`[VISIBILITY] Final aligned snapshot: ${alignedSources.length} records (${alignment.commonDates.size} unique dates per symbol)`);
  if (alignedSources.length === 0) {
    return symbolSet.size >= 2
      ? focusedCorrelationError(
        'empty_aligned_correlation_snapshot',
        `No aligned ${timeframe} records remained after correlation prefiltering.`,
        [...symbolSet],
        timeframe,
        bySymbol,
      )
      : null;
  }

  const tmpDir = (process.platform === 'linux' && fs.existsSync('/dev/shm')) ? '/dev/shm' : os.tmpdir();
  const tmpPath = path.join(tmpDir, `sovereign_corr_${Date.now()}.json`);
  fs.writeFileSync(tmpPath, JSON.stringify({ sources: alignedSources, mode: 'focused_correlation' }), 'utf8');
  return {
    tmpPath,
    lastPrices: lastAlignedPrices(symbolSet, alignedSources),
    symbols: [...symbolSet],
    droppedSymbols: alignment.droppedSymbols,
    coverage: summarizeCoverage([...symbolSet, ...alignment.droppedSymbols], bySymbol),
  };
}

function familyForSymbol(symbol: string, universe: UniverseEntry[] = []): string | null {
  const match = universe.find(u => u.symbol === symbol);
  return match?.family ?? null;
}

function defaultCorrelationMethod(symbols: string[], universe: UniverseEntry[] = []): string {
  if (symbols.length > 0 && symbols.every(symbol => familyForSymbol(symbol, universe) === 'fx')) {
    return 'fx-returns';
  }
  return 'pearson-returns';
}

function resolveCorrelationMethod(symbols: string[], universe: UniverseEntry[] = [], requestedMethod: string | null = null): string {
  const allFx = symbols.length > 0 && symbols.every(symbol => familyForSymbol(symbol, universe) === 'fx');
  if (requestedMethod === 'fx-returns' && !allFx) {
    return 'pearson-returns';
  }
  return requestedMethod || defaultCorrelationMethod(symbols, universe);
}

/**
 * Internal helper to group symbols hierarchically (Family: Market -> Sector).
 */
function groupUniverseHierarchically(rawUniverse: UniverseEntry[], selectedFamilies: string[] = [], filterFamilies = false) {
  const groups: Record<string, Record<string, UniverseEntry[]>> = {};
  rawUniverse.forEach(u => {
    if (!u.family) return;
    if (filterFamilies && !selectedFamilies.includes(u.family)) return;
    if (u.symbol.includes('_CALL') || u.symbol.includes('_PUT')) return;

    const familyKey = u.family.toUpperCase();
    const marketKey = u.market || 'GLOBAL';
    const category = `${familyKey}: ${marketKey}`;
    const sector = u.sector || u.family || 'Uncategorized';

    let categoryGroup = groups[category];
    if (!categoryGroup) {
      categoryGroup = {};
      groups[category] = categoryGroup;
    }
    let sectorList = categoryGroup[sector];
    if (!sectorList) {
      sectorList = [];
      categoryGroup[sector] = sectorList;
    }
    sectorList.push(u);
  });
  return groups;
}

async function runBackendCorrelation(args: string[] = [], preSelectedSymbol: string | null = null) {
  // Lazy-require parent to get runBackendCommandAsync and backendAvailability
  // without a circular dependency at module load time.
  const parent = require('./backend.ts') as {
    runBackendCommandAsync: (
      backendArgs: string[],
      label: string,
      estimatedMs: number,
      symCount: number,
      onDone?: (actualMs: number) => void,
    ) => Promise<Record<string, unknown> | null>;
    backendAvailability: () => Record<string, unknown>;
  };
  const { runBackendCommandAsync, backendAvailability } = parent;

  let symbols = optionValue(args, '--symbols', null);

  if (!symbols && utils.isRichTerminal()) {
    const { pickAssets } = require('../../../tui/asset_picker.ts') as {
      pickAssets: (opts: { multi: boolean; label: string; min: number; prompt: string }) => Promise<string[] | null>;
    };
    if (preSelectedSymbol) {
      console.log(`\x1b[90mPrimary from data summary: \x1b[36m${preSelectedSymbol}\x1b[90m (auto-included)\x1b[0m`);
    }
    const picked = await pickAssets({ multi: true, label: 'Correlation', min: 2, prompt: 'Select assets to correlate (min 2):' });
    if (!picked) return { ok: false, error: 'User cancelled selection' };
    if (picked.length < 2) {
      console.error('\n\x1b[31mError: Correlation requires at least 2 symbols.\x1b[0m');
      return { ok: false, error: 'Insufficient symbols selected' };
    }
    const allSelected = preSelectedSymbol
      ? [preSelectedSymbol, ...picked.filter(s => s !== preSelectedSymbol)]
      : picked;
    symbols = allSelected.join(',');
  }
  if (!symbols) symbols = getDefaultEquitySymbols();

  // Load universe once — reused for both symbol resolution and availability check
  const cachedUniverse = utils.get_Current_Universe_Symbols();
  const resolvedArr = [...new Set(utils.resolveSymbols(symbols, cachedUniverse))];
  const userInput = optionValue(args, '--input', null);

  // Pre-filter: drop symbols with no data in the cache before hitting C++
  const cachedSet = new Set(cachedUniverse.map(u => u.symbol));
  const requestedTimeframe = optionValue(args, '--timeframe', '1d');

  // Explicit input files are self-contained sources and must not depend on an
  // unrelated ignored host cache to establish symbol availability.
  const available = userInput
    ? resolvedArr
    : resolvedArr.filter(s => cachedSet.has(s) || FORMULA_REGISTRY[s]);
  const unavailable = userInput
    ? []
    : resolvedArr.filter(s => !cachedSet.has(s) && !FORMULA_REGISTRY[s]);
  if (unavailable.length > 0) {
    console.log(`\x1b[33m⚠ No cached data — skipped (${unavailable.length}): ${unavailable.slice(0, 8).join(', ')}${unavailable.length > 8 ? ` +${unavailable.length - 8} more` : ''}\x1b[0m`);
  }
  if (available.length < 2) {
    return { ok: false, error: `Need >=2 symbols with cached data. ${available.length} available, ${unavailable.length} skipped.` };
  }

  let effectiveSymbols = [...available];
  const requestedMethodRaw = optionValue(args, '--method', null);
  const requestedMethod = requestedMethodRaw === 'auto' ? null : requestedMethodRaw;

  // Build a focused temp snapshot: only requested symbols+timeframe.
  // Reduces C++ I/O from ~186MB full archive to a few MB of relevant records.
  let inputPath = userInput || DEFAULT_HISTORY;
  let tmpSnapshot: string | null = null;
  let lastPrices: Record<string, number> = {};
  let droppedSymbols: string[] = [];
  if (!userInput) {
    const focused = buildFocusedSnapshot(new Set(available), requestedTimeframe, cachedUniverse, process.argv.includes('--verbose'), {
      dropNonOverlap: hasFlag(args, '--drop-non-overlap'),
    });
    if (focused && 'error' in focused) {
      return {
        ...backendAvailability(),
        exit_code: 1,
        input: DEFAULT_TS_INDEX,
        ...focused,
      };
    }
    if (focused && 'tmpPath' in focused) {
      tmpSnapshot = focused.tmpPath;
      lastPrices = focused.lastPrices;
      inputPath = tmpSnapshot;
      effectiveSymbols = focused.symbols || effectiveSymbols;
      droppedSymbols = focused.droppedSymbols || [];
    }
  }

  const resolved = effectiveSymbols.join(',');
  const symCount = effectiveSymbols.length;
  const correlationMethod = resolveCorrelationMethod(effectiveSymbols, cachedUniverse, requestedMethod);

  const backendArgs = [
    'correlation',
    '--symbols',
    resolved,
    '--timeframe',
    requestedTimeframe,
    '--input',
    inputPath,
    '--max-bars',
    optionValue(args, '--max-bars', '252'),
    '--method',
    correlationMethod,
    '--json',
  ];

  if (hasFlag(args, '--divergence')) {
    backendArgs.push('--divergence');
    const sw = optionValue(args, '--short-window');
    if (sw) backendArgs.push('--short-window', sw);
    const th = optionValue(args, '--threshold');
    if (th) backendArgs.push('--threshold', th);
  }

  // Estimate total duration using pair-count math: Work = N(N-1)/2 pairs (upper triangle only).
  // Per-pair cost baseline: 30ms (user-calibrated). Adaptive timing refines this after each run.
  const pairCount = (symCount * (symCount - 1)) / 2;
  const prevMs = _correlationTimingMs.get(symCount);
  const estimatedMs = prevMs != null
    ? Math.round(prevMs * 1.1)            // 10% buffer after real measurement
    : Math.max(1200, pairCount * 30);     // first-run: N(N-1)/2 * 30ms per pair

  let result: Record<string, unknown> | null;
  try {
    result = await runBackendCommandAsync(backendArgs, `Computing ${symCount}x${symCount} correlation matrix`, estimatedMs, symCount,
      (actualMs) => { _correlationTimingMs.set(symCount, actualMs); });
  } finally {
    if (tmpSnapshot) try { fs.unlinkSync(tmpSnapshot); } catch (_) {}
  }
  if (result && Object.keys(lastPrices).length > 0) result._lastPrices = lastPrices;
  if (result && droppedSymbols.length > 0) result._droppedSymbols = droppedSymbols;
  if (result && correlationMethod === 'fx-returns' && resolveCorrelationMethod(available, cachedUniverse) === 'fx-returns') {
    result._fxNote = 'FX pairs are directional: BASE up / QUOTE down; matrix uses log returns.';
  }
  return result;
}

module.exports = {
  synthesizeDailyMacroBars,
  synthesizeFormulaSeries,
  summarizeCoverage,
  commonDateCount,
  noOverlapBlockers,
  commonDatesFor,
  focusedCorrelationError,
  renderCorrelationPreflightError,
  renderDroppedCorrelationSymbols,
  buildFocusedSnapshot,
  groupUniverseHierarchically,
  familyForSymbol,
  defaultCorrelationMethod,
  resolveCorrelationMethod,
  runBackendCorrelation,
  _correlationTimingMs,
};
