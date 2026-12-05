const path = require('node:path');
const { spawnSync } = require('node:child_process');
const A = require('../../lib/ansi.ts');
const utils = require('../../lib/utils.ts');
const { pageText, printPayload, hasFlag, optionValue } = utils;
const { promptSelect, promptText } = require('../../../tui/index.ts');
const { promptPassword } = require('../../lib/auth.ts');
const { listBrokers, getBrokerSpec, buildBrokerReport } = require('../../../../backend/execution/brokers/index.ts');
const { upsertEnvFile, getEnvValue } = require('../../../../backend/execution/brokers/common.ts');
const { redactedSettings, runAlpacaPaperAuthDiagnostic } = require('../../../../backend/execution/brokers/alpaca_paper_auth_diagnostic.ts');
const {
  collectClusterHealthSnapshot,
  collectDataStorageSnapshot,
  collectRuntimeHealthSnapshot,
  renderClusterDoctorLines,
} = require('./operational_diagnostics.ts');

interface SetupFieldReport {
  key: string;
  label: string;
  present?: boolean;
  secret?: boolean;
  value?: unknown;
}

interface SetupBrokerReport {
  ok: boolean;
  broker: string;
  display_name?: string;
  env_path?: string;
  host?: string | null;
  mode?: string | null;
  missing?: string[];
  fields?: SetupFieldReport[];
  notes?: string[];
  reachability?: { attempted?: boolean; ok?: boolean | null; reason?: string };
}

interface SetupBrokerField {
  key: string;
  label: string;
  secret?: boolean;
  aliases?: string[];
}

interface SetupBrokerSpec {
  broker: string;
  displayName?: string;
  fields: SetupBrokerField[];
  setupDefaults?: (env: NodeJS.ProcessEnv, values: Record<string, string>) => Record<string, string>;
}

function scanTrackedFilesForSecrets(values: Record<string, unknown>) {
  const candidates = Object.entries(values || {})
    .filter(([, value]) => value && String(value).trim().length >= 8)
    .map(([key, value]) => ({ key, value: String(value).trim() }));

  if (!candidates.length) {
    return { ok: true, hits: [], scanned: 0 };
  }

  const hits: Array<{ key: string; count: number }> = [];
  for (const candidate of candidates) {
    const result = spawnSync('git', ['grep', '-nF', candidate.value, '--', '.'], {
      cwd: utils.REPO_ROOT,
      encoding: 'utf8',
      shell: false,
    });
    if (result.status === 0 && result.stdout) {
      const count = String(result.stdout).trim().split(/\r?\n/).filter(Boolean).length;
      hits.push({ key: candidate.key, count });
    }
  }

  return {
    ok: hits.length === 0,
    hits,
    scanned: candidates.length,
  };
}

function renderSetupSummary(report: SetupBrokerReport, dryRun: boolean) {
  const lines = [
    `${A.B_CYAN}${report.display_name || report.broker}${A.RESET} ${dryRun ? A.muted('(dry run)') : ''}`,
    A.GRAY + '='.repeat(72) + A.RESET,
    `  Env file: ${report.env_path}`,
    `  Status: ${report.ok ? 'ready' : 'needs attention'}`,
  ];
  if (report.host) lines.push(`  Host: ${report.host}`);
  if (Array.isArray(report.missing) && report.missing.length) {
    lines.push(`  Missing: ${report.missing.join(', ')}`);
  }
  lines.push('');
  for (const field of report.fields || []) {
    const status = field.present ? A.GREEN + 'OK' + A.RESET : A.YELLOW + 'MISSING' + A.RESET;
    lines.push(`  [${status}] ${field.label} (${field.key})`);
    if (field.present && field.secret) {
      lines.push('      [redacted]');
    } else if (field.present) {
      lines.push(`      ${field.value}`);
    } else {
      lines.push('      not set');
    }
  }
  if (report.notes?.length) {
    lines.push('');
    lines.push('  Notes:');
    report.notes.forEach((note) => lines.push(`    - ${note}`));
  }
  return lines.join('\n');
}

function parseKeyValue(pair: string | undefined) {
  const equalsIndex = pair ? pair.indexOf('=') : -1;
  if (equalsIndex <= 0 || !pair) return null;
  const key = pair.slice(0, equalsIndex).trim();
  return key ? { key, value: pair.slice(equalsIndex + 1) } : null;
}

function collectOverrides(args: string[]) {
  const overrides: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? '';
    if (token === '--set' && i + 1 < args.length) {
      const parsed = parseKeyValue(args[i + 1]);
      if (parsed) overrides[parsed.key] = parsed.value;
      i += 1;
      continue;
    }
    if (token.startsWith('--set=')) {
      const parsed = parseKeyValue(token.slice(6));
      if (parsed) overrides[parsed.key] = parsed.value;
    }
  }
  return overrides;
}

async function promptForBrokerField(field: SetupBrokerField, currentValue: string | null) {
  (global as Record<string, unknown>).suppressLogs = true;
  const fallback = currentValue || '';
  const value = field.secret
    ? await promptPassword(`${field.label}:`)
    : await promptText(`${field.label}:`, fallback);
  (global as Record<string, unknown>).suppressLogs = false;
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback || null;
  }
  return String(value).trim();
}

async function collectBrokerValues(spec: SetupBrokerSpec, args: string[]) {
  const overrides = collectOverrides(args);
  const values: Record<string, string> = {};
  const interactive = !hasFlag(args, '--json') && process.stdout.isTTY;

  for (const field of spec.fields) {
    const current = getEnvValue(process.env, [field.key, ...(field.aliases || [])]);
    if (overrides[field.key] !== undefined) {
      values[field.key] = overrides[field.key] as string;
      continue;
    }
    if (current !== null && !interactive) {
      values[field.key] = current;
      continue;
    }
    if (interactive) {
      const promptValue = await promptForBrokerField(field, current);
      if (promptValue !== null) values[field.key] = promptValue;
      continue;
    }
    if (current !== null) values[field.key] = current;
  }

  return values;
}

async function commandBrokerSetup(args: string[], brokerName: string) {
  const spec = getBrokerSpec(brokerName) as SetupBrokerSpec | null;
  if (!spec) {
    printPayload({ ok: false, error: `Unknown broker: ${brokerName}` }, args);
    return 1;
  }
  const dryRun = hasFlag(args, '--dry-run');
  const envPath = optionValue(args, '--env-path') || optionValue(args, '--env-file') || path.join(utils.REPO_ROOT, '.env');
  const values = await collectBrokerValues(spec, args);
  const updates: Record<string, string> = {};
  for (const field of spec.fields) {
    const value = values[field.key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      updates[field.key] = String(value).trim();
    }
  }
  if (spec.setupDefaults) {
    Object.assign(updates, spec.setupDefaults(process.env, values));
  }

  const report = buildBrokerReport(spec.broker, { ...process.env, ...updates });
  if (dryRun) {
    printPayload({ ok: report.ok, dry_run: true, broker: spec.broker, env_path: envPath, updated: Object.keys(updates), missing: report.missing, values: report.fields }, args);
    if (hasFlag(args, '--json')) return report.ok ? 0 : 1;
    pageText(renderSetupSummary({ ...report, env_path: envPath }, true), args);
    return report.ok ? 0 : 1;
  }

  const result = upsertEnvFile(updates, envPath);
  const finalReport = buildBrokerReport(spec.broker, process.env);
  const secretScan = scanTrackedFilesForSecrets(updates);
  const payload = {
    ok: finalReport.ok,
    broker: spec.broker,
    env_path: envPath,
    updated: result.updated,
    added: result.added,
    missing: finalReport.missing,
    mode: finalReport.mode ?? null,
    host: finalReport.host ?? null,
    fields: finalReport.fields,
    secret_scan: secretScan,
  };
  printPayload(payload, args);
  if (!hasFlag(args, '--json')) {
    pageText(renderSetupSummary({ ...finalReport, env_path: envPath }, false), args);
  }
  return finalReport.ok ? 0 : 1;
}

async function commandSetup(args: string[]) {
  if (hasFlag(args, '--doctor')) {
    return commandDoctor(['--deep', ...args.filter((arg) => arg !== '--doctor')]);
  }
  const broker = args[0];
  const knownSpecials = ['runtime', 'data', 'cluster'];
  if (broker && knownSpecials.includes(broker)) {
    printPayload({ ok: false, error: `Use \`doctor ${broker}\` for runtime/data/cluster diagnostics` }, args);
    return 1;
  }
  if (broker && getBrokerSpec(broker)) {
    return commandBrokerSetup(args.slice(1), broker);
  }

  if (broker && broker !== '--json' && broker !== '--dry-run' && broker !== '--help') {
    printPayload({ ok: false, error: `Unknown setup target: ${broker}` }, args);
    return 1;
  }

  const options = (listBrokers() as string[]).map((name) => {
    const spec = getBrokerSpec(name) as SetupBrokerSpec;
    return { label: spec.displayName || spec.broker, value: spec.broker };
  });
  if (!process.stdout.isTTY) {
    printPayload({ ok: false, error: 'Select a broker: ' + listBrokers().join(', ') }, args);
    return 1;
  }
  (global as Record<string, unknown>).suppressLogs = true;
  const selection = await promptSelect('Broker to configure:', options);
  (global as Record<string, unknown>).suppressLogs = false;
  return commandBrokerSetup(args, selection);
}

async function commandDoctor(args: string[]) {
  if (hasFlag(args, '--deep') || args[0] === 'deep' || args[0] === 'system') {
    let runSystemDoctor: (opts: { deep: boolean; noNetwork: boolean }) => Promise<any>;
    let renderDoctorTerminal: ((payload: any) => string) | undefined;
    try {
      ({ runSystemDoctor, renderDoctorTerminal } = require('./system_doctor.ts'));
    } catch (err) {
      console.error(`Deep system diagnostics failed to load: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
    const noNetwork = hasFlag(args, '--no-network');
    const payload = await runSystemDoctor({ deep: true, noNetwork });
    if (hasFlag(args, '--json')) {
      printPayload(payload, args);
    } else if (typeof renderDoctorTerminal === 'function') {
      console.log(renderDoctorTerminal(payload));
    } else {
      printPayload(payload, args);
    }
    return payload.ok ? 0 : 1;
  }

  if (args[0] === 'alpaca' && hasFlag(args, '--paper-auth')) {
    const configured = redactedSettings(process.env).report;
    const payload = hasFlag(args, '--no-network')
      ? {
        ok: false,
        type: 'alpaca_paper_auth_diagnostic',
        ...configured,
        paths: ['raw_http', 'sdk'].map((path_kind) => ({
          ...configured,
          path_kind,
          outcome: 'not_attempted',
          http_status: null,
          error_code: 'network_probe_disabled',
          latency_ms: 0,
        })),
      }
      : await runAlpacaPaperAuthDiagnostic();
    printPayload(payload, args);
    return payload.ok ? 0 : 1;
  }

  const section = args[0] && ['runtime', 'data', 'cluster'].includes(args[0]) ? args[0] : null;
  if (section === 'cluster') {
    const snapshot = await collectClusterHealthSnapshot(undefined, 1500);
    const { report } = snapshot;
    const payload = {
      ok: report.ok,
      section: 'cluster',
      command: 'doctor',
      node_id: snapshot.node_id,
      priority: snapshot.priority,
      role: snapshot.role,
      is_leader: snapshot.is_leader,
      leader: snapshot.leader,
      nodes: snapshot.nodes,
      remote_peers: snapshot.remote_peers,
      report,
    };
    if (hasFlag(args, '--json')) {
      printPayload(payload, args);
    } else {
      pageText(renderClusterDoctorLines(snapshot).join('\n'), args);
    }
    return report.ok ? 0 : 1;
  }

  if (section === 'runtime') {
    const payload = collectRuntimeHealthSnapshot(utils.REPO_ROOT);
    printPayload(payload, args);
    if (!hasFlag(args, '--json')) {
      pageText([
        `${A.B_CYAN}Runtime Doctor${A.RESET}`,
        A.GRAY + '='.repeat(72) + A.RESET,
        `  Node: ${payload.node}`,
        `  Platform: ${payload.platform}`,
        `  CLI: ${payload.cli_entry}`,
        `  Gateway launcher: ${payload.gateway_launcher ? 'present' : 'missing'}`,
        `  node_modules: ${payload.node_modules ? 'present' : 'missing'}`,
      ].join('\n'), args);
    }
    return payload.ok ? 0 : 1;
  }

  if (section === 'data') {
    const payload = collectDataStorageSnapshot(utils.REPO_ROOT, { ensurePaperTrading: true });
    printPayload(payload, args);
    if (!hasFlag(args, '--json')) {
      pageText([
        `${A.B_CYAN}Data Doctor${A.RESET}`,
        A.GRAY + '='.repeat(72) + A.RESET,
        `  Storage root: ${payload.storage_root}`,
        `  Paper trading: ${payload.paper_trading.path}`,
        `  Writable: ${payload.writable ? 'yes' : 'no'}`,
      ].join('\n'), args);
    }
    return payload.ok ? 0 : 1;
  }

  const probeNetwork = !hasFlag(args, '--no-network');
  const broker = args[0] && getBrokerSpec(args[0]) ? args[0] : null;
  const targets = (broker ? [broker] : listBrokers()) as string[];
  const reports: SetupBrokerReport[] = [];
  const scanValues: Record<string, string> = {};

  for (const name of targets) {
    const spec = getBrokerSpec(name) as SetupBrokerSpec | null;
    if (!spec) continue;
    const report = buildBrokerReport(name, process.env) as SetupBrokerReport;
    for (const field of report.fields || []) {
      if (!field.secret) continue;
      const rawValue = getEnvValue(process.env, [field.key, ...(spec.fields.find((candidate) => candidate.key === field.key)?.aliases || [])]);
      if (rawValue) {
        scanValues[field.key] = rawValue;
      }
    }
    if (probeNetwork && report.host) {
      report.reachability = await require('../../../../backend/execution/brokers/common.ts').probeUrl(report.host);
    } else {
      report.reachability = { attempted: false, ok: null, reason: 'skipped' };
    }
    reports.push(report);
  }

  const secretScan = scanTrackedFilesForSecrets(scanValues);

  const payload = {
    ok: reports.every((report) => report.ok && (report.reachability?.ok !== false)),
    env_path: path.join(utils.REPO_ROOT, '.env'),
    node: process.version,
    platform: process.platform,
    brokers: reports,
    secret_scan: secretScan,
  };

  printPayload(payload, args);
  if (!hasFlag(args, '--json')) {
    const lines = [
      `${A.B_CYAN}Local-first Doctor${A.RESET}`,
      A.GRAY + '='.repeat(72) + A.RESET,
      `  Node: ${process.version}`,
      `  Platform: ${process.platform}`,
      `  Env: ${payload.env_path}`,
      '',
    ];
    for (const report of reports) {
      const status = report.ok ? A.GREEN + 'OK' + A.RESET : A.YELLOW + 'MISSING' + A.RESET;
      lines.push(`  ${report.display_name}: ${status}`);
      if (report.missing?.length) lines.push(`      Missing: ${report.missing.join(', ')}`);
      if (report.reachability?.attempted) {
        const reach = report.reachability.ok ? A.GREEN + 'REACHABLE' + A.RESET : A.RED + 'UNREACHABLE' + A.RESET;
        lines.push(`      Endpoint: ${reach}`);
      }
    }
    lines.push('');
    lines.push(`  Secret scan: ${secretScan.ok ? 'clean' : 'hits detected'}`);
    if (!secretScan.ok) {
      secretScan.hits.forEach((hit) => lines.push(`      ${hit.key}: ${hit.count} tracked matches`));
    }
    pageText(lines.join('\n'), args);
  }
  return payload.ok ? 0 : 1;
}

module.exports = {
  commandSetup,
  commandDoctor,
  scanTrackedFilesForSecrets,
};


