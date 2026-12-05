const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const paths = require('../../../../backend/services/runtime/paths.ts') as {
  REPO_ROOT: string;
  STORAGE_DATA_DIR: string;
  STORAGE_TS_DIR: string;
  findBackendBinary: () => string | null;
};
const bridge = require('../../../../backend/services/runtime/backend_bridge.ts') as {
  backendAvailable: () => boolean;
};
const brokers = require('../../../../backend/execution/brokers/index.ts') as {
  listBrokers: () => string[];
  buildBrokerReport: (name: string, env: NodeJS.ProcessEnv) => {
    ok: boolean;
    broker: string;
    display_name?: string;
    missing?: string[];
  };
};
const {
  collectDataStorageSnapshot,
  collectRuntimeHealthSnapshot,
} = require('./operational_diagnostics.ts') as {
  collectDataStorageSnapshot: (
    repoRoot?: string,
    options?: { storageDataDir?: string; ensurePaperTrading?: boolean },
  ) => {
    storage_root: string;
    binary_ts: { path: string; exists: boolean };
    json_cache: { path: string; exists: boolean };
  };
  collectRuntimeHealthSnapshot: (repoRoot?: string) => {
    node: string;
    platform: NodeJS.Platform;
    repo_root: string;
  };
};

const MAX_SAFE_JSON_CACHE_BYTES = 10 * 1024 * 1024;

export interface StorageSubsystemReport {
  ok: boolean;
  active_storage_format: 'binary_ts' | 'json_cache';
  storage_data_dir: string;
  binary_ts: {
    path: string;
    exists: boolean;
    file_count: number;
    total_size_mb: number;
  };
  json_cache: {
    path: string;
    exists: boolean;
    file_count: number;
    total_size_mb: number;
  };
  anti_oom_gate: {
    passed: boolean;
    max_safe_bytes: number;
    oversized_files: Array<{ path: string; size_bytes: number }>;
    orphaned_tmp_files: Array<{ path: string; size_bytes: number }>;
  };
  issues: string[];
  warnings: string[];
}

export interface BackendEngineReport {
  ok: boolean;
  active_engine: string;
  cpp_binary_path: string | null;
  cpp_binary_executable: boolean;
  cpp_disabled_by_env: boolean;
  issues: string[];
  warnings: string[];
}

export interface StubAndMockReport {
  ok: boolean;
  live_trading: boolean;
  execution_authorized: boolean;
  active_mocks: Array<{ env: string; value: string; description: string }>;
  issues: string[];
  warnings: string[];
}

export interface SystemDoctorReport {
  ok: boolean;
  deep: boolean;
  no_network: boolean;
  timestamp: string;
  verdict: 'HEALTHY' | 'NEEDS_ATTENTION';
  critical_issues_count: number;
  warnings_count: number;
  storage: StorageSubsystemReport;
  backend_engine: BackendEngineReport;
  stub_and_mock_gates: StubAndMockReport;
  brokers: Array<{
    broker: string;
    display_name?: string;
    ok: boolean;
    missing: string[];
  }>;
  runtime: {
    node: string;
    platform: NodeJS.Platform;
    repo_root: string;
  };
  issues: string[];
  warnings: string[];
}

function toMb(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function checkStorageSubsystem(options: { storageDataDir?: string; repoRoot?: string } = {}): StorageSubsystemReport {
  const repoRoot = options.repoRoot || paths.REPO_ROOT;
  const storageSnapshot = collectDataStorageSnapshot(options.repoRoot, {
    ...(options.storageDataDir ? { storageDataDir: options.storageDataDir } : {}),
    ensurePaperTrading: false,
  });
  const storageDataDir = storageSnapshot.storage_root;
  const tsDir = storageSnapshot.binary_ts.path;
  const cacheDir = storageSnapshot.json_cache.path;

  const issues: string[] = [];
  const warnings: string[] = [];

  let tsFileCount = 0;
  let tsTotalBytes = 0;
  const tsExists = storageSnapshot.binary_ts.exists;
  if (tsExists) {
    try {
      for (const entry of fs.readdirSync(tsDir)) {
        if (!entry.endsWith('.bin')) continue;
        const st = fs.statSync(path.join(tsDir, entry));
        if (st.isFile()) {
          tsFileCount += 1;
          tsTotalBytes += st.size;
        }
      }
    } catch (err) {
      issues.push(`Failed to read binary TS directory: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    warnings.push(`Binary TS directory missing at: ${tsDir}`);
  }

  let jsonFileCount = 0;
  let jsonTotalBytes = 0;
  const oversizedFiles: Array<{ path: string; size_bytes: number }> = [];
  const orphanedTmpFiles: Array<{ path: string; size_bytes: number }> = [];
  const cacheExists = storageSnapshot.json_cache.exists;

  function scanCache(dir: string): void {
    if (!fs.existsSync(dir)) return;
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          scanCache(full);
        } else if (ent.isFile()) {
          const st = fs.statSync(full);
          const rel = path.relative(repoRoot, full) || full;
          if (ent.name.includes('.tmp')) {
            orphanedTmpFiles.push({ path: rel, size_bytes: st.size });
          } else if (ent.name.endsWith('.json')) {
            jsonFileCount += 1;
            jsonTotalBytes += st.size;
            if (st.size > MAX_SAFE_JSON_CACHE_BYTES) {
              oversizedFiles.push({ path: rel, size_bytes: st.size });
            }
          }
        }
      }
    } catch (err) {
      issues.push(`Failed to scan cache dir ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (cacheExists) {
    scanCache(cacheDir);
  }

  if (oversizedFiles.length > 0) {
    warnings.push(`Detected ${oversizedFiles.length} oversized JSON cache file(s) (>10MB)`);
  }
  if (orphanedTmpFiles.length > 0) {
    warnings.push(`Detected ${orphanedTmpFiles.length} orphaned .tmp cache file(s)`);
  }

  return {
    ok: issues.length === 0,
    active_storage_format: tsFileCount > 0 ? 'binary_ts' : 'json_cache',
    storage_data_dir: storageDataDir,
    binary_ts: {
      path: tsDir,
      exists: tsExists,
      file_count: tsFileCount,
      total_size_mb: toMb(tsTotalBytes),
    },
    json_cache: {
      path: cacheDir,
      exists: cacheExists,
      file_count: jsonFileCount,
      total_size_mb: toMb(jsonTotalBytes),
    },
    anti_oom_gate: {
      passed: oversizedFiles.length === 0,
      max_safe_bytes: MAX_SAFE_JSON_CACHE_BYTES,
      oversized_files: oversizedFiles,
      orphaned_tmp_files: orphanedTmpFiles,
    },
    issues,
    warnings,
  };
}

function checkBackendEngine(): BackendEngineReport {
  const issues: string[] = [];
  const warnings: string[] = [];
  const disabled = process.env.SOVEREIGN_DISABLE_CPP === '1' || process.env.SOVEREIGN_DISABLE_CPP === 'true';
  const binaryPath = paths.findBackendBinary();

  let activeEngine = 'js-fallback';
  let binaryExecutable = false;

  if (disabled) {
    warnings.push('C++ backend explicitly disabled via SOVEREIGN_DISABLE_CPP');
    activeEngine = 'js-fallback (explicit)';
  } else if (binaryPath && fs.existsSync(binaryPath)) {
    try {
      const res = spawnSync(binaryPath, ['--help'], {
        cwd: paths.REPO_ROOT,
        encoding: 'utf8',
        timeout: 3000,
      });
      if (res.status === 0 || (res.stdout && (res.stdout.includes('Sovereign') || res.stdout.includes('Usage')))) {
        binaryExecutable = true;
        activeEngine = 'native-cpp20';
      } else {
        issues.push(`C++ binary at ${binaryPath} exited with status ${res.status}`);
        activeEngine = 'native-cpp20 (execution failed)';
      }
    } catch (err) {
      issues.push(`Failed to execute C++ binary: ${err instanceof Error ? err.message : String(err)}`);
      activeEngine = 'js-fallback';
    }
  } else if (bridge.backendAvailable()) {
    activeEngine = 'native-cpp20';
    binaryExecutable = true;
  } else {
    warnings.push('Native C++ binary (sovereign_wealth) not found; using JS fallback');
    activeEngine = 'js-fallback';
  }

  return {
    ok: issues.length === 0,
    active_engine: activeEngine,
    cpp_binary_path: binaryPath ? path.relative(paths.REPO_ROOT, binaryPath) : null,
    cpp_binary_executable: binaryExecutable,
    cpp_disabled_by_env: disabled,
    issues,
    warnings,
  };
}

function checkStubsAndMocks(env: NodeJS.ProcessEnv = process.env): StubAndMockReport {
  const issues: string[] = [];
  const warnings: string[] = [];
  const activeMocks: Array<{ env: string; value: string; description: string }> = [];
  const liveTrading = env.LIVE_TRADING === 'true';
  const executionAuthorized = env.SOVEREIGN_EXECUTION_AUTHORIZED === 'true';

  const mockFlags: Array<[string, string]> = [
    ['SOVEREIGN_MOCK_ENV', 'Mock environment active'],
    ['MOCK_MARKET_DATA', 'Simulated market data injection'],
    ['ALPACA_PAPER_SIMULATE_IF_MISSING', 'Alpaca silent mock fallback'],
    ['POLYMARKET_SIMULATE_IF_MISSING', 'Polymarket silent mock fallback'],
    ['GATE_IO_SIMULATE_IF_MISSING', 'Gate.io silent mock fallback'],
  ];

  for (const [key, description] of mockFlags) {
    const val = env[key];
    if (val === 'true' || val === '1') {
      activeMocks.push({ env: key, value: val, description });
      if (liveTrading) {
        issues.push(`CRITICAL: Mock flag ${key}=${val} is active while LIVE_TRADING=true`);
      } else {
        warnings.push(`Mock active: ${key}=${val} (${description})`);
      }
    }
  }

  if (liveTrading && !executionAuthorized) {
    warnings.push('LIVE_TRADING is true while SOVEREIGN_EXECUTION_AUTHORIZED is false');
  }

  return {
    ok: issues.length === 0,
    live_trading: liveTrading,
    execution_authorized: executionAuthorized,
    active_mocks: activeMocks,
    issues,
    warnings,
  };
}

async function runSystemDoctor(
  options: { deep?: boolean; noNetwork?: boolean; storageDataDir?: string } = {},
): Promise<SystemDoctorReport> {
  const deep = options.deep !== false;
  const noNetwork = options.noNetwork === true;
  const storage = checkStorageSubsystem({
    ...(options.storageDataDir ? { storageDataDir: options.storageDataDir } : {}),
  });
  const backendEngine = checkBackendEngine();
  const stubAndMockGates = checkStubsAndMocks();
  const brokerReports = brokers.listBrokers().map((name) => {
    const report = brokers.buildBrokerReport(name, process.env);
    return {
      broker: report.broker,
      ...(report.display_name ? { display_name: report.display_name } : {}),
      ok: report.ok,
      missing: Array.isArray(report.missing) ? report.missing : [],
    };
  });

  const issues = [
    ...storage.issues,
    ...backendEngine.issues,
    ...stubAndMockGates.issues,
  ];
  const warnings = [
    ...storage.warnings,
    ...backendEngine.warnings,
    ...stubAndMockGates.warnings,
  ];
  const ok = issues.length === 0;

  const runtimeSnapshot = collectRuntimeHealthSnapshot(paths.REPO_ROOT);
  return {
    ok,
    deep,
    no_network: noNetwork,
    timestamp: new Date().toISOString(),
    verdict: ok ? 'HEALTHY' : 'NEEDS_ATTENTION',
    critical_issues_count: issues.length,
    warnings_count: warnings.length,
    storage,
    backend_engine: backendEngine,
    stub_and_mock_gates: stubAndMockGates,
    brokers: brokerReports,
    runtime: {
      node: runtimeSnapshot.node,
      platform: runtimeSnapshot.platform,
      repo_root: runtimeSnapshot.repo_root,
    },
    issues,
    warnings,
  };
}

function renderDoctorTerminal(payload: SystemDoctorReport): string {
  const lines = [
    '=== SOVEREIGN SYSTEM DOCTOR ===',
    `Verdict:   ${payload.verdict} (${payload.critical_issues_count} issues, ${payload.warnings_count} warnings)`,
    `Engine:    ${payload.backend_engine.active_engine}`,
    `Storage:   ${payload.storage.active_storage_format} (${payload.storage.binary_ts.file_count} .bin, ${payload.storage.json_cache.file_count} .json) | Anti-OOM: ${payload.storage.anti_oom_gate.passed ? 'PASS' : 'WARN'}`,
    `Mocks:     ${payload.stub_and_mock_gates.active_mocks.length ? payload.stub_and_mock_gates.active_mocks.map((m) => m.env).join(', ') : 'none'}`,
  ];
  if (payload.issues.length > 0) {
    lines.push('Issues:');
    for (const issue of payload.issues) lines.push(`  - ${issue}`);
  }
  if (payload.warnings.length > 0) {
    lines.push('Warnings:');
    for (const warning of payload.warnings) lines.push(`  - ${warning}`);
  }
  return lines.join('\n');
}

module.exports = {
  checkStorageSubsystem,
  checkBackendEngine,
  checkStubsAndMocks,
  runSystemDoctor,
  renderDoctorTerminal,
};
