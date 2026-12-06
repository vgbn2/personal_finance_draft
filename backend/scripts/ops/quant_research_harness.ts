#!/usr/bin/env node
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

interface CandidateSpec {
  id?: string;
  name?: string;
  archetype?: string;
  timeframe?: string;
  spec?: Record<string, unknown>;
  evaluation?: StrategyEvaluation;
  checksum?: string;
  family?: string;
  universe?: string[];
  [key: string]: unknown;
}

interface StrategyEvaluation {
  trades?: number;
  trade_count?: number;
  sharpe_ratio?: number;
  max_drawdown?: number;
  win_rate?: number;
}

const {
  computeSpecChecksum,
  discoverAllMarketSymbols,
  evaluateStrategy,
  formatStrategyName,
  generateAiCandidateSpec,
  generateCandidateSpec,
  resolveUniverse,
  stageCandidate,
} = require(path.join(REPO_ROOT, 'backend', 'research', 'strategies', 'interval_discovery.ts')) as {
  computeSpecChecksum: (spec: CandidateSpec) => string;
  discoverAllMarketSymbols: () => string[];
  evaluateStrategy: (
    spec: CandidateSpec,
    opts: {
      from?: string;
      to?: string;
      engine?: 'cpp_native' | 'cpp_frame';
      allMarkets?: boolean;
      universe?: string | readonly string[];
    },
  ) => Promise<StrategyEvaluation>;
  formatStrategyName: (opts: { prefix?: string; family?: string; signal_core?: string; timeframe?: string }) => string;
  generateAiCandidateSpec: (opts: {
    family?: string;
    allMarkets?: boolean;
    universe?: string | readonly string[];
  }) => Promise<CandidateSpec | null>;
  generateCandidateSpec: (opts: {
    archetype?: string;
    family?: string;
    allMarkets?: boolean;
    universe?: string | readonly string[];
    from?: string;
    to?: string;
  }) => CandidateSpec;
  resolveUniverse: (universeOpt: string | readonly string[] | null | undefined, defaultUniverse?: readonly string[]) => string[];
  stageCandidate: (
    candidate: { spec: CandidateSpec; evaluation: StrategyEvaluation },
    opts?: {
      minTrades?: number;
      minSharpe?: number;
      maxDrawdown?: number;
      minWinRate?: number;
      candidatesDir?: string;
      yamlDir?: string;
    },
  ) => { staged: boolean; yaml_path?: string | null; path?: string };
};

const DEFAULT_GATES = Object.freeze({
  minTrades: 30,
  minSharpe: 1.0,
  maxDrawdown: 0.15,
  minWinRate: 0.4,
});

interface GateThresholds {
  minTrades: number;
  minSharpe: number;
  maxDrawdown: number;
  minWinRate: number;
}

interface HarnessOptions {
  cycles: number;
  archetype: string | null;
  family: string | null;
  allMarkets: boolean;
  universe: string | null;
  from: string | null;
  to: string | null;
  dryRun: boolean;
  json: boolean;
  quiet: boolean;
  help: boolean;
  ledgerPath: string;
  candidatesDir: string;
  yamlDir: string;
  rationale: string | null;
  engine: 'cpp_native' | 'cpp_frame';
  noAi: boolean;
  gates: GateThresholds;
}

interface GateVerdict {
  trades: number;
  sharpe: number;
  maxDd: number;
  winRate: number;
  failed: string[];
  status: 'PASS' | 'REJECT';
}

interface HarnessRecord {
  recorded_at: string;
  timestamp: string;
  cycle: number;
  checksum: string;
  strategy_name: string;
  name: string;
  archetype: string;
  family: string;
  timeframe: string;
  universe: string[];
  trades: number;
  sharpe_ratio: number;
  sharpe: number;
  max_drawdown: number;
  max_dd: number;
  win_rate: number;
  status: 'PASS' | 'REJECT';
  failed_gates: string[];
  yaml_path: string | null;
  tokens_used: number | null;
  model: string | null;
  rationale: string;
}

function printUsage(): void {
  console.log(`
Sovereign Deterministic Anti-Cheat Quant Research Harness

Usage:
  node backend/scripts/ops/quant_research_harness.ts [options]

Options:
  --cycles <N>          Number of research cycles to execute (default: 1).
  --once                Execute exactly one cycle and exit.
  --archetype <name>    Target specific archetype (e.g. bollinger_mean_reversion, pead_earnings_drift).
  --family <name>       Target strategy family (e.g. momentum, mean_reversion, volatility).
  --universe <symbols>  Comma-separated symbols or category (aliases: --asset-class, --category).
  --all-markets         Test candidate against all discovered markets.
  --from <date>         Start date filter (dd/mm/yy or ISO).
  --to <date>           End date filter (dd/mm/yy or ISO).
  --engine <name>       Engine: cpp_native (default) or cpp_frame.
  --min-sharpe <N>      Sharpe floor (default: 1.00).
  --max-drawdown <N>    Drawdown ceiling (default: 0.15).
  --min-trades <N>      Trades floor (default: 30).
  --min-win-rate <N>    Win rate floor (default: 0.40).
  --no-ai               Use deterministic algorithmic generation instead of AI synthesizer.
  --rationale <text>    Documented economic hypothesis / market inefficiency note.
  --dry-run             Probe ledger and simulate gates without disk mutation.
  --json                Emit structured JSON summary.
  --quiet               Suppress stdout summary output.
  --help, -h            Show this guide.
`);
}

function parseFiniteFlag(raw: string | undefined, name: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric gate flag ${name}: ${String(raw)}`);
  }
  return value;
}

function parseArgs(argv: string[]): HarnessOptions {
  const opts: HarnessOptions = {
    cycles: 1,
    archetype: null,
    family: null,
    allMarkets: false,
    universe: null,
    from: null,
    to: null,
    dryRun: false,
    json: false,
    quiet: false,
    help: false,
    ledgerPath: process.env.SOVEREIGN_RESEARCH_LEDGER_PATH || path.join(REPO_ROOT, 'workspace', 'RESEARCH_LEDGER.jsonl'),
    candidatesDir: path.join(REPO_ROOT, 'storage', 'data', 'strategies', 'candidates'),
    yamlDir: path.join(REPO_ROOT, 'configs', 'strategies', 'automated'),
    rationale: null,
    engine: 'cpp_native',
    noAi: false,
    gates: { ...DEFAULT_GATES },
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') opts.cycles = 1;
    else if (arg === '--cycles' && argv[i + 1]) opts.cycles = Math.max(1, Number(argv[++i]) || 1);
    else if (arg === '--archetype' && argv[i + 1]) opts.archetype = argv[++i] ?? null;
    else if (arg === '--family' && argv[i + 1]) {
      opts.family = argv[++i] ?? null;
      if (!opts.archetype) opts.archetype = opts.family;
    }
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--all-markets') opts.allMarkets = true;
    else if ((arg === '--universe' || arg === '--asset-class' || arg === '--category') && argv[i + 1]) opts.universe = argv[++i] ?? null;
    else if (arg === '--from' && argv[i + 1]) opts.from = argv[++i] ?? null;
    else if (arg === '--to' && argv[i + 1]) opts.to = argv[++i] ?? null;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--no-ai') opts.noAi = true;
    else if (arg === '--engine') {
      const mode = argv[++i];
      if (mode !== 'cpp_native' && mode !== 'cpp_frame') {
        throw new Error(`Unsupported engine mode '${String(mode)}' (supported: cpp_native, cpp_frame)`);
      }
      opts.engine = mode;
    }
    else if (arg === '--ledger' && argv[i + 1]) opts.ledgerPath = path.resolve(argv[++i]!);
    else if (arg === '--candidates-dir' && argv[i + 1]) opts.candidatesDir = path.resolve(argv[++i]!);
    else if (arg === '--yaml-dir' && argv[i + 1]) opts.yamlDir = path.resolve(argv[++i]!);
    else if (arg === '--rationale' && argv[i + 1]) opts.rationale = argv[++i] ?? null;
    else if (arg === '--min-trades' && argv[i + 1]) opts.gates.minTrades = parseFiniteFlag(argv[++i], '--min-trades');
    else if (arg === '--min-sharpe' && argv[i + 1]) opts.gates.minSharpe = parseFiniteFlag(argv[++i], '--min-sharpe');
    else if (arg === '--max-drawdown' && argv[i + 1]) opts.gates.maxDrawdown = parseFiniteFlag(argv[++i], '--max-drawdown');
    else if (arg === '--min-win-rate' && argv[i + 1]) opts.gates.minWinRate = parseFiniteFlag(argv[++i], '--min-win-rate');
  }
  return opts;
}

// What: Fail-closed anti-cheat gate and spec-checksum evaluator for research candidates.
// How: Rejects non-finite metrics, threshold violations, and spec.checksum mismatches against computeSpecChecksum(spec).
// Why: Prevents NaN/Infinity metrics or tampered candidate specs from passing research gates into staged configs or ledger.
function evaluateGates(
  evaluation: StrategyEvaluation,
  gates: GateThresholds = DEFAULT_GATES,
  spec: CandidateSpec | null = null,
): GateVerdict {
  const rawTrades = evaluation.trades ?? evaluation.trade_count;
  const trades = rawTrades === undefined ? NaN : Number(rawTrades);
  const sharpe = evaluation.sharpe_ratio === undefined ? NaN : Number(evaluation.sharpe_ratio);
  const maxDd = evaluation.max_drawdown === undefined ? NaN : Number(evaluation.max_drawdown);
  const winRate = evaluation.win_rate === undefined ? NaN : Number(evaluation.win_rate);
  const failed: string[] = [];
  if (!Number.isFinite(trades) || trades < gates.minTrades) failed.push(`trades (${trades}) < ${gates.minTrades}`);
  if (!Number.isFinite(sharpe) || sharpe < gates.minSharpe) failed.push(`sharpe (${Number.isFinite(sharpe) ? sharpe.toFixed(2) : String(sharpe)}) < ${gates.minSharpe.toFixed(2)}`);
  if (!Number.isFinite(maxDd) || maxDd > gates.maxDrawdown) failed.push(`max_dd (${Number.isFinite(maxDd) ? `${(maxDd * 100).toFixed(1)}%` : String(maxDd)}) > ${(gates.maxDrawdown * 100).toFixed(0)}%`);
  if (!Number.isFinite(winRate) || winRate < gates.minWinRate) failed.push(`win_rate (${Number.isFinite(winRate) ? `${(winRate * 100).toFixed(1)}%` : String(winRate)}) < ${(gates.minWinRate * 100).toFixed(0)}%`);
  if (spec && typeof spec.checksum === 'string' && spec.checksum.length > 0) {
    const expectedChecksum = computeSpecChecksum(spec);
    if (spec.checksum !== expectedChecksum) {
      failed.push(`checksum_mismatch: got ${spec.checksum.slice(0, 8)}, expected ${expectedChecksum.slice(0, 8)}`);
    }
  }
  return {
    trades: Number.isFinite(trades) ? trades : 0,
    sharpe: Number.isFinite(sharpe) ? sharpe : 0,
    maxDd: Number.isFinite(maxDd) ? maxDd : 1,
    winRate: Number.isFinite(winRate) ? winRate : 0,
    failed,
    status: failed.length === 0 ? 'PASS' : 'REJECT',
  };
}

/*
 * What: Targeted cleanup for rejected candidate artifacts.
 * Does: Removes any stale YAML matching the rejected candidate's checksum/autoName and marks its candidate JSON rejected_candidate.
 * Why: Ensures PASS->REJECT transitions under stricter gates leave no stale published YAML while keeping unrelated candidates untouched.
 */
function purgeRejectedCandidateArtifacts(
  yamlDir: string,
  candidatesDir: string,
  checksum: string,
  spec: CandidateSpec,
  failedGates: string[],
): void {
  const signalCore = String(spec.signal_core || spec.archetype || 'signal');
  const autoName = formatStrategyName({
    prefix: 'auto',
    ...(typeof spec.family === 'string' ? { family: spec.family } : {}),
    signal_core: signalCore,
    ...(typeof spec.timeframe === 'string' ? { timeframe: spec.timeframe } : {}),
  });
  const candidateJsonPath = path.join(candidatesDir, `${checksum}.json`);
  const yamlTargets = new Set<string>([path.join(yamlDir, `${autoName}.yaml`)]);

  if (fs.existsSync(candidateJsonPath)) {
    try {
      const candData = JSON.parse(fs.readFileSync(candidateJsonPath, 'utf8')) as Record<string, unknown>;
      if (typeof candData.yaml_path === 'string' && candData.yaml_path.length > 0) {
        const resolved = path.resolve(candData.yaml_path);
        if (resolved.startsWith(path.resolve(yamlDir) + path.sep)) {
          yamlTargets.add(resolved);
        }
      }
      candData.status = 'rejected_candidate';
      candData.failed_gates = failedGates;
      candData.yaml_path = null;
      fs.writeFileSync(candidateJsonPath, JSON.stringify(candData, null, 2), 'utf8');
    } catch {
      // Preserve fail-closed behavior even if candidate JSON is corrupt
    }
  }

  for (const target of yamlTargets) {
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  }
}

/*
 * What: Append-only JSONL ledger writer with line-tail verification.
 * Does: Appends one serialized evaluation record and verifies the last line matches without rewriting prior records.
 * Why: Prevents silent truncation or multi-megabyte full-file rewrites on 27k+ record ledgers.
 */
function appendLedgerRecord(ledgerPath: string, record: HarnessRecord): void {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const line = JSON.stringify(record);
  fs.appendFileSync(ledgerPath, `${line}\n`, 'utf8');
  const fd = fs.openSync(ledgerPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const bytes = Buffer.byteLength(`${line}\n`, 'utf8');
    const buf = Buffer.alloc(bytes);
    fs.readSync(fd, buf, 0, bytes, Math.max(0, stat.size - bytes));
    assert.equal(buf.toString('utf8').trimEnd(), line, 'Appended ledger tail mismatch');
  } finally {
    fs.closeSync(fd);
  }
}

/*
 * What: Shared candidate evaluation, anti-cheat gating, staging, and ledger recording pipeline.
 * Does: Evaluates a CandidateSpec with resolved universe/engine options, enforces gates, mutates disk only when !dryRun, and returns the HarnessRecord.
 * Why: Keeps CLI harness cycles and MCP explore_strategy invocations on one identical anti-cheat evaluation path without duplicating logic.
 */
async function executeAndRecordCycle(
  spec: CandidateSpec,
  opts: HarnessOptions,
  cycleIndex: number,
  resolvedUniverse: string[] | null,
): Promise<{ record: HarnessRecord; evaluation: StrategyEvaluation; verdict: GateVerdict }> {
  const checksum = computeSpecChecksum(spec);
  if (!spec.checksum) {
    spec.checksum = checksum;
  }
  const evaluation = await evaluateStrategy(spec, {
    ...(opts.from ? { from: opts.from } : {}),
    ...(opts.to ? { to: opts.to } : {}),
    engine: opts.engine,
    allMarkets: opts.allMarkets,
    ...(resolvedUniverse ? { universe: resolvedUniverse } : {}),
  });
  const verdict = evaluateGates(evaluation, opts.gates, spec);
  let yamlPath: string | null = null;
  if (verdict.status === 'PASS' && !opts.dryRun) {
    const staged = stageCandidate({ spec, evaluation }, {
      minTrades: opts.gates.minTrades,
      minSharpe: opts.gates.minSharpe,
      maxDrawdown: opts.gates.maxDrawdown,
      minWinRate: opts.gates.minWinRate,
      candidatesDir: opts.candidatesDir,
      yamlDir: opts.yamlDir,
    });
    if (staged.staged && staged.yaml_path) {
      yamlPath = path.relative(REPO_ROOT, staged.yaml_path).replace(/\\/g, '/');
    }
  } else if (verdict.status === 'REJECT' && !opts.dryRun) {
    purgeRejectedCandidateArtifacts(opts.yamlDir, opts.candidatesDir, checksum, spec, verdict.failed);
  }
  const nowIso = new Date().toISOString();
  const strategyName = spec.name || spec.id || checksum;
  const archetype = spec.archetype || opts.archetype || 'dynamic';
  const timeframe = spec.timeframe || '1h';
  const record: HarnessRecord = {
    recorded_at: nowIso,
    timestamp: nowIso,
    cycle: cycleIndex,
    checksum,
    strategy_name: strategyName,
    name: strategyName,
    archetype,
    family: String(spec.family || opts.family || 'unknown'),
    timeframe,
    universe: Array.isArray(spec.universe) ? spec.universe.map(String) : [],
    trades: verdict.trades,
    sharpe_ratio: verdict.sharpe,
    sharpe: Number(verdict.sharpe.toFixed(4)),
    max_drawdown: verdict.maxDd,
    max_dd: Number(verdict.maxDd.toFixed(4)),
    win_rate: verdict.winRate,
    status: verdict.status,
    failed_gates: verdict.failed,
    yaml_path: yamlPath,
    tokens_used: null,
    model: typeof spec.model === 'string' ? spec.model : null,
    rationale: opts.rationale || (typeof spec.hypothesis === 'string' ? spec.hypothesis : '') || `Empirical verification for ${archetype} on ${timeframe}`,
  };
  if (!opts.dryRun) appendLedgerRecord(opts.ledgerPath, record);
  return { record, evaluation, verdict };
}

async function runHarness(argv: string[] = process.argv.slice(2)): Promise<HarnessRecord[]> {
  const opts = parseArgs(argv);
  if (opts.help) {
    printUsage();
    return [];
  }
  const resolvedUniverse = opts.allMarkets
    ? discoverAllMarketSymbols()
    : (opts.universe ? resolveUniverse(opts.universe) : null);
  const records: HarnessRecord[] = [];
  for (let i = 0; i < opts.cycles; i++) {
    let spec: CandidateSpec | null = null;
    if (!opts.noAi && !opts.archetype) {
      try {
        spec = await generateAiCandidateSpec({
          ...(opts.family ? { family: opts.family } : {}),
          allMarkets: opts.allMarkets,
          ...(resolvedUniverse ? { universe: resolvedUniverse } : {}),
        });
      } catch {
        spec = null;
      }
    }
    if (!spec) {
      spec = generateCandidateSpec({
        ...(opts.archetype ? { archetype: opts.archetype } : {}),
        ...(opts.family ? { family: opts.family } : {}),
        allMarkets: opts.allMarkets,
        ...(resolvedUniverse ? { universe: resolvedUniverse } : {}),
        ...(opts.from ? { from: opts.from } : {}),
        ...(opts.to ? { to: opts.to } : {}),
      });
    }
    const { record } = await executeAndRecordCycle(spec, opts, i + 1, resolvedUniverse);
    records.push(record);
  }
  if (!opts.quiet) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, dry_run: opts.dryRun, cycles: opts.cycles, records }));
    } else {
      for (const r of records) {
        console.log(`[${r.status}] ${r.strategy_name} (${r.archetype}) | Sharpe: ${r.sharpe_ratio.toFixed(2)} | DD: ${(r.max_drawdown * 100).toFixed(1)}% | Trades: ${r.trades}`);
      }
    }
  }
  return records;
}

/*
 * What: Programmatic MCP entrypoint to evaluate and optionally stage an agent-supplied strategy specification.
 * Does: Normalizes flat MCP risk fields into CandidateSpec.risk, computes its checksum, and runs executeAndRecordCycle.
 * Why: Replaces the unimplemented auto_strategy_explorer stub in backend/mcp/tools/strategy_explorer.ts with the real TypeScript harness.
 */
async function evaluateAndRegisterSpec(
  customSpec: Record<string, unknown>,
  options: { save_yaml?: boolean; ledgerPath?: string; candidatesDir?: string; yamlDir?: string } = {},
): Promise<Record<string, unknown>> {
  const opts = parseArgs(['--once', '--quiet', ...(options.save_yaml === false ? ['--dry-run'] : [])]);
  if (options.ledgerPath) opts.ledgerPath = path.resolve(options.ledgerPath);
  if (options.candidatesDir) opts.candidatesDir = path.resolve(options.candidatesDir);
  if (options.yamlDir) opts.yamlDir = path.resolve(options.yamlDir);

  const universeList = Array.isArray(customSpec.universe)
    ? customSpec.universe.map(String)
    : resolveUniverse(typeof customSpec.universe === 'string' ? customSpec.universe : null);
  const spec: CandidateSpec = {
    ...customSpec,
    archetype: String(customSpec.archetype || customSpec.family || 'momentum'),
    family: String(customSpec.family || 'momentum'),
    timeframe: String(customSpec.timeframe || '1h'),
    universe: universeList,
    risk: {
      signal_threshold: Number(customSpec.threshold ?? 0.6),
      max_holding_days: Number(customSpec.max_holding_days ?? 5),
      risk_weight: Number(customSpec.risk_weight ?? 0.1),
    },
  };
  const { record, evaluation, verdict } = await executeAndRecordCycle(spec, opts, 1, universeList);
  return {
    ok: true,
    status: verdict.status,
    strategy_name: record.strategy_name,
    checksum: record.checksum,
    yaml_path: record.yaml_path,
    failed_gates: verdict.failed,
    metrics: evaluation,
    record,
  };
}

async function runExplorationCycle(
  options: { save_yaml?: boolean; family?: string; universe?: string[]; ledgerPath?: string; candidatesDir?: string; yamlDir?: string } = {},
): Promise<Record<string, unknown>> {
  const argv = ['--once', '--quiet'];
  if (options.save_yaml === false) argv.push('--dry-run');
  if (options.family) argv.push('--family', options.family);
  if (Array.isArray(options.universe) && options.universe.length > 0) argv.push('--universe', options.universe.join(','));
  if (options.ledgerPath) argv.push('--ledger', options.ledgerPath);
  if (options.candidatesDir) argv.push('--candidates-dir', options.candidatesDir);
  if (options.yamlDir) argv.push('--yaml-dir', options.yamlDir);
  const records = await runHarness(argv);
  const record = records[0] ?? null;
  return {
    ok: Boolean(record),
    status: record?.status ?? 'REJECT',
    strategy_name: record?.strategy_name ?? null,
    checksum: record?.checksum ?? null,
    yaml_path: record?.yaml_path ?? null,
    failed_gates: record?.failed_gates ?? [],
    record,
  };
}

if (require.main === module) {
  runHarness().catch((err: unknown) => {
    console.error(err instanceof Error && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_GATES,
  parseArgs,
  printUsage,
  evaluateGates,
  appendLedgerRecord,
  runHarness,
  evaluateAndRegisterSpec,
  runExplorationCycle,
};
