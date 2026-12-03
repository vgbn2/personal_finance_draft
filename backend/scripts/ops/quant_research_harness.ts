#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

interface CandidateSpec {
  id?: string;
  name?: string;
  archetype?: string;
  timeframe?: string;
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
  evaluateStrategy,
  generateCandidateSpec,
  resolveUniverse,
} = require(path.join(REPO_ROOT, 'shared', 'lib', 'strategy', 'interval_discovery')) as {
  computeSpecChecksum: (spec: CandidateSpec) => string;
  evaluateStrategy: (spec: CandidateSpec, opts: { from?: string; to?: string }) => Promise<StrategyEvaluation>;
  generateCandidateSpec: (opts: {
    archetype?: string;
    family?: string;
    universe: unknown;
    from?: string;
    to?: string;
  }) => CandidateSpec;
  resolveUniverse: (opts: { allMarkets: boolean; universe: string | null; family: string | null }) => unknown;
};

export const DEFAULT_GATES = Object.freeze({
  minTrades: 30,
  minSharpe: 1.0,
  maxDrawdown: 0.15,
  minWinRate: 0.4,
});

export interface HarnessOptions {
  cycles: number;
  archetype: string | null;
  family: string | null;
  allMarkets: boolean;
  universe: string | null;
  from: string | null;
  to: string | null;
  dryRun: boolean;
  json: boolean;
  ledgerPath: string;
}

export interface GateVerdict {
  trades: number;
  sharpe: number;
  maxDd: number;
  winRate: number;
  failed: string[];
  status: 'PASS' | 'REJECT';
}

export interface HarnessRecord {
  recorded_at: string;
  checksum: string;
  strategy_name: string;
  archetype: string;
  timeframe: string;
  trades: number;
  sharpe_ratio: number;
  max_drawdown: number;
  win_rate: number;
  status: 'PASS' | 'REJECT';
  failed_gates: string[];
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
    ledgerPath: process.env.SOVEREIGN_RESEARCH_LEDGER_PATH || path.join(REPO_ROOT, 'workspace', 'RESEARCH_LEDGER.jsonl'),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') opts.cycles = 1;
    else if (arg === '--cycles' && argv[i + 1]) opts.cycles = Math.max(1, Number(argv[++i]) || 1);
    else if (arg === '--archetype' && argv[i + 1]) opts.archetype = argv[++i] ?? null;
    else if (arg === '--family' && argv[i + 1]) opts.family = argv[++i] ?? null;
    else if (arg === '--all-markets') opts.allMarkets = true;
    else if (arg === '--universe' && argv[i + 1]) opts.universe = argv[++i] ?? null;
    else if (arg === '--from' && argv[i + 1]) opts.from = argv[++i] ?? null;
    else if (arg === '--to' && argv[i + 1]) opts.to = argv[++i] ?? null;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--ledger' && argv[i + 1]) opts.ledgerPath = path.resolve(argv[++i]!);
  }
  return opts;
}

export function evaluateGates(evaluation: StrategyEvaluation, gates = DEFAULT_GATES): GateVerdict {
  const trades = Number(evaluation.trades ?? evaluation.trade_count ?? 0);
  const sharpe = Number(evaluation.sharpe_ratio ?? 0);
  const maxDd = Number(evaluation.max_drawdown ?? 1);
  const winRate = Number(evaluation.win_rate ?? 0);
  const failed: string[] = [];
  if (trades < gates.minTrades) failed.push(`trades (${trades}) < ${gates.minTrades}`);
  if (sharpe < gates.minSharpe) failed.push(`sharpe (${sharpe.toFixed(2)}) < ${gates.minSharpe.toFixed(2)}`);
  if (maxDd > gates.maxDrawdown) failed.push(`max_dd (${(maxDd * 100).toFixed(1)}%) > ${(gates.maxDrawdown * 100).toFixed(0)}%`);
  if (winRate < gates.minWinRate) failed.push(`win_rate (${(winRate * 100).toFixed(1)}%) < ${(gates.minWinRate * 100).toFixed(0)}%`);
  return { trades, sharpe, maxDd, winRate, failed, status: failed.length === 0 ? 'PASS' : 'REJECT' };
}

/*
 * What: Append-only JSONL ledger writer with line-tail verification.
 * Does: Appends one serialized evaluation record and verifies the last line matches without rewriting prior records.
 * Why: Prevents silent truncation or multi-megabyte full-file rewrites on 27k+ record ledgers.
 */
export function appendLedgerRecord(ledgerPath: string, record: HarnessRecord): void {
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

export async function runHarness(argv: string[] = process.argv.slice(2)): Promise<HarnessRecord[]> {
  const opts = parseArgs(argv);
  const records: HarnessRecord[] = [];
  for (let i = 0; i < opts.cycles; i++) {
    const universe = resolveUniverse({
      allMarkets: opts.allMarkets,
      universe: opts.universe,
      family: opts.family,
    });
    const spec = generateCandidateSpec({
      ...(opts.archetype ? { archetype: opts.archetype } : {}),
      ...(opts.family ? { family: opts.family } : {}),
      universe,
      ...(opts.from ? { from: opts.from } : {}),
      ...(opts.to ? { to: opts.to } : {}),
    });
    const checksum = computeSpecChecksum(spec);
    const evaluation = await evaluateStrategy(spec, {
      ...(opts.from ? { from: opts.from } : {}),
      ...(opts.to ? { to: opts.to } : {}),
    });
    const verdict = evaluateGates(evaluation);
    const record: HarnessRecord = {
      recorded_at: new Date().toISOString(),
      checksum,
      strategy_name: spec.name || spec.id || checksum,
      archetype: spec.archetype || opts.archetype || 'dynamic',
      timeframe: spec.timeframe || '1h',
      trades: verdict.trades,
      sharpe_ratio: verdict.sharpe,
      max_drawdown: verdict.maxDd,
      win_rate: verdict.winRate,
      status: verdict.status,
      failed_gates: verdict.failed,
    };
    if (!opts.dryRun) appendLedgerRecord(opts.ledgerPath, record);
    records.push(record);
  }
  if (opts.json) {
    console.log(JSON.stringify({ ok: true, dry_run: opts.dryRun, cycles: opts.cycles, records }));
  } else {
    for (const r of records) {
      console.log(`[${r.status}] ${r.strategy_name} (${r.archetype}) | Sharpe: ${r.sharpe_ratio.toFixed(2)} | DD: ${(r.max_drawdown * 100).toFixed(1)}% | Trades: ${r.trades}`);
    }
  }
  return records;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runHarness().catch((err: unknown) => {
    console.error(err instanceof Error && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}
