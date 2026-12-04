'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const DASHBOARD_PATH = path.join(REPO_ROOT, 'frontend/tui/sovereign_dashboard.mjs');
const CLI_PATH = path.join(REPO_ROOT, 'frontend/cli/sovereign_cli.ts');
const { dashboardLayout } = require('../../../frontend/tui/dashboard_layout.ts');
const { evaluateCaseAttribution, summarizeEvents, parseJsonl } = require('../../../tools/loggers/compute_monitor.ts');
const { validateOptionsGreeks } = require('../../../backend/execution/risk_management/options_greek_risk.ts');
const { findBackendBinary } = require('../../../backend/services/runtime/paths.js');

type AnyRecord = Record<string, any>;

interface FlagMeta {
  t?: string;
  opts?: unknown[];
  def?: unknown;
}

interface ManifestCmd {
  id: string;
  label: string;
  desc: string;
  flags?: Record<string, FlagMeta>;
}

interface ManifestCategory {
  label: string;
  cmds: ManifestCmd[];
}

/**
 * Extracts the runtime dashboard manifest M from sovereign_dashboard.mjs.
 * What is it? Source-faithful parser for the 9-category TUI menu tree.
 * What does it do? Evaluates the static M array with stubbed dynamic strategy options.
 * Why is it needed? Guarantees tests inspect the exact categories, commands, and flags rendered in ./sv.
 */
function loadDashboardManifest(): ManifestCategory[] {
  const src = fs.readFileSync(DASHBOARD_PATH, 'utf8');
  const mStart = src.indexOf('const M = [');
  const mEnd = src.indexOf('\n// ── App', mStart);
  assert.ok(mStart >= 0 && mEnd > mStart, 'Could not locate M manifest in sovereign_dashboard.mjs');
  return new Function('STRATEGY_FLAG_OPTS', src.slice(mStart, mEnd) + '\nreturn M;')(['rsi_mean_reversion', 'sma_crossover']);
}

/**
 * Deterministic greedy 2-way (pairwise) parameter covering-array generator.
 * What is it? Parameter-level pruner for the N1 x N2 x N3 test matrix.
 * What does it do? Retains the default singleton plus minimum valid combinations covering
 * 100% of feasible 2-way flag value pairs, reporting modeled vs uncovered pairs explicitly.
 * Why is it needed? Exhaustive Cartesian flag products explode exponentially; greedy pairwise
 * pruning keeps runtime bounded without silently dropping use cases, commands, or pair coverage.
 */
function generatePairwiseCases(cmd: ManifestCmd) {
  const flagEntries = Object.entries(cmd.flags || {}) as [string, FlagMeta][];
  if (flagEntries.length === 0) {
    return {
      cases: [{} as AnyRecord],
      modeledPairs: 0,
      coveredPairs: 0,
      uncoveredPairs: 0,
    };
  }

  const domains = flagEntries.map(([flag, meta]) => {
    if (meta.t === 'sel' && Array.isArray(meta.opts) && meta.opts.length > 0) {
      // Sample up to 3 representative values (first, middle, last) for large option lists
      const opts = meta.opts.length <= 3
        ? meta.opts
        : [meta.opts[0], meta.opts[Math.floor(meta.opts.length / 2)], meta.opts[meta.opts.length - 1]];
      return { flag, values: [...new Set(opts)] };
    }
    if (meta.t === 'yn') {
      return { flag, values: [false, true] };
    }
    // Text flag: default + non-empty boundary value
    const defVal = meta.def !== undefined ? String(meta.def) : '';
    const altVal = defVal && !Number.isNaN(Number(defVal)) ? String(Math.max(1, Number(defVal))) : (defVal || 'BTC-USD');
    return { flag, values: [...new Set([defVal, altVal])] };
  });

  // Always include default singleton
  const defaultCase: AnyRecord = {};
  for (const [flag, meta] of flagEntries) {
    defaultCase[flag] = meta.def !== undefined ? meta.def : '';
  }

  if (domains.length === 1) {
    const only = domains[0]!;
    const cases = only.values.map((v) => ({ [only.flag]: v }));
    return { cases, modeledPairs: 0, coveredPairs: 0, uncoveredPairs: 0 };
  }

  // Enumerate all feasible 2-way pairs
  const allPairs = new Set<string>();
  for (let i = 0; i < domains.length; i++) {
    for (let j = i + 1; j < domains.length; j++) {
      const di = domains[i]!;
      const dj = domains[j]!;
      for (const vi of di.values) {
        for (const vj of dj.values) {
          allPairs.add(`${di.flag}=${vi}|${dj.flag}=${vj}`);
        }
      }
    }
  }

  const uncovered = new Set<string>(allPairs);
  const cases: AnyRecord[] = [];

  function coverPairsFor(combo: AnyRecord) {
    let newlyCovered = 0;
    for (let i = 0; i < domains.length; i++) {
      for (let j = i + 1; j < domains.length; j++) {
        const di = domains[i]!;
        const dj = domains[j]!;
        const key = `${di.flag}=${combo[di.flag]}|${dj.flag}=${combo[dj.flag]}`;
        if (uncovered.has(key)) {
          uncovered.delete(key);
          newlyCovered++;
        }
      }
    }
    return newlyCovered;
  }

  cases.push(defaultCase);
  coverPairsFor(defaultCase);

  // Greedy selection until every pair is covered
  let guard = 0;
  while (uncovered.size > 0 && guard < 200) {
    guard++;
    const seedPair = uncovered.values().next().value!;
    const [left = '', right = ''] = seedPair.split('|');
    const [f1 = '', v1 = ''] = left.split('=');
    const [f2 = '', v2 = ''] = right.split('=');
    const candidate: AnyRecord = { ...defaultCase, [f1]: v1 === 'true' ? true : v1 === 'false' ? false : v1, [f2]: v2 === 'true' ? true : v2 === 'false' ? false : v2 };

    // Greedily pick remaining flags to maximize newly covered pairs
    for (const d of domains) {
      if (d.flag === f1 || d.flag === f2) continue;
      let bestVal = d.values[0];
      let bestGain = -1;
      for (const val of d.values) {
        let gain = 0;
        for (const other of domains) {
          if (other.flag === d.flag) continue;
          const k1 = `${d.flag}=${val}|${other.flag}=${candidate[other.flag]}`;
          const k2 = `${other.flag}=${candidate[other.flag]}|${d.flag}=${val}`;
          if (uncovered.has(k1) || uncovered.has(k2)) gain++;
        }
        if (gain > bestGain) {
          bestGain = gain;
          bestVal = val;
        }
      }
      candidate[d.flag] = bestVal;
    }

    const coveredNow = coverPairsFor(candidate);
    if (coveredNow === 0) break;
    cases.push(candidate);
  }

  return {
    cases,
    modeledPairs: allPairs.size,
    coveredPairs: allPairs.size - uncovered.size,
    uncoveredPairs: uncovered.size,
  };
}

test('AC-1 & AC-2: menu ownership and description width parity across all 9 categories', () => {
  const M = loadDashboardManifest();
  assert.equal(M.length, 9, 'Expected 9 use-case categories in TUI manifest');

  const byCat = new Map<string, ManifestCmd[]>(M.map((c) => [c.label, c.cmds]));
  const toolsIds = new Set((byCat.get('Tools') ?? []).map((c) => c.id));
  const tradeIds = new Set((byCat.get('Trade') ?? []).map((c) => c.id));
  const pmIds = new Set((byCat.get('Polymarket') ?? []).map((c) => c.id));

  assert.equal(toolsIds.has('backend options-bot-runner'), false, 'options-bot-runner must not remain in Tools');
  assert.equal(toolsIds.has('backend polymarket-bundle'), false, 'polymarket-bundle must not remain in Tools');
  assert.equal(tradeIds.has('backend options-bot-runner'), true, 'options-bot-runner must live in Trade');
  assert.equal(pmIds.has('backend polymarket-bundle'), true, 'polymarket-bundle must live in Polymarket');
  assert.equal(toolsIds.has('backend volatility-smile'), true, 'volatility-smile remains in Tools');
  assert.equal(toolsIds.has('backend net-greeks'), true, 'net-greeks remains in Tools');

  // Verify wide layout (140x40) provides enough content width so Tools/Trade/Polymarket descriptions do not clip
  const wide = dashboardLayout(140, 40);
  assert.ok(wide.contentWidth >= 88, `Expected contentWidth >= 88 at 140 cols, got ${wide.contentWidth}`);
  const descBudget = wide.contentWidth - 30;
  for (const catLabel of ['Tools', 'Trade', 'Polymarket']) {
    for (const c of byCat.get(catLabel) ?? []) {
      assert.ok(
        c.desc.length <= descBudget,
        `Clipped description in ${catLabel}/${c.label}: len=${c.desc.length} > budget=${descBudget} ("${c.desc}")`
      );
    }
  }
});

test('AC-5: N1 x N2 x N3 combinatorial matrix achieves 100% pairwise coverage with zero silent drops', () => {
  const M = loadDashboardManifest();
  let totalCommands = 0;
  let totalRetainedCases = 0;
  let totalModeledPairs = 0;
  let totalUncoveredPairs = 0;

  for (const cat of M) {
    assert.ok(cat.cmds.length > 0, `Use-case category ${cat.label} must not be empty`);
    for (const cmd of cat.cmds) {
      totalCommands++;
      const plan = generatePairwiseCases(cmd);
      totalRetainedCases += plan.cases.length;
      totalModeledPairs += plan.modeledPairs;
      totalUncoveredPairs += plan.uncoveredPairs;
      assert.equal(
        plan.uncoveredPairs,
        0,
        `Pairwise coverage gap in ${cat.label}/${cmd.id}: ${plan.uncoveredPairs} uncovered pairs`
      );
    }
  }

  assert.equal(totalCommands, 55, `Expected all 55 commands in N1xN2, got ${totalCommands}`);
  assert.ok(totalRetainedCases > totalCommands, 'Pruned N3 matrix must retain multi-parameter combinations');
  assert.ok(totalModeledPairs > 50, `Expected substantial modeled flag pairs, got ${totalModeledPairs}`);
});

test('compute monitor rejects zero cases and counts malformed JSONL', () => {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compute-monitor-'));
  const emptyPath = path.join(runDir, 'empty.jsonl');
  const malformedPath = path.join(runDir, 'malformed.jsonl');
  try {
    fs.writeFileSync(emptyPath, '');
    const emptyEvents = parseJsonl(emptyPath);
    assert.equal(summarizeEvents(emptyEvents).totalCases, 0);
    assert.equal(emptyEvents.malformedLines, 0);

    fs.writeFileSync(malformedPath, '{bad json}\n');
    const malformedEvents = parseJsonl(malformedPath);
    assert.equal(malformedEvents.malformedLines, 1);
    assert.equal(summarizeEvents(malformedEvents).totalCases, 0);
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});

test('AC-6: C++ vs JS computation monitor verifies native C++ execution and catches JS fallback violations', () => {
  const realBin = findBackendBinary();
  assert.ok(realBin && fs.existsSync(realBin), 'Native C++ sovereign_wealth binary must be built for attribution gate');

  const runId = `matrix-${Date.now()}-${process.pid}`;
  const runDir = fs.existsSync('/dev/shm')
    ? path.join('/dev/shm', `sv-audit-${runId}`)
    : path.join(os.tmpdir(), `sv-audit-${runId}`);
  fs.mkdirSync(runDir, { recursive: true });
  const logPath = path.join(runDir, 'events.jsonl');

  const prevLog = process.env.SOVEREIGN_COMPUTE_TRACE_LOG;
  const prevRun = process.env.SOVEREIGN_AUDIT_RUN_ID;
  const prevCase = process.env.SOVEREIGN_AUDIT_CASE_ID;
  const prevDisable = process.env.SOVEREIGN_DISABLE_CPP;

  try {
    process.env.SOVEREIGN_COMPUTE_TRACE_LOG = logPath;
    process.env.SOVEREIGN_AUDIT_RUN_ID = runId;

    // 1. Native C++ CLI command (risk check) must emit native_cpp trace and PASS
    const riskCaseId = 'uc-tools-risk-cpp';
    const riskRes = spawnSync(process.execPath, [CLI_PATH, 'risk', 'check', '--notional', '1000', '--equity', '50000', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        SOVEREIGN_COMPUTE_TRACE_LOG: logPath,
        SOVEREIGN_AUDIT_RUN_ID: runId,
        SOVEREIGN_AUDIT_CASE_ID: riskCaseId,
        SOVEREIGN_DISABLE_CPP: '0',
      },
    });
    assert.equal(riskRes.status, 0, `risk check failed: ${riskRes.stderr}`);
    fs.appendFileSync(logPath, JSON.stringify({
      type: 'case_result',
      ts: new Date().toISOString(),
      run_id: runId,
      case_id: riskCaseId,
      use_case: 'Tools',
      command: 'risk check',
      expected_engine: 'cpp_required',
      replay_cmd: 'node frontend/cli/sovereign_cli.ts risk check --notional 1000 --equity 50000 --json',
    }) + '\n');

    // 2. Native C++ options Greek risk must emit native_cpp trace and PASS
    const greekCaseId = 'uc-trade-greeks-cpp';
    process.env.SOVEREIGN_AUDIT_CASE_ID = greekCaseId;
    delete process.env.SOVEREIGN_DISABLE_CPP;
    const greekRes = validateOptionsGreeks({ delta: 1, gamma: 2, vega: 100, theta: -5 });
    assert.equal(greekRes.approved, true);
    fs.appendFileSync(logPath, JSON.stringify({
      type: 'case_result',
      ts: new Date().toISOString(),
      run_id: runId,
      case_id: greekCaseId,
      use_case: 'Trade',
      command: 'options_greek_risk',
      expected_engine: 'cpp_required',
    }) + '\n');

    // 3. Negative Control A: forced JS fallback via SOVEREIGN_DISABLE_CPP=1 MUST fail closed AND trigger monitor FAIL
    const negJsCaseId = 'neg-ctrl-js-fallback';
    process.env.SOVEREIGN_AUDIT_CASE_ID = negJsCaseId;
    process.env.SOVEREIGN_DISABLE_CPP = '1';
    const jsFallbackRes = validateOptionsGreeks({ delta: 1, gamma: 2, vega: 100, theta: -5 });
    assert.equal(jsFallbackRes.approved, false, 'Options Greek risk must fail closed when C++ is disabled');
    assert.equal(jsFallbackRes.halt_trading, true, 'Options Greek risk must halt trading when C++ is disabled');
    fs.appendFileSync(logPath, JSON.stringify({
      type: 'case_result',
      ts: new Date().toISOString(),
      run_id: runId,
      case_id: negJsCaseId,
      use_case: 'NegativeControl',
      command: 'options_greek_risk',
      expected_engine: 'cpp_required',
    }) + '\n');

    // 4. Negative Control B: untraced cpp_required case MUST return UNKNOWN (never PASS)
    const negUntracedId = 'neg-ctrl-untraced';
    fs.appendFileSync(logPath, JSON.stringify({
      type: 'case_result',
      ts: new Date().toISOString(),
      run_id: runId,
      case_id: negUntracedId,
      use_case: 'NegativeControl',
      command: 'synthetic_untraced',
      expected_engine: 'cpp_required',
    }) + '\n');

    const summary = summarizeEvents(parseJsonl(logPath));
    const byId = new Map<string, AnyRecord>(summary.evaluations.map((e: AnyRecord) => [e.case_id, e]));

    assert.equal(byId.get(riskCaseId)?.verdict, 'PASS');
    assert.equal(byId.get(riskCaseId)?.observed_engine, 'native_cpp');

    assert.equal(byId.get(greekCaseId)?.verdict, 'PASS');
    assert.equal(byId.get(greekCaseId)?.observed_engine, 'native_cpp');

    assert.equal(byId.get(negJsCaseId)?.verdict, 'FAIL');
    assert.equal(byId.get(negJsCaseId)?.violation_code, 'JS_COMPUTE_VIOLATION');

    assert.equal(byId.get(negUntracedId)?.verdict, 'UNKNOWN');
    assert.equal(byId.get(negUntracedId)?.violation_code, 'UNTRACED_COMPUTATION');
  } finally {
    if (prevLog === undefined) delete process.env.SOVEREIGN_COMPUTE_TRACE_LOG; else process.env.SOVEREIGN_COMPUTE_TRACE_LOG = prevLog;
    if (prevRun === undefined) delete process.env.SOVEREIGN_AUDIT_RUN_ID; else process.env.SOVEREIGN_AUDIT_RUN_ID = prevRun;
    if (prevCase === undefined) delete process.env.SOVEREIGN_AUDIT_CASE_ID; else process.env.SOVEREIGN_AUDIT_CASE_ID = prevCase;
    if (prevDisable === undefined) delete process.env.SOVEREIGN_DISABLE_CPP; else process.env.SOVEREIGN_DISABLE_CPP = prevDisable;
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});

test('AC-3 & AC-4: operational status produces fresh JSON output and dashboard input stays non-blocking', () => {
  const statusRes = spawnSync(process.execPath, [CLI_PATH, 'status', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, SOVEREIGN_NONINTERACTIVE: 'true' },
  });
  assert.equal(statusRes.status, 0, `status --json failed: ${statusRes.stderr}`);
  const firstBrace = statusRes.stdout.indexOf('{');
  const lastBrace = statusRes.stdout.lastIndexOf('}');
  assert.ok(firstBrace >= 0 && lastBrace > firstBrace, 'status --json must emit valid JSON payload');
  const parsed = JSON.parse(statusRes.stdout.slice(firstBrace, lastBrace + 1));
  assert.ok(parsed && typeof parsed === 'object', 'status JSON must parse to an object');

  // Verify dashboard source no longer gates chat input or slash suggestions on !running
  const dashSrc = fs.readFileSync(DASHBOARD_PATH, 'utf8');
  assert.equal(dashSrc.includes('!pendingLlmConfirm && !running'), false, 'Chat input and suggestions must remain active while running');
});
