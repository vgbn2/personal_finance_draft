#!/usr/bin/env node
'use strict';

/**
 * Sovereign Package-Manager Style Update & Fix Synchronizer
 *
 * Usage:
 *   ./sv update [--check] [--json] [--mode=auto|dev|ct] [--version=vX.Y.Z]
 *               [--rollback] [--with-tools] [--remote] [--quant] [--from-source]
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_REPO_SLUG = 'vgbn2/personal_finance_draft';
const RELEASE_STATE_REL = path.join('.git', 'sovereign-last-release.json');

function capture(command, args, cwd = REPO_ROOT) {
  return spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function commandExists(command) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(probe, [command], { encoding: 'utf8', stdio: 'ignore' }).status === 0;
}

function run(command, args, options = {}) {
  const label = options.label || `${command} ${args.join(' ')}`;
  console.log(`\x1b[36m▶ [${label}]\x1b[0m`);
  const res = spawnSync(command, args, {
    cwd: options.cwd || REPO_ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...options.env },
    shell: process.platform === 'win32' && (command === 'npm' || command === 'npx'),
  });
  if (res.status !== 0 && options.fatal !== false) {
    console.error(`\x1b[31m✖ Failed: ${label} (exit code ${res.status})\x1b[0m`);
    process.exit(res.status || 1);
  }
  return res.status === 0;
}

function readFlagValue(args, name) {
  const prefix = `${name}=`;
  const inline = args.find((a) => a.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return null;
}

function parseUpdateArgs(args = []) {
  const mode = (readFlagValue(args, '--mode') || 'auto').toLowerCase();
  if (!['auto', 'dev', 'ct'].includes(mode)) {
    throw new Error(`Unsupported update mode "${mode}"; expected auto, dev, or ct`);
  }
  return {
    check: args.includes('--check'),
    json: args.includes('--json'),
    mode,
    version: readFlagValue(args, '--version'),
    rollback: args.includes('--rollback'),
    withTools: args.includes('--with-tools'),
    remote: args.includes('--remote') || args.includes('-r'),
    quant: args.includes('--quant') || args.includes('-q'),
    fromSource: args.includes('--from-source'),
    repoSlug: readFlagValue(args, '--repo') || process.env.SOVEREIGN_REPO_SLUG || DEFAULT_REPO_SLUG,
  };
}

// 1. What is it? Host-role detector for `sv update` mode selection.
// 2. What does it do? Distinguishes container/runtime hosts without CMake (`ct`) from developer workstations (`dev`).
// 3. Why is it needed? Prevents `sv update` from running `cmake` / dev builds on runtime CTs while preserving full local builds on dev machines.
function detectUpdateMode(options = {}, probe = {}) {
  if (options.mode && options.mode !== 'auto') return options.mode;
  const env = probe.env || process.env;
  if (env.SOVEREIGN_DEPLOYMENT_PROFILE === 'central-host') return 'ct';
  const hasCmake = typeof probe.hasCmake === 'boolean' ? probe.hasCmake : commandExists('cmake');
  const hasCompose = typeof probe.hasCompose === 'boolean'
    ? probe.hasCompose
    : fs.existsSync(path.join(probe.cwd || REPO_ROOT, 'infra', 'docker', 'docker-compose.yml'));
  if (!hasCmake && hasCompose) return 'ct';
  return 'dev';
}

function resolveGhcrImageRef(tag, repoSlug = DEFAULT_REPO_SLUG) {
  const cleanTag = String(tag || 'latest').trim();
  const normalizedSlug = String(repoSlug || DEFAULT_REPO_SLUG).trim().toLowerCase();
  return `ghcr.io/${normalizedSlug}:${cleanTag}`;
}

function parseSemverTag(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag || '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemverTags(a, b) {
  const pa = parseSemverTag(a);
  const pb = parseSemverTag(b);
  if (!pa || !pb) return 0;
  if (pa[0] !== pb[0]) return pa[0] - pb[0];
  if (pa[1] !== pb[1]) return pa[1] - pb[1];
  return pa[2] - pb[2];
}

function getLatestReleaseTag(cwd = REPO_ROOT) {
  const remoteRes = capture('git', ['ls-remote', '--tags', '--refs', 'origin', 'v[0-9]*.[0-9]*.[0-9]*'], cwd);
  const lines = remoteRes.status === 0
    ? remoteRes.stdout.split(/\r?\n/).filter(Boolean)
    : capture('git', ['tag', '-l', 'v[0-9]*.[0-9]*.[0-9]*'], cwd).stdout.split(/\r?\n/).filter(Boolean);
  const tags = lines
    .map((line) => line.replace(/^.*refs\/tags\//, '').trim())
    .filter((tag) => Boolean(parseSemverTag(tag)))
    .sort(compareSemverTags);
  return tags.at(-1) || null;
}

function readPackageVersion(cwd = REPO_ROOT) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    return pkg.version ? `v${String(pkg.version).replace(/^v/, '')}` : null;
  } catch {
    return null;
  }
}

function inspectGitState(cwd = REPO_ROOT) {
  const branch = capture('git', ['branch', '--show-current'], cwd).stdout.trim() || 'detached';
  const status = capture('git', ['status', '--porcelain'], cwd).stdout.trim();
  return { branch, dirty: status.length > 0 };
}

function inspectTools() {
  const opencodePath = commandExists('opencode')
    ? 'opencode'
    : path.join(process.env.HOME || '', '.opencode', 'bin', 'opencode');
  const opencodeInstalled = opencodePath === 'opencode' || fs.existsSync(opencodePath);
  const opencodeVersion = opencodeInstalled ? capture(opencodePath, ['--version']).stdout.trim() : null;
  const nineRouterInstalled = commandExists('9router');
  return {
    opencode: { installed: opencodeInstalled, version: opencodeVersion },
    nineRouter: { installed: nineRouterInstalled },
    codexExcluded: true,
  };
}

function runCheck(options = {}, cwd = REPO_ROOT) {
  const currentVersion = readPackageVersion(cwd);
  const latestTag = getLatestReleaseTag(cwd);
  const targetTag = options.version || latestTag || currentVersion;
  const mode = detectUpdateMode(options, { cwd });
  const gitState = inspectGitState(cwd);
  const tools = inspectTools();
  const updateAvailable = Boolean(currentVersion && targetTag && compareSemverTags(targetTag, currentVersion) > 0);
  const report = {
    ok: true,
    currentVersion,
    latestTag,
    targetTag,
    updateAvailable,
    mode,
    ghcrImage: resolveGhcrImageRef(targetTag, options.repoSlug),
    gitBranch: gitState.branch,
    gitDirty: gitState.dirty,
    tools,
  };
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report;
  }
  console.log(`Sovereign: ${currentVersion || 'unknown'} -> target ${targetTag || 'unknown'} (updateAvailable=${updateAvailable})`);
  console.log(`Mode: ${mode} | Branch: ${gitState.branch} (dirty=${gitState.dirty})`);
  console.log(`GHCR: ${report.ghcrImage}`);
  console.log(`Tools: opencode=${tools.opencode.version || 'absent'}, 9router=${tools.nineRouter.installed}, codex=excluded`);
  return report;
}

function updateWorkspaces(cwd = REPO_ROOT) {
  const workspaces = [
    '.',
    'backend/api',
    'backend/execution',
    'backend/mcp_server',
    'frontend/dashboard',
  ];
  console.log('\n\x1b[35m=== Updating Workspace Dependencies ===\x1b[0m');
  for (const ws of workspaces) {
    const isRoot = ws === '.';
    run('npm', ['install', ...(isRoot ? [] : ['--prefix', ws])], {
      cwd,
      label: `npm install (${ws})`,
    });
  }
}

function ensureOpencodeBinary(cwd = REPO_ROOT) {
  console.log('\n\x1b[35m=== Checking Opencode AI Engine ===\x1b[0m');
  const binCheck = spawnSync('which', ['opencode'], { encoding: 'utf8' });
  const homeBin = path.join(process.env.HOME || '', '.opencode', 'bin', 'opencode');
  if (binCheck.status === 0 || fs.existsSync(homeBin)) {
    const bin = binCheck.status === 0 ? 'opencode' : homeBin;
    const version = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    console.log(`\x1b[32m✔ Opencode binary present: ${version.stdout?.trim() || 'installed'}\x1b[0m`);
    return;
  }
  console.log('\x1b[33m▶ Opencode not found. Installing via official install script...\x1b[0m');
  run('bash', ['-c', 'curl -fsSL https://opencode.ai/install | bash'], {
    cwd,
    label: 'Download Opencode Binary',
    fatal: false,
  });
}

// 1. What is it? Optional host-tooling updater invoked by `--with-tools`.
// 2. What does it do? Upgrades `opencode` and `9router` (when installed) while explicitly excluding `codex`.
// 3. Why is it needed? Keeps supporting host gateway/agent binaries aligned without mutating user-excluded Codex CLI installs.
function updateRelatedTools(cwd = REPO_ROOT) {
  console.log('\n\x1b[35m=== Updating Related Tooling (Codex Excluded) ===\x1b[0m');
  ensureOpencodeBinary(cwd);
  if (commandExists('opencode')) {
    run('opencode', ['upgrade'], { cwd, label: 'Upgrade OpenCode', fatal: false });
  }
  if (commandExists('9router')) {
    run('npm', ['install', '-g', '9router@latest'], { cwd, label: 'Update 9Router', fatal: false });
  }
}

function buildAll(cwd = REPO_ROOT) {
  console.log('\n\x1b[35m=== Compiling Native Core & Assets ===\x1b[0m');
  run('npm', ['run', 'native:build'], { cwd, label: 'CMake Build C++20 Core' });
  run('npm', ['run', 'build', '--prefix', 'backend/execution'], { cwd, label: 'Build Execution Gateway' });
  run('npm', ['run', 'build', '--prefix', 'backend/mcp_server'], { cwd, label: 'Build MCP Server' });
  run('npm', ['run', 'build', '--prefix', 'frontend/dashboard'], { cwd, label: 'Build Vite Frontend' });
}

function runVerification(cwd = REPO_ROOT) {
  console.log('\n\x1b[35m=== Running Integrity & Test Verification ===\x1b[0m');
  run('npm', ['run', 'test:prepare'], { cwd, label: 'Seed Fixtures & Workspace Skeleton' });
  run('npm', ['run', 'test:structure'], { cwd, label: 'Structure & Hygiene Contract' });
  run('npm', ['run', 'test:core'], { cwd, label: 'C++ Core CTest Suite' });
}

function deployRemote(options = {}, cwd = REPO_ROOT) {
  console.log('\n\x1b[35m=== Deploying to Remote CT 114 ===\x1b[0m');
  if (!options.fromSource) {
    const tag = options.version || getLatestReleaseTag(cwd) || readPackageVersion(cwd) || 'latest';
    const imageRef = resolveGhcrImageRef(tag, options.repoSlug);
    const host = process.env.SOVEREIGN_PROXMOX_HOST || 'hpdesk';
    const ct = process.env.SOVEREIGN_CT_ID || '114';
    console.log(`Target GHCR image for CT${ct} (${host}): ${imageRef}`);
    run('ssh', ['-o', 'BatchMode=yes', host, `pct exec ${ct} -- docker pull ${imageRef}`], {
      cwd,
      label: `Pull ${imageRef} on CT${ct}`,
    });
    return;
  }
  const deployArgs = ['tools/operational/sync_local_deploy.sh', '--rebuild'];
  if (options.quant) deployArgs.push('--quant');
  run('bash', deployArgs, { cwd, label: 'Sync & Rebuild CT 114 Containers (from-source)' });
}

function saveReleaseState(cwd, nextState) {
  const statePath = path.join(cwd, RELEASE_STATE_REL);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, `${JSON.stringify(nextState, null, 2)}\n`, 'utf8');
}

function readReleaseState(cwd) {
  const statePath = path.join(cwd, RELEASE_STATE_REL);
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}

function runCtUpdate(options, cwd = REPO_ROOT) {
  const prevState = readReleaseState(cwd);
  const currentVersion = readPackageVersion(cwd);
  const targetTag = options.rollback
    ? (prevState?.previousTag || null)
    : (options.version || getLatestReleaseTag(cwd) || currentVersion);
  if (!targetTag) throw new Error('No release tag resolved for CT update/rollback');

  const imageRef = resolveGhcrImageRef(targetTag, options.repoSlug);
  if (!options.fromSource) {
    run('docker', ['pull', imageRef], { cwd, label: `Pull ${imageRef}` });
  }
  saveReleaseState(cwd, {
    previousTag: currentVersion,
    currentTag: targetTag,
    imageRef,
    updatedAt: new Date().toISOString(),
  });
  const updater = path.join(cwd, 'infra', 'docker', 'update-central-host.sh');
  const gitState = inspectGitState(cwd);
  if (fs.existsSync(updater) && !gitState.dirty && fs.existsSync(path.join(cwd, '.env.central'))) {
    run('bash', [updater], {
      cwd,
      env: { SOVEREIGN_IMAGE_REF: imageRef },
      label: 'Reconcile Central Host Containers',
    });
    return;
  }
  console.log(`\x1b[33mℹ Pulled ${imageRef}; central-host clean-tree/.env.central gates not active on this host, skipping automatic compose restart.\x1b[0m`);
}

function runDevUpdate(options, cwd = REPO_ROOT) {
  const gitState = inspectGitState(cwd);
  if (!gitState.dirty && gitState.branch === 'main') {
    run('git', ['fetch', '--tags', 'origin'], { cwd, label: 'Fetch Origin Tags', fatal: false });
    run('git', ['merge', '--ff-only', 'origin/main'], { cwd, label: 'Fast-Forward main', fatal: false });
  } else {
    console.log(`\x1b[33mℹ Preserving working tree (branch=${gitState.branch}, dirty=${gitState.dirty}); skipping git pull.\x1b[0m`);
  }
  updateWorkspaces(cwd);
  ensureOpencodeBinary(cwd);
  buildAll(cwd);
  runVerification(cwd);
}

async function main(passedArgs) {
  const options = parseUpdateArgs(passedArgs || process.argv.slice(2));
  if (options.check) {
    runCheck(options, REPO_ROOT);
    return;
  }

  console.log('\x1b[1m\x1b[34m========================================================\x1b[0m');
  console.log('\x1b[1m\x1b[34m   Sovereign Platform - Package-Managed Update          \x1b[0m');
  console.log('\x1b[1m\x1b[34m========================================================\x1b[0m');

  const mode = detectUpdateMode(options, { cwd: REPO_ROOT });
  if (mode === 'ct') {
    runCtUpdate(options, REPO_ROOT);
  } else {
    runDevUpdate(options, REPO_ROOT);
  }
  if (options.withTools) updateRelatedTools(REPO_ROOT);
  if (options.remote) deployRemote(options, REPO_ROOT);

  console.log('\n\x1b[1m\x1b[32m✔ Sovereign update completed cleanly.\x1b[0m\n');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Update failed: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  main,
  parseUpdateArgs,
  detectUpdateMode,
  resolveGhcrImageRef,
  compareSemverTags,
  getLatestReleaseTag,
  runCheck,
  updateWorkspaces,
  ensureOpencodeBinary,
  updateRelatedTools,
  buildAll,
  runVerification,
  deployRemote,
};
