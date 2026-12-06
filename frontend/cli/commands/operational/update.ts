const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const utils = require('../../lib/utils.ts') as {
  REPO_ROOT: string;
  hasFlag: (args: string[], flag: string) => boolean;
  printPayload: (payload: unknown, args: string[]) => void;
};

const DEFAULT_REPO_SLUG = 'vgbn2/personal_finance_draft';

export type UpdateMode = 'auto' | 'dev' | 'ct';

export interface ParsedUpdateArgs {
  check: boolean;
  json: boolean;
  help: boolean;
  mode: UpdateMode;
  version: string | null;
  repoSlug: string;
}

export interface UpdateCheckReport {
  ok: boolean;
  command: 'update';
  check_only: true;
  host_mutation: false;
  mode: 'dev' | 'ct';
  current_version: string | null;
  target_tag: string | null;
  image_ref: string;
  git: {
    branch: string;
    dirty: boolean;
  };
}

function capture(
  command: string,
  args: string[],
  cwd: string,
  options: { timeout?: number; env?: NodeJS.ProcessEnv } = {},
): { status: number | null; stdout: string; stderr: string } {
  // What: Synchronous subprocess output capture with shell disabled.
  // Does: Runs `command` with explicit `args` and `shell: false`, returning exit status, stdout, and stderr.
  // Why: Prevents OS shell interpolation of arguments or environment-derived strings (CodeQL #45 class).
  const res = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options.timeout,
    env: options.env,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

function commandExists(command: string): boolean {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(probe, [command], { encoding: 'utf8', shell: false, stdio: 'ignore' }).status === 0;
}

// What: Strict argument parser for `sv update`.
// Does: Validates known boolean and value flags (--check, --dry-run, --json, --help/-h, --mode, --version, --repo) and rejects unknown flags or arguments.
// Why: Silently ignoring unknown flags masks typos and causes operators to run unintended update checks or modes.
function parseUpdateArgs(args: string[] = []): ParsedUpdateArgs {
  let check = false;
  let json = false;
  let help = false;
  let modeRaw = 'auto';
  let version: string | null = null;
  let repoSlugRaw: string | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--check' || arg === '--dry-run') {
      check = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--mode' || arg.startsWith('--mode=')) {
      const val = arg.startsWith('--mode=') ? arg.slice('--mode='.length) : (args[++i] ?? '');
      if (!val.trim()) throw new Error('Missing value for --mode');
      modeRaw = val.trim().toLowerCase();
      continue;
    }
    if (arg === '--version' || arg.startsWith('--version=')) {
      const val = arg.startsWith('--version=') ? arg.slice('--version='.length) : (args[++i] ?? '');
      if (!val.trim()) throw new Error('Missing value for --version');
      version = val.trim();
      continue;
    }
    if (arg === '--repo' || arg.startsWith('--repo=')) {
      const val = arg.startsWith('--repo=') ? arg.slice('--repo='.length) : (args[++i] ?? '');
      if (!val.trim()) throw new Error('Missing value for --repo');
      repoSlugRaw = val.trim();
      continue;
    }
    throw new Error(`Unknown or unexpected argument: ${arg}`);
  }

  if (modeRaw !== 'auto' && modeRaw !== 'dev' && modeRaw !== 'ct') {
    throw new Error(`Unsupported update mode "${modeRaw}"; expected auto, dev, or ct`);
  }
  return {
    check,
    json,
    help,
    mode: modeRaw,
    version,
    repoSlug: repoSlugRaw || process.env.SOVEREIGN_REPO_SLUG || DEFAULT_REPO_SLUG,
  };
}

function detectUpdateMode(
  options: { mode?: UpdateMode } = {},
  probe: { env?: NodeJS.ProcessEnv; hasCmake?: boolean; hasCompose?: boolean; cwd?: string } = {},
): 'dev' | 'ct' {
  if (options.mode && options.mode !== 'auto') return options.mode;
  const env = probe.env || process.env;
  if (env.SOVEREIGN_DEPLOYMENT_PROFILE === 'central-host') return 'ct';
  const hasCmake = typeof probe.hasCmake === 'boolean' ? probe.hasCmake : commandExists('cmake');
  const cwd = probe.cwd || utils.REPO_ROOT;
  // What: Detect Compose presence from the canonical root layout or legacy infra/docker fallback.
  // Does: Checks `docker-compose.yml` at `cwd` first, then `infra/docker/docker-compose.yml` when `probe.hasCompose` is unset.
  // Why: Root `docker-compose.yml` is the canonical Compose definition while legacy installs may still hold `infra/docker/docker-compose.yml`.
  const hasCompose = typeof probe.hasCompose === 'boolean'
    ? probe.hasCompose
    : fs.existsSync(path.join(cwd, 'docker-compose.yml')) || fs.existsSync(path.join(cwd, 'infra', 'docker', 'docker-compose.yml'));
  if (!hasCmake && hasCompose) return 'ct';
  return 'dev';
}

function resolveGhcrImageRef(tag: string | null, repoSlug: string = DEFAULT_REPO_SLUG): string {
  const cleanTag = String(tag || 'latest').trim();
  const normalizedSlug = String(repoSlug || DEFAULT_REPO_SLUG).trim().toLowerCase();
  return `ghcr.io/${normalizedSlug}:${cleanTag}`;
}

function parseSemverTag(tag: string | null): [number, number, number] | null {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag || '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemverTags(a: string, b: string): number {
  const pa = parseSemverTag(a);
  const pb = parseSemverTag(b);
  if (!pa || !pb) return 0;
  if (pa[0] !== pb[0]) return pa[0] - pb[0];
  if (pa[1] !== pb[1]) return pa[1] - pb[1];
  return pa[2] - pb[2];
}

// What: Remote release tag resolver querying `origin`.
// Does: Lists semver release tags from `git ls-remote --tags --refs origin` with non-interactive prompt suppression and a 3s timeout, returning the highest semver tag or null offline.
// Why: Local git tags may lag behind `origin`; checking `origin` first ensures `sv update --check` surfaces upstream releases while still degrading gracefully offline.
function getLatestOriginReleaseTag(cwd: string = utils.REPO_ROOT): string | null {
  const res = capture('git', ['ls-remote', '--tags', '--refs', 'origin', 'v[0-9]*.[0-9]*.[0-9]*'], cwd, {
    timeout: 3000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (res.status !== 0) return null;
  const tags = res.stdout
    .split(/\r?\n/)
    .map((line) => {
      const match = /\trefs\/tags\/(v\d+\.\d+\.\d+)$/.exec(line.trim());
      return match ? match[1] : null;
    })
    .filter((tag): tag is string => Boolean(tag && parseSemverTag(tag)))
    .sort(compareSemverTags);
  return tags.at(-1) || null;
}

function getLatestLocalReleaseTag(cwd: string = utils.REPO_ROOT): string | null {
  const res = capture('git', ['tag', '-l', 'v[0-9]*.[0-9]*.[0-9]*'], cwd);
  if (res.status !== 0) return null;
  const tags = res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((tag) => Boolean(parseSemverTag(tag)))
    .sort(compareSemverTags);
  return tags.at(-1) || null;
}

function readPackageVersion(cwd: string = utils.REPO_ROOT): string | null {
  try {
    const raw = fs.readFileSync(path.join(cwd, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw) as { version?: unknown };
    if (typeof pkg.version !== 'string' || !pkg.version.trim()) return null;
    return `v${pkg.version.trim().replace(/^v/, '')}`;
  } catch {
    return null;
  }
}

function inspectGitState(cwd: string = utils.REPO_ROOT): { branch: string; dirty: boolean } {
  const branchRes = capture('git', ['branch', '--show-current'], cwd);
  const statusRes = capture('git', ['status', '--porcelain'], cwd);
  return {
    branch: branchRes.status === 0 ? (branchRes.stdout.trim() || 'detached') : 'unknown',
    dirty: statusRes.status === 0 ? statusRes.stdout.trim().length > 0 : false,
  };
}

function runUpdateCheck(options: Partial<ParsedUpdateArgs> = {}, cwd: string = utils.REPO_ROOT): UpdateCheckReport {
  const currentVersion = readPackageVersion(cwd);
  const targetTag = options.version || getLatestOriginReleaseTag(cwd) || getLatestLocalReleaseTag(cwd) || currentVersion;
  const mode = detectUpdateMode(options, { cwd });
  const git = inspectGitState(cwd);
  const imageRef = resolveGhcrImageRef(targetTag, options.repoSlug || DEFAULT_REPO_SLUG);
  return {
    ok: true,
    command: 'update',
    check_only: true,
    host_mutation: false,
    mode,
    current_version: currentVersion,
    target_tag: targetTag,
    image_ref: imageRef,
    git,
  };
}

async function commandUpdate(args: string[] = []): Promise<number> {
  let parsed: ParsedUpdateArgs;
  try {
    parsed = parseUpdateArgs(args);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    utils.printPayload({ ok: false, command: 'update', host_mutation: false, error: message }, args);
    return 1;
  }

  if (parsed.help) {
    process.stdout.write('Usage: sv update --check [--json] [--mode=auto|dev|ct] [--version=vX.Y.Z] [--repo=owner/repo]\n');
    return 0;
  }

  if (parsed.check) {
    const report = runUpdateCheck(parsed, utils.REPO_ROOT);
    if (utils.hasFlag(args, '--json')) {
      utils.printPayload(report, args);
    } else {
      process.stdout.write(
        `Update check (${report.mode}): current=${report.current_version || 'unknown'} target=${report.target_tag || 'unknown'} image=${report.image_ref} branch=${report.git.branch} dirty=${report.git.dirty}\n`,
      );
    }
    return 0;
  }

  const blocked = {
    ok: false,
    command: 'update',
    host_mutation: false,
    error: 'Host self-update is disabled in-CLI; run `update --check --json` to inspect readiness or use backend/scripts/ops/operator_promote.sh.',
  };
  if (utils.hasFlag(args, '--json')) {
    utils.printPayload(blocked, args);
  } else {
    console.error(blocked.error);
  }
  return 1;
}

module.exports = {
  parseUpdateArgs,
  detectUpdateMode,
  resolveGhcrImageRef,
  compareSemverTags,
  getLatestOriginReleaseTag,
  getLatestLocalReleaseTag,
  runUpdateCheck,
  commandUpdate,
};
