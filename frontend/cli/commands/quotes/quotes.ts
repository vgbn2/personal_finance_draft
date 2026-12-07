const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const {
  fetchBinanceBaseCandles, fetchCoinbaseBaseCandles,
  fetchStooqDailyHistory, fetchPolymarketHistoricalPrices,
  fetchYahooBaseCandles, fetchPaginated, fetchParallelBackfill, ingestMarketData,
  dedupePreferredMarketQuotes, loadConfig, loadExternalQuoteInputs,
  resolveCommoditySymbol, resolveEquityOrIndexSymbol, resolveStooqSymbol
} = require('../../../../backend/scripts/data_ops/ingest_market_data.ts');
const { DEFAULT_PROVIDER_PRIORITY } = require('../../../../backend/data/ingestion/symbols/quote_router.ts');
const { filterFeatureFrame, runBacktest, splitFeatureFrame } = require('../../../../backend/research/backtest/backtest.ts');
const { calculateFeatureFrame, calculateRollingFeatureFrame, DEFAULT_PERIODS, generateSampleBars } = require('../../../../backend/research/analytics/indicators/indicators.ts');
const { compareModels } = require('../../../../backend/research/analytics/ML_models/models.ts');
const { mergeSnapshots, readSnapshot, validateSnapshot, writeJson } = require('../../../../backend/research/contracts/analysis/validation.ts');
const { runInteractiveMenu, handleIntersection, promptSelect, promptText, promptConfirm, isRichTerminal } = require('../../../tui/index.ts');

const utils = require('../../lib/utils.ts');
const { usage, helpText, pageText, optionValue, hasFlag, printPayload, currentPhaseLabel, formatHumanNumber, formatHumanPayload, renderHumanValue, safeReadJson, labelState, numericOption } = utils;
const { REPO_ROOT, DEFAULT_SNAPSHOT, DEFAULT_QUALITY_REPORT, DEFAULT_HISTORY, DEFAULT_FEATURES, DEFAULT_MODEL_REPORT, DEFAULT_BACKTEST, DEFAULT_STATE_PATH, BACKEND_CANDIDATES, HELP_TOPICS } = utils;



interface QuoteProviderSummary {
  provider: string;
  enabled: boolean;
  configured: boolean;
  env: string | null;
  priority: number;
  status: string;
  records: number;
  stale_records: number;
  freshness_issues: number;
  message: string | null;
}

interface QuoteSymbolSample {
  family: string;
  symbol: string;
  provider: string;
  timeframe: string;
  timestamp: string;
  close: number | null;
  bid: number | null;
  ask: number | null;
}

interface QuotesPayload {
  ok: boolean;
  type: string;
  schema_version: number;
  enabled: boolean;
  providers: QuoteProviderSummary[];
  records: number;
  stale_records: number;
  freshness_issues: number;
  selected_records: number;
  deduplication: {
    input_records: number;
    quote_records: number;
    output_records: number;
    removed_records: number;
    policy: string;
  };
  symbols: QuoteSymbolSample[];
  errors: string[];
}

interface QuoteRecord {
  family: string;
  symbol: string;
  provider: string;
  timeframe?: string;
  quote_type?: string;
  timestamp: string;
  close?: number | null;
  last?: number | null;
  bid?: number | null;
  ask?: number | null;
}

interface ProviderCheck {
  provider: string;
  status: string;
  message?: string | null;
}

function quoteProviderEnvConfigured(provider: string) {
  const normalized = String(provider || '').trim().toUpperCase();
  return Boolean(process.env[`SOVEREIGN_${normalized}_QUOTES_PATH`] || process.env[`${normalized}_QUOTES_PATH`]);
}

function quoteProviderPathLabel(provider: string) {
  const normalized = String(provider || '').trim().toUpperCase();
  if (process.env[`SOVEREIGN_${normalized}_QUOTES_PATH`]) return `SOVEREIGN_${normalized}_QUOTES_PATH`;
  if (process.env[`${normalized}_QUOTES_PATH`]) return `${normalized}_QUOTES_PATH`;
  return null;
}

function renderQuotes(payload: QuotesPayload) {
  const line = '-'.repeat(72);
  const lines = [`\n=== QUOTE PROVIDERS STATUS ===`];

  lines.push(`State:    ${payload.ok ? 'OK' : 'ERROR'}`);
  lines.push(`Enabled:  ${payload.enabled ? 'Yes' : 'No'}`);
  lines.push(`Total Records:   ${payload.records}`);
  lines.push(`Stale Records:   ${payload.stale_records}`);

  lines.push(`\n[PROVIDERS]`);
  for (const p of payload.providers) {
    lines.push(`  * ${p.provider.padEnd(14)} | Priority: ${String(p.priority).padEnd(3)} | Status: ${p.status.padEnd(14)} | Records: ${p.records} (Stale: ${p.stale_records})`);
  }

  lines.push(`\n[DEDUPLICATION]`);
  lines.push(`  Input:   ${payload.deduplication.input_records}`);
  lines.push(`  Output:  ${payload.deduplication.output_records}`);
  lines.push(`  Removed: ${payload.deduplication.removed_records}`);

  if (payload.symbols && payload.symbols.length > 0) {
    lines.push(`\n[SAMPLE SYMBOLS (Top 20)]`);
    for (const s of payload.symbols) {
      lines.push(`  ${s.family.padEnd(12)} | ${s.symbol.padEnd(8)} | ${s.timeframe.padEnd(5)} | Close: ${String(s.close).padEnd(8)} | ${s.timestamp}`);
    }
  }

  if (payload.errors && payload.errors.length > 0) {
    lines.push(`\n[ERRORS]`);
    for (const e of payload.errors) {
      lines.push(`  - ${e}`);
    }
  }

  lines.push(`\n${line}`);
  return lines.join('\n');
}

async function commandQuotes(args: string[]) {
  const subcommand = args[0] || 'status';
  if (subcommand !== 'status') {
    printPayload({ ok: false, error: `Unsupported quotes command: ${subcommand}` }, args);
    return 1;
  }

  const config = await loadConfig();
  const quoteConfig = config.quote_feeds || {};
  const configuredProviders = ((quoteConfig.providers || ['headway_mt5', 'mt5', 'webull']) as unknown[])
    .filter((provider): provider is string => typeof provider === 'string' && provider.trim().length > 0)
    .map((provider) => String(provider).trim().toLowerCase())
    .filter(Boolean);
  const imported = (await loadExternalQuoteInputs(config)) as {
    records: QuoteRecord[];
    errors: string[];
    provider_checks?: ProviderCheck[];
  };
  const deduped = dedupePreferredMarketQuotes(imported.records) as {
    records: QuoteRecord[];
    input_records: number;
    quote_records: number;
    removed_records: number;
  };
  const quoteQuality = validateSnapshot({
    mode: 'live',
    fetched_at: new Date().toISOString(),
    sources: imported.records,
    errors: imported.errors,
  }, { rejectStale: true }).report;
  const providerFreshness = new Map<string, { stale_records: number; freshness_issues: number }>();
  for (const issue of quoteQuality.issues) {
    const provider = String(issue.key || '').split(':')[1] || 'unknown';
    const summary = providerFreshness.get(provider) || { stale_records: 0, freshness_issues: 0 };
    if (issue.code === 'stale_record' && issue.severity === 'error') summary.stale_records += 1;
    if (issue.code === 'stale_record') summary.freshness_issues += 1;
    providerFreshness.set(provider, summary);
  }
  const providerChecks = new Map<string, ProviderCheck>((imported.provider_checks || []).map((check) => [check.provider, check]));
  const providers = configuredProviders.map((provider) => {
    const check = providerChecks.get(provider);
    const records = imported.records.filter((record) => record.provider === provider).length;
    const freshness = providerFreshness.get(provider) || { stale_records: 0, freshness_issues: 0 };
    const status = check ? check.status : 'not_configured';
    return {
      provider,
      enabled: quoteConfig.enabled !== false,
      configured: quoteProviderEnvConfigured(provider),
      env: quoteProviderPathLabel(provider),
      priority: DEFAULT_PROVIDER_PRIORITY[provider] ?? DEFAULT_PROVIDER_PRIORITY.default,
      status: status === 'ok' && freshness.stale_records > 0 ? 'stale' : status,
      records,
      stale_records: freshness.stale_records,
      freshness_issues: freshness.freshness_issues,
      message: check && check.message ? check.message : null,
    };
  });
  const selectedSymbols = deduped.records
    .filter((record) => ['equities', 'indices', 'commodities', 'crypto', 'fx'].includes(record.family))
    .slice(0, 20)
    .map((record) => ({
      family: record.family,
      symbol: record.symbol,
      provider: record.provider,
      timeframe: record.timeframe || record.quote_type || 'point',
      timestamp: record.timestamp,
      close: record.close ?? record.last ?? null,
      bid: record.bid ?? null,
      ask: record.ask ?? null,
    }));
  const payload = {
    ok: imported.errors.length === 0 && quoteQuality.ok,
    type: 'quote_sources',
    schema_version: 1,
    enabled: quoteConfig.enabled !== false,
    providers,
    records: imported.records.length,
    stale_records: quoteQuality.freshness.stale_records,
    freshness_issues: quoteQuality.freshness.issues,
    selected_records: deduped.records.length,
    deduplication: {
      input_records: deduped.input_records,
      quote_records: deduped.quote_records,
      output_records: deduped.records.length,
      removed_records: deduped.removed_records,
      policy: 'provider_priority_then_quality',
    },
    symbols: selectedSymbols,
    errors: imported.errors,
  };
  
  if (hasFlag(args, '--json')) {
    printPayload(payload, args);
  } else {
    console.log(renderQuotes(payload));
  }
  return payload.ok ? 0 : 1;
}

module.exports = {
  quoteProviderEnvConfigured, quoteProviderPathLabel, commandQuotes
};
