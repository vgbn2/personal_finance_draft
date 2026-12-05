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

function capture(command: string, args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

function commandExists(command: string): boolean {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(probe, [command], { encoding: 'utf8', stdio: 'ignore' }).status === 0;
}

function readFlagValue(args: string[], name: string): string | null {
  const prefix = `${name}=`;
  const inline = args.find((a) => a.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1] ?? null;
  return null;
}

function parseUpdateArgs(args: string[] = []): ParsedUpdateArgs {
  const modeRaw = (readFlagValue(args, '--mode') || 'auto').toLowerCase();
  if (modeRaw !== 'auto' && modeRaw !== 'dev' && modeRaw !== 'ct') {
    throw new Error(`Unsupported update mode "${modeRaw}"; expected auto, dev, or ct`);
  }
  return {
    check: args.includes('--check') || args.includes('--dry-run'),
    json: args.includes('--json'),
    help: args.includes('--help') || args.includes('-h'),
    mode: modeRaw,
    version: readFlagValue(args, '--version'),
    repoSlug: readFlagValue(args, '--repo') || process.env.SOVEREIGN_REPO_SLUG || DEFAULT_REPO_SLUG,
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
  const hasCompose = typeof probe.hasCompose === 'boolean'
    ? probe.hasCompose
    : fs.existsSync(path.join(cwd, 'infra', 'docker', 'docker-compose.yml'));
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
  const latestLocalTag = getLatestLocalReleaseTag(cwd);
  const targetTag = options.version || latestLocalTag || currentVersion;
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
    error: 'Host self-update is disabled in-CLI; run `update --check --json` to inspect readiness or use backend/scripts/ops/promote_release.sh.',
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
  getLatestLocalReleaseTag,
  runUpdateCheck,
  commandUpdate,
};
