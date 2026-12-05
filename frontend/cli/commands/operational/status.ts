'use strict';

/**
 * SYSTEM STATUS CLI COMMAND & SNAPSHOT RECOVERY
 *
 * Owns `sv status`, snapshot scope detection, history-backed snapshot recovery,
 * and portfolio/risk/doctor status aggregation. Cockpit logic lives in
 * `./cockpit.ts` and is re-exported here for backward compatibility.
 */

const { readSnapshot, validateSnapshot, writeJson } = require('../../../../backend/research/contracts/analysis/validation.ts');
const { runGatewayCommand } = require('../../../../backend/services/runtime/backend_bridge.ts');
const { resolveRuntimePolicy } = require('../../../../backend/services/runtime/runtime_policy.ts');
const { collectMarketHealthSummary } = require('./operational_diagnostics.ts');
const cockpit = require('./cockpit.ts');

const utils = require('../../lib/utils.ts');
const { hasFlag, printPayload, currentPhaseLabel, formatHumanNumber } = utils;
const { DEFAULT_SNAPSHOT, DEFAULT_QUALITY_REPORT, DEFAULT_HISTORY } = utils;

const { runBackendStatus } = require('../tools/backend.ts');

function latestSeriesKey(record: Record<string, any> = {}) {
  return [
    record.family || 'unknown',
    record.symbol || record.underlying || record.series || record.location || record.region || record.country || record.chain || record.metric || 'unknown',
    record.timeframe || record.component || record.metric || record.option_type || 'point',
  ].join(':');
}

function buildRecoveredSnapshotFromHistory(historySnapshot: Record<string, any> | null | undefined) {
  const sourceSnapshot = historySnapshot && Array.isArray(historySnapshot.sources) ? historySnapshot : { sources: [], errors: [] };
  const latestBySeries = new Map();

  for (const record of sourceSnapshot.sources) {
    if (!record || !record.timestamp) continue;
    const key = latestSeriesKey(record);
    const current = latestBySeries.get(key);
    if (!current || String(record.timestamp) > String(current.timestamp)) {
      latestBySeries.set(key, record);
    }
  }

  return {
    mode: 'recovered_live',
    fetched_at: new Date().toISOString(),
    recovered_from: 'partitioned_history',
    sources: Array.from(latestBySeries.values()),
    errors: [],
    provider_checks: [],
    snapshot_scope: {
      kind: 'global',
      representative_of_global_live_health: true,
      target_family: null,
      target_symbol: null,
      requested_days: null,
      recovery_source: 'partitioned_history',
    },
  };
}

function detectScopedSnapshot(snapshot: Record<string, any> | null | undefined, report: Record<string, any> | null | undefined) {
  const sourceSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const scope = sourceSnapshot.snapshot_scope && typeof sourceSnapshot.snapshot_scope === 'object'
    ? sourceSnapshot.snapshot_scope
    : null;
  if (scope && scope.kind === 'scoped') {
    return {
      active: true,
      kind: 'scoped',
      target_family: scope.target_family || null,
      target_symbol: scope.target_symbol || null,
      requested_days: scope.requested_days || null,
      representative_of_global_live_health: false,
      reason: 'snapshot_scope_metadata',
    };
  }

  const macroStoreTargetFamily = sourceSnapshot.macro_store && sourceSnapshot.macro_store.target_family
    ? String(sourceSnapshot.macro_store.target_family)
    : null;
  const providerChecks = Array.isArray(sourceSnapshot.provider_checks) ? sourceSnapshot.provider_checks : [];
  const targetFamilyFilter = providerChecks.find((check: any) => check && check.reason === 'target_family_filter' && check.target_family);
  const families = new Set((Array.isArray(sourceSnapshot.sources) ? sourceSnapshot.sources : []).map((row: any) => row && row.family).filter(Boolean));
  const historicalPolicy = String(sourceSnapshot.quality_filter && sourceSnapshot.quality_filter.policy || '').includes('preserve_historical_records');

  if (macroStoreTargetFamily || targetFamilyFilter || (historicalPolicy && families.size === 1 && report && report.total_records > 0)) {
    return {
      active: true,
      kind: 'scoped',
      target_family: macroStoreTargetFamily || (targetFamilyFilter ? targetFamilyFilter.target_family : (families.size === 1 ? [...families][0] : null)),
      target_symbol: null,
      requested_days: null,
      representative_of_global_live_health: false,
      reason: macroStoreTargetFamily || targetFamilyFilter ? 'target_family_filter' : 'single_family_historical_snapshot',
    };
  }

  return {
    active: false,
    kind: 'global',
    target_family: null,
    target_symbol: null,
    requested_days: null,
    representative_of_global_live_health: true,
    reason: null,
  };
}

function loadStatusSnapshot() {
  const snapshot = readSnapshot(DEFAULT_SNAPSHOT);
  const validation = validateSnapshot(snapshot);
  const scoped = detectScopedSnapshot(snapshot, validation.report);
  const missing = !snapshot;

  // Global snapshot authority check with partitioned-history fallback.
  // Returns the primary snapshot directly when present and global, or rebuilds a global view from `DEFAULT_HISTORY` when missing/scoped.
  // Without history recovery, fresh checkouts or targeted single-family ingests would report 'unknown' or misleading partial health.
  if (!missing && !scoped.active) {
    return {
      snapshot,
      report: validation.report,
      recovered: false,
      previous_scope: scoped,
    };
  }

  // Non-null empty snapshot sentinel.
  // Substitutes a structured placeholder object whenever `DEFAULT_SNAPSHOT` is missing on disk.
  // Without this sentinel, downstream status and cockpit formatters would throw on null dereferences.
  const baseSnapshot = snapshot || { mode: 'no_snapshot', fetched_at: null, sources: [], errors: [] };

  const historySnapshot = readSnapshot(DEFAULT_HISTORY);
  if (!historySnapshot || !Array.isArray(historySnapshot.sources) || historySnapshot.sources.length === 0) {
    return {
      snapshot: baseSnapshot,
      report: validation.report,
      recovered: false,
      previous_scope: scoped,
    };
  }

  const recoveredSnapshot = buildRecoveredSnapshotFromHistory(historySnapshot);
  const recoveredValidation = validateSnapshot(recoveredSnapshot);
  if (recoveredValidation.report.usable_records <= validation.report.usable_records) {
    return {
      snapshot: baseSnapshot,
      report: validation.report,
      recovered: false,
      previous_scope: scoped,
    };
  }

  const persistedSnapshot = {
    ...recoveredSnapshot,
    sources: recoveredValidation.usableSources,
    recovery: {
      source: 'partitioned_history',
      previous_scope: scoped,
      previous_records: validation.report.total_records,
      previous_usable_records: validation.report.usable_records,
      recovered_records: recoveredValidation.report.total_records,
      recovered_usable_records: recoveredValidation.report.usable_records,
    },
  };
  writeJson(DEFAULT_SNAPSHOT, persistedSnapshot);

  return {
    snapshot: persistedSnapshot,
    report: {
      ...recoveredValidation.report,
      total_records: persistedSnapshot.sources.length,
      usable_records: persistedSnapshot.sources.length,
      rejected_records: 0,
    },
    recovered: true,
    previous_scope: scoped,
  };
}

function loadSystemDoctorSummary() {
  try {
    const { checkStorageSubsystem, checkBackendEngine, checkStubsAndMocks } = require('./system_doctor.ts');
    const storage = checkStorageSubsystem();
    const backendEngine = checkBackendEngine();
    const mocks = checkStubsAndMocks();
    return {
      engine: backendEngine.active_engine,
      engine_ok: backendEngine.ok,
      storage_mode: storage.active_storage_format,
      ts_files: storage.binary_ts.file_count,
      ts_size_mb: storage.binary_ts.total_size_mb,
      json_cache_files: storage.json_cache.file_count,
      json_cache_size_mb: storage.json_cache.total_size_mb,
      anti_oom: storage.anti_oom_gate.passed ? 'PASS' : 'WARN',
      anti_oom_passed: storage.anti_oom_gate.passed,
      active_mocks: mocks.active_mocks.map((m: { env: string }) => m.env),
      live_trading: mocks.live_trading,
    };
  } catch (_) {
    return null;
  }
}

function loadStatusPortfolio() {
  try {
    const agg = runGatewayCommand(['aggregate_portfolio', '--json']);
    if (agg && agg.ok) {
      const alpaca = agg.live_paper?.brokers?.find((b: any) => b.name?.includes('Alpaca'));
      const polymarket = agg.live?.brokers?.find((b: any) => b.name?.includes('Polymarket'));
      const deribit = agg.live_paper?.brokers?.find((b: any) => b.name?.includes('Deribit'))
        || agg.live?.brokers?.find((b: any) => b.name?.includes('Deribit'));
      const paperBot = agg.paper;
      const positions = (agg.live_paper?.positions || []).map((p: any) => ({
        symbol: p.symbol,
        quantity: p.quantity,
        averagePrice: p.averagePrice,
        marketValue: p.marketValue,
        unrealizedPl: p.unrealizedPl,
      }));

      let greeksInfo = null;
      try {
        const { getDefaultAnalyticsEngine } = require('../../../../backend/data/storage/sqlite_analytics.ts');
        const analytics = getDefaultAnalyticsEngine();
        const greeks = analytics.getNetGreekExposure('BTC');
        if (greeks) {
          greeksInfo = {
            currency: greeks.currency || 'BTC',
            net_delta: Number(greeks.net_delta_oi || 0),
            net_gamma: Number(greeks.net_gamma_oi || 0),
            net_vega: Number(greeks.net_vega_oi || 0),
            net_theta: Number(greeks.net_theta_oi || 0),
            open_interest: greeks.total_open_interest || 0,
            contracts_count: greeks.contracts_count || 0,
          };
        }
      } catch (_) {}

      const hasDeribitEnv = Boolean(process.env.DERIBIT_CLIENT_ID && process.env.DERIBIT_CLIENT_SECRET);
      const isTestnet = String(process.env.DERIBIT_TESTNET || 'true').toLowerCase() !== 'false';
      let deribitStatus = 'zero_key_simulation';
      if (deribit) {
        if (deribit.ok) {
          deribitStatus = 'connected';
        } else if (deribit.error) {
          deribitStatus = deribit.error.toLowerCase().includes('invalid_credentials')
            ? 'invalid_credentials'
            : (deribit.error.toLowerCase().includes('failed (400)') ? 'auth_rejected' : deribit.error);
        } else {
          deribitStatus = 'disconnected';
        }
      } else if (hasDeribitEnv) {
        deribitStatus = 'configured';
      }

      const deribitInfo = {
        connected: deribit ? Boolean(deribit.ok) : false,
        testnet: isTestnet,
        status: deribitStatus,
        btc_balance: deribit?.balance?.BTC ?? 0,
        eth_balance: deribit?.balance?.ETH ?? 0,
        sol_balance: deribit?.balance?.SOL ?? 0,
        greeks: greeksInfo,
      };

      const mt5Broker = agg.live?.brokers?.find((b: any) => b.name?.includes('MetaTrader') || b.name?.includes('MT5'));
      let mt5Info = null;
      if (mt5Broker && (mt5Broker.status === 'connected' || mt5Broker.ok)) {
        const bal = mt5Broker.balance || {};
        mt5Info = {
          connected: true,
          balance: bal.USD ?? 0,
          equity: bal.EQUITY ?? 0,
          margin: (bal.EQUITY ?? 0) - (bal.FREE_MARGIN ?? 0),
          free_margin: bal.FREE_MARGIN ?? 0,
        };
      } else {
        mt5Info = {
          connected: false,
          status: 'disconnected',
        };
      }

      return {
        alpaca_paper: alpaca ? {
          usd: alpaca.balance?.USD ?? 0,
          equity: alpaca.balance?.EQUITY ?? 0,
          buying_power: alpaca.balance?.BUYING_POWER ?? 0,
          position_count: alpaca.position_count ?? 0,
        } : null,
        polymarket: polymarket ? {
          usd: polymarket.balance?.USD ?? 0,
          equity: polymarket.balance?.EQUITY ?? 0,
          status: polymarket.status || 'connected',
        } : null,
        deribit: deribitInfo,
        paper_bot: paperBot ? {
          virtual_balance: paperBot.virtual_balance ?? 100,
          open_cost: paperBot.open_cost ?? 0,
          open_positions: paperBot.open_positions ?? 0,
        } : null,
        mt5: mt5Info,
        open_positions: positions,
      };
    }
  } catch (_) {}
  return null;
}

function loadStatusRisk(portfolio: Record<string, any> | null) {
  if (!portfolio) return null;
  const equity = portfolio.alpaca_paper?.equity ?? 100000;
  const positions = (portfolio.open_positions || []) as Array<{ marketValue?: number }>;
  const grossExposure = positions.reduce((sum: number, p) => sum + Math.abs(p.marketValue || 0), 0);
  const peakEquity = Math.max(100000, equity);
  const drawdown = peakEquity > 0 ? Math.max(0, (peakEquity - equity) / peakEquity) : 0;
  return {
    peak_equity: peakEquity,
    current_equity: equity,
    drawdown,
    max_drawdown_limit: 0.30,
    gross_exposure: grossExposure,
  };
}

function buildStatusPayload(snapshot: Record<string, any> | null, report: Record<string, any>, backend: Record<string, any>) {
  const scoped = detectScopedSnapshot(snapshot, report);
  const freshnessScope = scoped.active ? 'last_fetch_snapshot_scoped' : 'last_fetch_snapshot';
  const quality = scoped.active ? 'scoped snapshot only' : (report.ok ? 'ok' : 'needs attention');
  const qualityBasis = scoped.active
    ? 'latest snapshot is scoped to a targeted or historical ingest and is not representative of global live health; run `backend integrity --json` for configured cache coverage'
    : 'most recent fetch snapshot; run `backend integrity --json` for configured symbol/timeframe cache coverage';

  const doctor = loadSystemDoctorSummary();
  const portfolio = loadStatusPortfolio();
  const risk = loadStatusRisk(portfolio);

  return {
    phase: currentPhaseLabel(),
    backend: backend.available ? 'available' : 'unavailable',
    backend_ok: Boolean(backend.ok),
    cache_mode: (snapshot && snapshot.mode) || 'unknown',
    fetched_at: (snapshot && snapshot.fetched_at) || 'unknown',
    records: report.total_records,
    usable_records: report.usable_records,
    rejected_records: report.rejected_records,
    stale_records: report.freshness.stale_records,
    freshness_scope: freshnessScope,
    integrity_scope: 'configured_ts_cache',
    freshness: {
      scope: freshnessScope,
      reject_stale: report.reject_stale,
      stale_records: report.freshness.stale_records,
      issues: report.freshness.issues,
    },
    snapshot_scope: scoped,
    provider_errors: report.provider_errors.length,
    quality,
    quality_basis: qualityBasis,
    recovery: snapshot && snapshot.recovery ? snapshot.recovery : null,
    runtime_policy: resolveRuntimePolicy(),
    doctor,
    portfolio,
    risk,
    next: 'run demo for sample indicators, model comparison, and backtest',
  };
}

function renderStatus(payload: Record<string, any>) {
  const line = '-'.repeat(72);
  const lines = [`\n=== SYSTEM STATUS & HEALTH ===`];
  if (payload.doctor) {
    const d = payload.doctor;
    lines.push(`Compute Engine:   ${d.engine || (payload.backend_ok ? 'OK' : 'ERROR')} (${d.engine_ok ? 'healthy' : 'fallback'})`);
    lines.push(`Storage Mode:     ${d.storage_mode || payload.cache_mode || 'unknown'} (${d.ts_files || 0} .bin files, ${d.ts_size_mb || 0} MB) | Anti-OOM: ${d.anti_oom}`);
  } else {
    lines.push(`Backend:          ${payload.backend_ok ? 'OK' : 'ERROR'} (${payload.backend || 'unknown'})`);
    lines.push(`Cache Mode:       ${payload.cache_mode || 'unknown'}`);
  }
  if (payload.fetched_at) lines.push(`Fetched At:       ${payload.fetched_at}`);

  lines.push(`\n[DATA QUALITY]`);
  lines.push(`  State:            ${payload.quality || 'unknown'}`);
  lines.push(`  Total Records:    ${payload.records || 0}`);
  lines.push(`  Usable Records:   ${payload.usable_records || 0}`);
  lines.push(`  Rejected Records: ${payload.rejected_records || 0}`);
  lines.push(`  Stale Records:    ${payload.stale_records || 0}`);
  lines.push(`  Provider Errors:  ${payload.provider_errors || 0}`);

  if (payload.portfolio) {
    const p = payload.portfolio;
    lines.push(`\n[PORTFOLIO & BALANCES]`);
    if (p.alpaca_paper) {
      lines.push(`  Alpaca (Paper):   USD: $${formatHumanNumber(p.alpaca_paper.usd)} | Equity: $${formatHumanNumber(p.alpaca_paper.equity)} | Buying Power: $${formatHumanNumber(p.alpaca_paper.buying_power)}`);
    }
    if (p.polymarket) {
      lines.push(`  Polymarket:       Collateral: $${formatHumanNumber(p.polymarket.usd)} | Equity: $${formatHumanNumber(p.polymarket.equity)} (${p.polymarket.status})`);
    }
    if (p.paper_bot) {
      lines.push(`  Virtual Paper:    Balance: $${formatHumanNumber(p.paper_bot.virtual_balance)} | Open Cost: $${formatHumanNumber(p.paper_bot.open_cost)}`);
    }
    if (p.mt5) {
      if (p.mt5.connected) {
        lines.push(`  MT5 (Demo):       Balance: $${formatHumanNumber(p.mt5.balance)} | Equity: $${formatHumanNumber(p.mt5.equity)} | Free Margin: $${formatHumanNumber(p.mt5.free_margin)}`);
      } else {
        lines.push(`  MT5 (Demo):       Bridge Disconnected`);
      }
    }
    if (p.deribit) {
      const mode = p.deribit.testnet ? 'Testnet' : 'Live';
      const statusLabel = p.deribit.connected ? `${mode} Connected` : (p.deribit.status || 'Offline / Sim');
      lines.push(`  Deribit (Options): BTC: ${formatHumanNumber(p.deribit.btc_balance || 0)} | ETH: ${formatHumanNumber(p.deribit.eth_balance || 0)} | SOL: ${formatHumanNumber(p.deribit.sol_balance || 0)} (${statusLabel})`);
      if (p.deribit.greeks) {
        const g = p.deribit.greeks;
        lines.push(`    Net Greeks (${g.currency}): Δ ${g.net_delta.toFixed(2)} | Γ ${g.net_gamma.toFixed(2)} | ν $${g.net_vega.toFixed(0)} | Θ $${g.net_theta.toFixed(0)}/day | OI: ${g.open_interest}`);
      }
    }
    if (Array.isArray(p.open_positions) && p.open_positions.length > 0) {
      lines.push(`  Open Positions (${p.open_positions.length}):`);
      for (const pos of p.open_positions.slice(0, 8)) {
        const sign = (pos.unrealizedPl || 0) >= 0 ? '+' : '';
        lines.push(`    - ${pos.symbol}: ${pos.quantity} @ $${formatHumanNumber(pos.averagePrice)} (Val: $${formatHumanNumber(pos.marketValue)} | PnL: ${sign}$${formatHumanNumber(pos.unrealizedPl)})`);
      }
      if (p.open_positions.length > 8) {
        lines.push(`    ... and ${p.open_positions.length - 8} more open positions`);
      }
    } else {
      lines.push(`  Open Positions:   None`);
    }
  }

  if (payload.risk) {
    const r = payload.risk;
    lines.push(`\n[RISK & PROP FIRM GUARD]`);
    lines.push(`  Peak Equity:      $${formatHumanNumber(r.peak_equity)}`);
    lines.push(`  Current Drawdown: ${(Number(r.drawdown || 0) * 100).toFixed(2)}% (Limit: ${(Number(r.max_drawdown_limit || 0.3) * 100).toFixed(2)}%)`);
    lines.push(`  Gross Exposure:   $${formatHumanNumber(r.gross_exposure)}`);
  }

  if (payload.doctor && Array.isArray(payload.doctor.active_mocks) && payload.doctor.active_mocks.length > 0) {
    lines.push(`\n[ACTIVE MOCK FLAGS]`);
    lines.push(`  ${payload.doctor.active_mocks.join(', ')}`);
  }

  if (payload.recovery) {
    lines.push(`\n[RECOVERY]`);
    lines.push(`  ${payload.recovery}`);
  }

  if (payload.next) {
    lines.push(`\nNext Step: ${payload.next}`);
  }
  lines.push(`${line}\n`);
  return lines.join('\n');
}

function commandStatus(args: string[]) {
  const loaded = loadStatusSnapshot();
  const snapshot = loaded.snapshot;
  const report = loaded.report;
  const backend = runBackendStatus(args);
  writeJson(DEFAULT_QUALITY_REPORT, report);

  const payload = buildStatusPayload(snapshot, report, backend);
  if (hasFlag(args, '--json')) {
    printPayload(payload, args);
  } else {
    console.log(renderStatus(payload));
  }
  return 0;
}

module.exports = {
  summarizeModelCard: cockpit.summarizeModelCard,
  summarizeBacktestCard: cockpit.summarizeBacktestCard,
  summarizeStatusCard: cockpit.summarizeStatusCard,
  summarizeFeaturesCard: cockpit.summarizeFeaturesCard,
  summarizeOptionsCard: cockpit.summarizeOptionsCard,
  summarizePortfolioCard: cockpit.summarizePortfolioCard,
  mergePolymarketIntoPortfolio: cockpit.mergePolymarketIntoPortfolio,
  buildCockpitModel: cockpit.buildCockpitModel,
  quoteProviderHeaderState: cockpit.quoteProviderHeaderState,
  renderCockpit: cockpit.renderCockpit,
  cockpitInspectPayload: cockpit.cockpitInspectPayload,
  commandCockpit: cockpit.commandCockpit,
  collectMarketHealthSummary,
  detectScopedSnapshot,
  buildRecoveredSnapshotFromHistory,
  loadStatusSnapshot,
  buildStatusPayload,
  renderStatus,
  commandStatus,
};
