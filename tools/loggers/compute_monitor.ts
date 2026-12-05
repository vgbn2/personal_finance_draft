#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ANSI = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  dim: '\x1b[2m',
};

/**
 * Evaluates C++ vs JS computation attribution for a single audited test case.
 *
 * What is it? Deterministic attribution classifier for per-case compute traces.
 * What does it do? Inspects all compute_trace events correlated to case_id and compares
 * observed native_cpp vs js_fallback stages against expected_engine.
 * Why is it needed? Prevents silent or duplicate JS math from passing when C++ is required,
 * and marks untraceable computations as UNKNOWN rather than a false PASS.
 */
function evaluateCaseAttribution(caseEvent, traces = []) {
  const expected = caseEvent.expected_engine || 'js_orchestration_only';
  const cppEvents = traces.filter((t) => t.engine === 'native_cpp');
  const jsFallbackEvents = traces.filter((t) => t.engine === 'js_fallback');

  if (expected === 'cpp_required') {
    if (jsFallbackEvents.length > 0) {
      return {
        verdict: 'FAIL',
        violation_code: cppEvents.length > 0 ? 'MIXED_JS_CPP_COMPUTE' : 'JS_COMPUTE_VIOLATION',
        observed_engine: cppEvents.length > 0 ? 'mixed_cpp_and_js' : 'js_fallback',
        cpp_count: cppEvents.length,
        js_fallback_count: jsFallbackEvents.length,
      };
    }
    if (cppEvents.length === 0) {
      return {
        verdict: 'UNKNOWN',
        violation_code: 'UNTRACED_COMPUTATION',
        observed_engine: 'untraced',
        cpp_count: 0,
        js_fallback_count: 0,
      };
    }
    return {
      verdict: 'PASS',
      violation_code: null,
      observed_engine: 'native_cpp',
      cpp_count: cppEvents.length,
      js_fallback_count: 0,
    };
  }

  return {
    verdict: 'PASS',
    violation_code: null,
    observed_engine: cppEvents.length > 0 ? 'native_cpp' : expected,
    cpp_count: cppEvents.length,
    js_fallback_count: jsFallbackEvents.length,
  };
}

function formatLine(ev) {
  const id = String(ev.case_id || ev.pid || '-').padEnd(18);
  const cmd = String(ev.command || '-').slice(0, 28).padEnd(28);
  const stage = String(ev.stage || ev.type || '-').slice(0, 18).padEnd(18);
  const engine = String(ev.observed_engine || ev.engine || '-').padEnd(16);
  const verdict = String(ev.verdict || (ev.engine === 'js_fallback' ? 'JS_FALLBACK' : 'TRACE'));
  const color = verdict === 'FAIL' || verdict === 'JS_FALLBACK'
    ? ANSI.red
    : verdict === 'UNKNOWN'
      ? ANSI.yellow
      : verdict === 'PASS' || ev.engine === 'native_cpp'
        ? ANSI.green
        : ANSI.cyan;
  const code = ev.violation_code ? ` [${ev.violation_code}]` : '';
  return `${ANSI.dim}${ev.ts || ''}${ANSI.reset} ${id} ${cmd} ${stage} ${engine} ${color}${verdict}${code}${ANSI.reset}`;
}

function parseJsonl(filePath) {
  const out = [];
  let malformedLines = 0;
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        out.push(JSON.parse(trimmed));
      } catch (_) {
        malformedLines++;
      }
    }
  }
  Object.defineProperty(out, 'malformedLines', { value: malformedLines });
  return out;
}

function summarizeEvents(events) {
  const tracesByCase = new Map();
  const caseEvents = [];
  for (const ev of events) {
    if (ev.type === 'compute_trace') {
      const key = ev.case_id || '__global__';
      if (!tracesByCase.has(key)) tracesByCase.set(key, []);
      tracesByCase.get(key).push(ev);
    } else if (ev.type === 'case_result') {
      caseEvents.push(ev);
    }
  }

  let pass = 0;
  let fail = 0;
  let unknown = 0;
  const evaluations = [];
  for (const c of caseEvents) {
    const traces = tracesByCase.get(c.case_id) || [];
    const evalRes = evaluateCaseAttribution(c, traces);
    if (evalRes.verdict === 'PASS') pass++;
    else if (evalRes.verdict === 'FAIL') fail++;
    else unknown++;
    evaluations.push({ ...c, ...evalRes });
  }
  return { pass, fail, unknown, totalCases: caseEvents.length, evaluations };
}

function runCli() {
  const args = process.argv.slice(2);
  const logIdx = args.indexOf('--log');
  const logPath = logIdx >= 0 ? args[logIdx + 1] : process.env.SOVEREIGN_COMPUTE_TRACE_LOG;
  const once = args.includes('--once');

  if (!logPath) {
    console.error('Usage: node tools/dev/compute_monitor.js --log <events.jsonl> [--once]');
    process.exit(2);
  }

  const absPath = path.resolve(logPath);
  if (once) {
    const events = parseJsonl(absPath);
    const summary = summarizeEvents(events);
    for (const ev of summary.evaluations) {
      console.log(formatLine(ev));
    }
    const malformedLines = events.malformedLines || 0;
    console.log(`\nMonitor Summary: total=${summary.totalCases} pass=${summary.pass} fail=${summary.fail} unknown=${summary.unknown} malformed=${malformedLines}`);
    process.exit(summary.totalCases === 0 || summary.fail > 0 || summary.unknown > 0 || malformedLines > 0 ? 1 : 0);
  }

  console.log(`${ANSI.cyan}[compute-monitor] Watching ${absPath} (Ctrl+C to exit)${ANSI.reset}`);
  let seenLines = 0;
  const tick = () => {
    const events = parseJsonl(absPath);
    for (let i = seenLines; i < events.length; i++) {
      console.log(formatLine(events[i]));
    }
    seenLines = events.length;
  };
  tick();
  const timer = setInterval(tick, 250);
  process.on('SIGINT', () => {
    clearInterval(timer);
    const events = parseJsonl(absPath);
    const summary = summarizeEvents(events);
    console.log(`\nMonitor Summary: total=${summary.totalCases} pass=${summary.pass} fail=${summary.fail} unknown=${summary.unknown} malformed=${events.malformedLines || 0}`);
    process.exit(summary.totalCases === 0 || summary.fail > 0 || summary.unknown > 0 || (events.malformedLines || 0) > 0 ? 1 : 0);
  });
}

if (require.main === module) {
  runCli();
}

module.exports = { evaluateCaseAttribution, summarizeEvents, parseJsonl };
