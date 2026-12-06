const path = require('node:path') as typeof import('node:path');
const fs = require('node:fs') as typeof import('node:fs');
const { inferStrategyTaxonomy, decorateStrategyRecord } = require('../../../../backend/research/strategies/registry.ts') as {
  inferStrategyTaxonomy: (input: Record<string, unknown>) => { family: string; lane: string; role: string };
  decorateStrategyRecord: (input: Record<string, unknown>) => {
    family: string;
    lane: string;
    role: string;
    grade: unknown;
    score: unknown;
    verdict: unknown;
    trust_state: unknown;
    last_backtest_at: unknown;
  };
};
const { DEFAULT_PERIODS } = require('../../../../backend/research/analytics/indicators/indicators.ts') as {
  DEFAULT_PERIODS: {
    returnFast: number;
    returnSlow: number;
    volatility: number;
    rsi: number;
    atr: number;
    bollinger: number;
  };
};
const { parseYamlRecursive } = require('../../../../backend/services/runtime/config_loader.ts') as {
  parseYamlRecursive: (lines: string[]) => [Record<string, unknown>, number];
};
const { normalizeSizingIntent } = require('../../../../backend/execution/risk_management/position_sizing.ts') as {
  normalizeSizingIntent: (input: Record<string, unknown>) => Record<string, unknown>;
};
const { optionValue, REPO_ROOT } = require('../../lib/utils.ts') as {
  optionValue: (args: string[], flag: string, fallback: string | null) => string | null;
  REPO_ROOT: string;
};

interface StrategyPlanOptions {
  kind?: string;
  family?: string;
  lane?: string | null;
  role?: string | null;
  model?: string;
  timeframe?: string;
  universe?: string[];
  signalThreshold?: number;
  threshold?: number;
  maxHoldingDays?: number;
  riskWeight?: number;
  indicators?: Record<string, unknown>;
  features?: {
    technical?: string[];
    relative?: string[];
    orderflow?: string[];
    custom?: string[];
  };
  indicatorPeriods?: {
    return_fast: number;
    return_slow: number;
    volatility: number;
    rsi: number;
    atr: number;
    bollinger: number;
  };
  hypothesis?: string;
  entrySignal?: string;
  exitSignal?: string;
}

interface StrategyRecord {
  path?: string;
  exists?: boolean;
  ok?: boolean;
  name?: string | null;
  kind?: string | null;
  family?: string | null;
  lane?: string | null;
  role?: string | null;
  status?: string | null;
  enabled?: boolean;
  model?: string | null;
  timeframe?: string | null;
  universe?: unknown[];
  risk?: Record<string, unknown>;
  promotion?: Record<string, unknown>;
  indicators?: Record<string, unknown>;
  indicator_periods?: Record<string, unknown>;
  features?: {
    technical: unknown[];
    relative: unknown[];
    orderflow: unknown[];
    custom: unknown[];
  };
  grade?: unknown;
  score?: unknown;
  verdict?: unknown;
  trust_state?: unknown;
  last_backtest_at?: unknown;
  issues?: string[];
}

// What: Linear-time leading/trailing underscore trimmer for strategy slugs.
// Does: Advances start/end pointers past '_' characters and returns a single slice in O(n) time.
// Why: Replaces `.replace(/^_+|_+$/g, '')`, whose global alternation triggers O(n^2) ReDoS backtracking on long underscore runs (CodeQL js/polynomial-redos).
function trimUnderscores(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '_') {
    start += 1;
  }
  while (end > start && value[end - 1] === '_') {
    end -= 1;
  }
  return value.slice(start, end);
}

function slugifyStrategyName(name: unknown): string {
  const collapsed = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  return trimUnderscores(collapsed);
}

function get_Current_Universe_Symbols(): string[] {
  const { get_Current_Universe_Symbols: getSymbols } = require('../../lib/utils.ts') as {
    get_Current_Universe_Symbols: () => string[];
  };
  return getSymbols();
}

function buildStrategyPlan(name: unknown, options: StrategyPlanOptions = {}): string {
  const strategyName = slugifyStrategyName(name);
  if (!strategyName) {
    throw new Error('strategy name is required');
  }
  const kind = String(options.kind || 'momentum').toLowerCase();
  const taxonomy = inferStrategyTaxonomy({
    name: strategyName,
    kind,
    family: options.family || kind,
    lane: options.lane || null,
    role: options.role || null,
  });
  const model = String(options.model || 'cnn_v3');
  const timeframe = String(options.timeframe || '1d').trim() || '1d';

  const universe = Array.isArray(options.universe) && options.universe.length > 0
    ? options.universe
    : get_Current_Universe_Symbols().slice(0, 5);

  const threshold = Number.isFinite(Number(options.signalThreshold))
    ? Number(options.signalThreshold)
    : (Number.isFinite(Number(options.threshold)) ? Number(options.threshold) : 0.65);
  const maxHoldingDays = Number.isFinite(Number(options.maxHoldingDays)) ? Number(options.maxHoldingDays) : 5;
  const riskWeight = Number.isFinite(Number(options.riskWeight)) ? Number(options.riskWeight) : 0.4;
  const indicators = options.indicators && typeof options.indicators === 'object'
    ? options.indicators
    : {
        return_fast: true,
        return_slow: true,
        volatility: true,
        rsi: true,
        atr: true,
        bollinger: true,
      };
  const features = options.features && typeof options.features === 'object'
    ? options.features
    : {
        technical: Object.keys(indicators).filter((key) => Boolean(indicators[key])),
        relative: [] as string[],
        orderflow: [] as string[],
        custom: [] as string[],
      };
  const indicatorPeriods = options.indicatorPeriods && typeof options.indicatorPeriods === 'object'
    ? options.indicatorPeriods
    : {
        return_fast: DEFAULT_PERIODS.returnFast,
        return_slow: DEFAULT_PERIODS.returnSlow,
        volatility: DEFAULT_PERIODS.volatility,
        rsi: DEFAULT_PERIODS.rsi,
        atr: DEFAULT_PERIODS.atr,
        bollinger: DEFAULT_PERIODS.bollinger,
      };
  const hypothesis = options.hypothesis || `Replace this with the market edge thesis for ${strategyName}.`;
  const entrySignal = options.entrySignal || 'Define the trigger conditions here.';
  const exitSignal = options.exitSignal || 'Define the exit conditions here.';

  return [
    `name: ${strategyName}`,
    `kind: ${kind}`,
    `family: ${taxonomy.family}`,
    `lane: ${taxonomy.lane}`,
    `role: ${taxonomy.role}`,
    'status: draft',
    'enabled: false',
    `model: ${model}`,
    `timeframe: ${timeframe}`,
    'sections:',
    `  hypothesis: ${JSON.stringify(hypothesis)}`,
    '  universe:',
    ...universe.map((symbol) => `    - ${JSON.stringify(symbol)}`),
    '  signals:',
    `    entry: ${JSON.stringify(entrySignal)}`,
    `    exit: ${JSON.stringify(exitSignal)}`,
    '  data:',
    '    required_sources:',
    '      - price_volume',
    '      - sentiment',
    '    validation: strict',
    '  features:',
    '    technical:',
    ...((features.technical || []).map((item) => `      - ${JSON.stringify(item)}`)),
    '    relative:',
    ...((features.relative || []).map((item) => `      - ${JSON.stringify(item)}`)),
    '    orderflow:',
    ...((features.orderflow || []).map((item) => `      - ${JSON.stringify(item)}`)),
    '    custom:',
    ...((features.custom || []).map((item) => `      - ${JSON.stringify(item)}`)),
    '  indicators:',
    `    return_fast: ${Boolean(indicators.return_fast)}`,
    `    return_slow: ${Boolean(indicators.return_slow)}`,
    `    volatility: ${Boolean(indicators.volatility)}`,
    `    rsi: ${Boolean(indicators.rsi)}`,
    `    atr: ${Boolean(indicators.atr)}`,
    `    bollinger: ${Boolean(indicators.bollinger)}`,
    '  indicator_periods:',
    `    return_fast: ${indicatorPeriods.return_fast}`,
    `    return_slow: ${indicatorPeriods.return_slow}`,
    `    volatility: ${indicatorPeriods.volatility}`,
    `    rsi: ${indicatorPeriods.rsi}`,
    `    atr: ${indicatorPeriods.atr}`,
    `    bollinger: ${indicatorPeriods.bollinger}`,
    '  risk:',
    `    signal_threshold: ${threshold}`,
    `    max_holding_days: ${maxHoldingDays}`,
    `    risk_weight: ${riskWeight}`,
    '    fail_closed: true',
    '  promotion:',
    '    require_backtest: true',
    '    require_walk_forward: true',
    '    require_paper_trade: true',
    '    review_required: true',
    '  notes: []',
    '',
  ].join('\n');
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function asObj(v: unknown): Record<string, unknown> {
  return (v && typeof v === 'object' && !Array.isArray(v)) ? (v as Record<string, unknown>) : {};
}

function parseStrategyYaml(text: string): StrategyRecord {
  const lines = text.split(/\r?\n/);
  const [yaml] = parseYamlRecursive(lines);
  const sec = (yaml.sections && typeof yaml.sections === 'object') ? (yaml.sections as Record<string, unknown>) : yaml;
  // What is it? Fail-closed JSON validation for inline rules_json in strategy YAML.
  // What does it do? Parses sec.rules_json when provided as a string so malformed JSON throws SyntaxError immediately.
  // Why is it needed? Without eager validation, malformed rules_json is silently ignored at parse time and breaks downstream strategy execution.
  if (typeof sec.rules_json === 'string') {
    JSON.parse(sec.rules_json);
  }
  const rawFeatures = asObj(sec.features);

  return {
    name:              (yaml.name as string) || null,
    kind:              (yaml.kind as string) || null,
    family:            (yaml.family as string) || null,
    lane:              (yaml.lane as string) || null,
    role:              (yaml.role as string) || null,
    status:            (yaml.status as string) || null,
    enabled:           yaml.enabled === true || yaml.enabled === 'true',
    model:             (yaml.model as string) || null,
    timeframe:         (yaml.timeframe as string) || null,
    universe:          asArray(sec.universe),
    risk:              asObj(sec.risk),
    promotion:         asObj(sec.promotion),
    indicators:        asObj(sec.indicators),
    indicator_periods: asObj(sec.indicator_periods),
    features: {
      technical: asArray(rawFeatures.technical),
      relative:  asArray(rawFeatures.relative),
      orderflow: asArray(rawFeatures.orderflow),
      custom:    asArray(rawFeatures.custom),
    },
  };
}

function strategySectionPresent(text: string, section: string): boolean {
  if (section === 'notes') return /^(?:notes|  notes):/m.test(text);
  return new RegExp(`^  ${section}:`, 'm').test(text);
}

function inspectStrategyFile(filePath: string, options: { repoRoot?: string } = {}): StrategyRecord {
  const repoRoot = options.repoRoot || REPO_ROOT;
  let absolutePath = path.isAbsolute(filePath) ? filePath : path.join(repoRoot, filePath);
  let resolvedFilePath = filePath;
  let exists = fs.existsSync(absolutePath);

  if (!exists && !path.isAbsolute(filePath)) {
    const raw = String(filePath).trim();
    const subdirs = [
      'curated', 'automated', 'fixtures',
      'trad/curated', 'trad/automated',
      'options/curated', 'options/automated',
      'polymarket/curated', 'polymarket/automated',
    ];
    for (const sub of subdirs) {
      const candidateRel = path.join('configs', 'strategies', sub, path.basename(raw)).replace(/\\/g, '/');
      const candidateAbs = path.join(repoRoot, candidateRel);
      if (fs.existsSync(candidateAbs)) {
        absolutePath = candidateAbs;
        resolvedFilePath = candidateRel;
        exists = true;
        break;
      }
    }
  }

  if (!exists) {
    return {
      path: filePath,
      exists: false,
      ok: false,
      issues: ['missing_file'],
    };
  }

  const text = fs.readFileSync(absolutePath, 'utf8');
  let yaml: StrategyRecord;
  try {
    yaml = parseStrategyYaml(text);
  } catch (err: unknown) {
    // What: Structured validation fallback for malformed strategy YAML files.
    // Does: Catches parseStrategyYaml errors (e.g. invalid inline rules_json) and returns an invalid StrategyRecord instead of throwing.
    // Why: Ensures CLI validation and automation discovery report structured issues without crashing the process.
    return {
      path: resolvedFilePath,
      exists: true,
      ok: false,
      name: null,
      kind: null,
      family: null,
      lane: null,
      role: null,
      status: null,
      enabled: false,
      model: null,
      timeframe: null,
      universe: [],
      risk: {},
      promotion: {},
      features: { technical: [], relative: [], orderflow: [], custom: [] },
      indicators: {},
      indicator_periods: {},
      issues: [`invalid_strategy_yaml:${err instanceof Error ? err.message : String(err)}`],
    };
  }
  const requiredTop = ['name', 'kind', 'status', 'enabled', 'model'];
  const requiredSections = ['hypothesis', 'universe', 'signals', 'data', 'risk', 'promotion', 'notes'];
  const issues: string[] = [];
  for (const key of requiredTop) {
    if (!new RegExp(`^${key}:`, 'm').test(text)) issues.push(`missing_${key}`);
  }
  for (const sec of requiredSections) {
    if (!strategySectionPresent(text, sec)) issues.push(`missing_section_${sec}`);
  }
  if (yaml.family === 'single_asset' || yaml.family === 'cross_asset') {
    issues.push(`invalid_family_taxonomy:${yaml.family}_is_a_lane_not_a_family`);
  }
  const taxonomy = inferStrategyTaxonomy({ ...yaml, path: resolvedFilePath });
  const gradeRecord = decorateStrategyRecord({
    path: resolvedFilePath,
    name: yaml.name,
    family: yaml.family || taxonomy.family,
    lane: yaml.lane || taxonomy.lane,
    role: yaml.role || taxonomy.role,
  });

  return {
    path: resolvedFilePath,
    exists: true,
    ok: issues.length === 0,
    name: yaml.name ?? null,
    kind: yaml.kind ?? null,
    family: gradeRecord.family,
    lane: gradeRecord.lane,
    role: gradeRecord.role,
    status: yaml.status ?? null,
    enabled: yaml.enabled === true,
    model: yaml.model ?? null,
    timeframe: yaml.timeframe ?? null,
    universe: yaml.universe ?? [],
    risk: yaml.risk ?? {},
    promotion: yaml.promotion ?? {},
    features: yaml.features ?? { technical: [], relative: [], orderflow: [], custom: [] },
    indicators: yaml.indicators ?? {},
    indicator_periods: yaml.indicator_periods ?? {},
    grade: gradeRecord.grade,
    score: gradeRecord.score,
    verdict: gradeRecord.verdict,
    trust_state: gradeRecord.trust_state,
    last_backtest_at: gradeRecord.last_backtest_at,
    issues,
  };
}

// What: Live-eligibility gate for automated strategy selection.
// How: Rejects disabled strategies, fixture paths/roles, non-promoted statuses (e.g. draft), and promotion flags that disable backtest/walk-forward.
// Why: Prevents unpromoted drafts or test fixtures (such as paper_dca_test.yaml) from ever entering live execution even if trust reports pass.
function isLiveEligibleStrategy(strategy: StrategyRecord | null | undefined): { eligible: boolean; reason: string | null } {
  if (!strategy || strategy.enabled !== true) {
    return { eligible: false, reason: 'disabled' };
  }
  const normalizedPath = String(strategy.path || '').replace(/\\/g, '/');
  if (
    normalizedPath.startsWith('configs/strategies/fixtures/') ||
    normalizedPath.includes('/fixtures/') ||
    String(strategy.role || '').trim().toLowerCase() === 'fixture'
  ) {
    return { eligible: false, reason: 'fixture_excluded' };
  }
  const status = String(strategy.status || '').trim().toLowerCase();
  if (status !== 'promoted' && status !== 'live') {
    return { eligible: false, reason: `status=${status || 'unknown'}` };
  }
  const promo = strategy.promotion;
  if (!promo || typeof promo !== 'object' || Array.isArray(promo)) {
    return { eligible: false, reason: 'promotion_metadata_invalid' };
  }
  if (promo.require_backtest !== true || promo.require_walk_forward !== true) {
    return { eligible: false, reason: 'promotion_requirements_unmet' };
  }
  return { eligible: true, reason: null };
}

// What: Automation strategy selector for paper and live execution passes.
// How: Retains all enabled strategies in paper/dry-run mode, and filters through isLiveEligibleStrategy when isLive is true.
// Why: Keeps paper fixture discovery intact while enforcing fail-closed promotion and fixture exclusion on live runs.
function selectAutomationStrategies(
  strategies: StrategyRecord[],
  { isLive = false, onSkip = null }: {
    isLive?: boolean;
    onSkip?: ((strategy: StrategyRecord, reason: string | null) => void) | null;
  } = {},
): StrategyRecord[] {
  const enabled = (Array.isArray(strategies) ? strategies : []).filter((s) => s && s.enabled === true);
  if (!isLive) {
    return enabled;
  }
  const selected: StrategyRecord[] = [];
  for (const strategy of enabled) {
    const check = isLiveEligibleStrategy(strategy);
    if (check.eligible) {
      selected.push(strategy);
    } else if (typeof onSkip === 'function') {
      onSkip(strategy, check.reason);
    }
  }
  return selected;
}

function buildAutomationTrustDecision(
  report: {
    data_quality_ok?: boolean;
    data_quality_summary?: { ok?: boolean };
    trust_assessment?: {
      score?: number;
      verdict?: string;
      oos_alpha_vs_buy_hold?: number;
    };
  } | null | undefined,
  minTrustScore: number,
  isLive: boolean,
): { allowed: boolean; reason: string | null; trust: Record<string, unknown> } {
  const trust = (report?.trust_assessment || {}) as {
    score?: number;
    verdict?: string;
    oos_alpha_vs_buy_hold?: number;
  };
  if (!isLive) {
    return { allowed: true, reason: null, trust };
  }

  const score = typeof trust.score === 'number' && Number.isFinite(trust.score) ? trust.score : 0;
  const verdict = String(trust.verdict || 'unknown');
  const alpha = typeof trust.oos_alpha_vs_buy_hold === 'number' && Number.isFinite(trust.oos_alpha_vs_buy_hold)
    ? trust.oos_alpha_vs_buy_hold
    : null;
  const reasons: string[] = [];

  if (report?.data_quality_ok !== true || report?.data_quality_summary?.ok === false) {
    reasons.push('data quality is not verified');
  }
  if (verdict !== 'researchable') reasons.push(`verdict=${verdict}`);
  if (score < minTrustScore) reasons.push(`score=${score}/100 < ${minTrustScore}`);
  if (alpha == null) reasons.push('missing oos alpha');
  else if (alpha <= 0) reasons.push(`oos alpha=${(alpha * 100).toFixed(2)}%`);

  return {
    allowed: reasons.length === 0,
    reason: reasons.length ? reasons.join(', ') : null,
    trust,
  };
}

function resolveInstrumentQuantityStep(symbol: unknown, allowFractional = false): number {
  if (!allowFractional) return 1;
  const sym = String(symbol || '').toUpperCase();
  const isCrypto = /^(BTC|ETH|SOL|DOGE|XRP|ADA|AVAX|LINK|LTC|BCH|UNI|AAVE|SHIB|PEPE|SUI|DOT|TRX|NEAR|POL|MATIC)(USDT|USDC|USD)$/.test(sym) || sym.includes('/');
  return isCrypto ? 0.0001 : 0.001;
}

function classifyInstrument(symbol: unknown, allowFractional = false): {
  assetClass: string;
  unitsPerLot: number;
  quantityStep: number;
} {
  const sym = String(symbol || '').trim().toUpperCase();
  const isCrypto = /^(BTC|ETH|SOL|DOGE|XRP|ADA|AVAX|LINK|LTC|BCH|UNI|AAVE|SHIB|PEPE|SUI|DOT|TRX|NEAR|POL|MATIC)(USDT|USDC|USD)$/.test(sym) || sym.includes('/');
  if (isCrypto) {
    return {
      assetClass: 'crypto',
      unitsPerLot: 1,
      quantityStep: resolveInstrumentQuantityStep(symbol, allowFractional),
    };
  }
  if (/^(XAUUSD|XAGUSD|XAU|XAG)$/.test(sym)) {
    return {
      assetClass: 'commodities',
      unitsPerLot: 100,
      quantityStep: 0.01,
    };
  }
  if (/^(US500|US30|NAS100|SPX|NDX|DJI)$/.test(sym)) {
    return {
      assetClass: 'indices',
      unitsPerLot: 1,
      quantityStep: 1,
    };
  }
  if (/^[A-Z]{6}$/.test(sym)) {
    return {
      assetClass: 'fx',
      unitsPerLot: 100000,
      quantityStep: 0.01,
    };
  }
  return {
    assetClass: 'equities',
    unitsPerLot: 1,
    quantityStep: resolveInstrumentQuantityStep(symbol, allowFractional),
  };
}

function buildStrategySizingDecision({
  symbol,
  allocationUsd,
  referencePrice,
  allowFractional = false,
  quantityStep = null,
}: {
  symbol: string;
  allocationUsd: number;
  referencePrice: number;
  allowFractional?: boolean;
  quantityStep?: number | null;
}): Record<string, unknown> {
  const profile = classifyInstrument(symbol, allowFractional);
  const step = quantityStep !== null && quantityStep > 0
    ? quantityStep
    : profile.quantityStep;

  return normalizeSizingIntent({
    intent: { mode: 'notional', value: allocationUsd, currency: 'USD' },
    instrument: {
      instrumentId: symbol,
      assetClass: profile.assetClass,
      quoteCurrency: 'USD',
      quantityStep: step,
      contractMultiplier: 1,
      unitsPerLot: profile.unitsPerLot,
      metadataSource: step === 1 ? 'legacy_strategy_whole_unit_contract' : 'fractional_unit_contract',
    },
    referencePrice,
  });
}

function resolveStrategyTimeframe(strategy: { timeframe?: unknown } | null | undefined, args: string[]): string {
  const fromStrategy = String(strategy?.timeframe || '').trim();
  if (fromStrategy) return fromStrategy;
  const fromArgs = String(optionValue(args, '--timeframe', '1d') || '').trim();
  return fromArgs || '1d';
}

module.exports = {
  slugifyStrategyName,
  get_Current_Universe_Symbols,
  buildStrategyPlan,
  parseStrategyYaml,
  strategySectionPresent,
  inspectStrategyFile,
  isLiveEligibleStrategy,
  selectAutomationStrategies,
  buildAutomationTrustDecision,
  buildStrategySizingDecision,
  classifyInstrument,
  resolveStrategyTimeframe,
};
