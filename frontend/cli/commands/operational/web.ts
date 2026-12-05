'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const http = require('node:http') as typeof import('node:http');
const https = require('node:https') as typeof import('node:https');
const path = require('node:path') as typeof import('node:path');
const { spawn, spawnSync } = require('node:child_process') as typeof import('node:child_process');

const utils = require('../../lib/utils.ts') as {
  REPO_ROOT: string;
  hasFlag: (args: string[], name: string) => boolean;
  optionValue: (args: string[], name: string, fallback?: string | null) => string | null;
  printPayload: (payload: Record<string, unknown>, args: string[]) => void;
};
const remoteClient = require('../../lib/remote_client.ts') as {
  loadRemoteConfig: (options?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }) => { baseUrl: string; configPath: string };
};

const DEFAULT_WEB_HOST = '127.0.0.1';
const DEFAULT_WEB_PORT = 8787;
const DEFAULT_WEB_URL = `http://${DEFAULT_WEB_HOST}:${DEFAULT_WEB_PORT}`;
const DEFAULT_HEALTH_TIMEOUT_MS = 5000;
const MAX_HEALTH_BODY_BYTES = 65536;

export interface WebRemoteConfig {
  baseUrl?: string | null | undefined;
}

export interface SpawnSyncLikeResult {
  status: number | null;
  stdout?: string | Buffer | null | undefined;
  stderr?: string | Buffer | null | undefined;
  error?: Error | undefined;
}

export interface SpawnChildLike {
  unref?: (() => void) | undefined;
  on?: ((event: string, listener: (...args: unknown[]) => void) => unknown) | undefined;
}

export interface WebCommandDeps {
  env?: NodeJS.ProcessEnv | undefined;
  platform?: NodeJS.Platform | undefined;
  repoRoot?: string | undefined;
  execPath?: string | undefined;
  timeoutMs?: number | undefined;
  loadRemoteConfig?: ((options?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }) => WebRemoteConfig | null | undefined) | undefined;
  spawnSync?: ((command: string, args: string[], options?: Record<string, unknown>) => SpawnSyncLikeResult) | undefined;
  spawn?: ((command: string, args: string[], options?: Record<string, unknown>) => SpawnChildLike) | undefined;
  writeStdout?: ((line: string) => void) | undefined;
  writeStderr?: ((line: string) => void) | undefined;
}

export interface ResolvedWebUrl {
  url: string;
  source: 'env' | 'remote_config' | 'default';
}

export interface WebHealthResult {
  ok: boolean;
  service: string | null;
  url: string;
  status: number;
  error?: string | undefined;
}

function readOption(args: string[], name: string): string | null {
  const prefix = `${name}=`;
  const inline = args.find((arg) => arg.startsWith(prefix));
  if (inline !== undefined) {
    return inline.slice(prefix.length);
  }
  return utils.optionValue(args, name, null);
}

// What: URL validator and normalizer for web dashboard targets.
// Does: Enforces http/https scheme without embedded credentials and strips trailing slashes, query, and hash.
// Why: Prevents malformed health-check URLs (`//health`) and blocks non-HTTP schemes (e.g., `file:` or shell payloads) from reaching OS browser openers.
function normalizeWebUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new Error('Web URL must not be empty');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid web URL: "${trimmed}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Web URL must use http or https protocol (received ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Web URL must not contain embedded credentials');
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

// What: Port parser and range validator for web server and Tailscale exposure.
// Does: Parses a decimal port string and enforces the valid TCP port range (1..65535).
// Why: Prevents invalid or injected arguments from being forwarded to `node` or `tailscale`.
function parsePort(raw: string | null | undefined, fallback: number = DEFAULT_WEB_PORT): number {
  const candidate = raw !== null && raw !== undefined && String(raw).trim() !== ''
    ? String(raw).trim()
    : String(fallback);
  if (!/^\d+$/.test(candidate)) {
    throw new Error(`Invalid port "${candidate}": expected an integer between 1 and 65535`);
  }
  const port = Number.parseInt(candidate, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${candidate}": expected an integer between 1 and 65535`);
  }
  return port;
}

function hasConfiguredRemoteFileBaseUrl(configPath: string): boolean {
  try {
    if (!configPath || !fs.existsSync(configPath)) return false;
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { base_url?: unknown };
    return typeof parsed.base_url === 'string' && parsed.base_url.trim().length > 0;
  } catch {
    return false;
  }
}

// What: Remote-config URL reader with unconfigured-fallback filtering.
// Does: Reads `baseUrl` from an injected `loadRemoteConfig` or the default `remote_client.ts` loader, ignoring `remote_client.ts`'s hardcoded `:8788` default when no remote URL was actually configured.
// Why: Without distinguishing configured remote URLs from `remote_client.ts`'s `:8788` fallback, an unconfigured machine would resolve `sv web url` to `:8788` instead of the local web default `http://127.0.0.1:8787`.
function loadConfiguredRemoteBaseUrl(deps: WebCommandDeps): string | null {
  const env = deps.env || process.env;
  const platform = deps.platform || process.platform;
  if (deps.loadRemoteConfig) {
    const cfg = deps.loadRemoteConfig({ env, platform });
    if (cfg && typeof cfg.baseUrl === 'string' && cfg.baseUrl.trim().length > 0) {
      return normalizeWebUrl(cfg.baseUrl);
    }
    return null;
  }
  try {
    const cfg = remoteClient.loadRemoteConfig({ env, platform });
    const hasEnvRemote = typeof env.SOVEREIGN_REMOTE_URL === 'string' && env.SOVEREIGN_REMOTE_URL.trim().length > 0;
    const hasFileRemote = hasConfiguredRemoteFileBaseUrl(cfg.configPath);
    if ((hasEnvRemote || hasFileRemote) && typeof cfg.baseUrl === 'string' && cfg.baseUrl.trim().length > 0) {
      return normalizeWebUrl(cfg.baseUrl);
    }
    return null;
  } catch {
    return null;
  }
}

// What: Canonical web dashboard URL resolver.
// Does: Evaluates `SOVEREIGN_WEB_URL`, then configured remote `baseUrl`, then falls back to `http://127.0.0.1:8787`.
// Why: Ensures `url`, `status`, and `open` share one deterministic target precedence across local and remote deployments.
function resolveWebUrl(deps: WebCommandDeps = {}): ResolvedWebUrl {
  const env = deps.env || process.env;
  const envUrl = typeof env.SOVEREIGN_WEB_URL === 'string' ? env.SOVEREIGN_WEB_URL.trim() : '';
  if (envUrl) {
    return { url: normalizeWebUrl(envUrl), source: 'env' };
  }
  const remoteUrl = loadConfiguredRemoteBaseUrl(deps);
  if (remoteUrl) {
    return { url: remoteUrl, source: 'remote_config' };
  }
  return { url: DEFAULT_WEB_URL, source: 'default' };
}

// What: Zero-dependency HTTP/HTTPS health probe against `<url>/health`.
// Does: Performs a bounded GET request using Node's built-in `http`/`https` modules with a short timeout and parses `{ ok, service }`.
// Why: Gives `sv web status` and `sv web open` deterministic liveness verification without external packages or hanging sockets.
function checkWebHealth(baseUrl: string, timeoutMs: number = DEFAULT_HEALTH_TIMEOUT_MS): Promise<WebHealthResult> {
  return new Promise((resolve) => {
    let target: URL;
    try {
      target = new URL('/health', `${baseUrl}/`);
    } catch (err) {
      resolve({
        ok: false,
        service: null,
        url: baseUrl,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const transport = target.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (result: WebHealthResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = transport.request(
      target,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          Accept: 'application/json',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes <= MAX_HEALTH_BODY_BYTES) {
            chunks.push(buf);
          }
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const rawBody = Buffer.concat(chunks).toString('utf8');
          let parsed: Record<string, unknown> | null = null;
          try {
            const candidate = JSON.parse(rawBody) as unknown;
            if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
              parsed = candidate as Record<string, unknown>;
            }
          } catch {
            parsed = null;
          }
          const service = typeof parsed?.service === 'string' ? parsed.service : null;
          if (status === 200 && parsed?.ok === true) {
            finish({
              ok: true,
              service: service || 'sovereign-web',
              url: baseUrl,
              status,
            });
            return;
          }
          const errorDetail = typeof parsed?.error === 'string'
            ? parsed.error
            : (status !== 200
              ? `health endpoint returned HTTP ${status}`
              : 'health endpoint did not report ok=true');
          finish({
            ok: false,
            service,
            url: baseUrl,
            status,
            error: errorDetail,
          });
        });
        res.on('error', (err: Error) => {
          finish({
            ok: false,
            service: null,
            url: baseUrl,
            status: res.statusCode ?? 0,
            error: err.message,
          });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`health check timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err: Error) => {
      finish({
        ok: false,
        service: null,
        url: baseUrl,
        status: 0,
        error: err.message || 'request failed',
      });
    });
    req.end();
  });
}

function browserOpenSpec(url: string, platform: NodeJS.Platform): { command: string; args: string[] } {
  if (platform === 'darwin') {
    return { command: 'open', args: [url] };
  }
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/c', 'start', '', url] };
  }
  return { command: 'xdg-open', args: [url] };
}

function extractHttpsUrl(text: string): string | null {
  const match = text.match(/https:\/\/[^\s"'<>]+/i);
  if (!match || !match[0]) return null;
  return match[0].replace(/[.,;)]+$/, '');
}

function emitOutput(
  payload: Record<string, unknown>,
  args: string[],
  deps: WebCommandDeps,
  humanLines?: string[],
): void {
  const out = deps.writeStdout || ((line: string) => console.log(line));
  if (utils.hasFlag(args, '--json')) {
    out(JSON.stringify(payload, null, 2));
    return;
  }
  if (humanLines) {
    for (const line of humanLines) {
      out(line);
    }
    return;
  }
  for (const [key, value] of Object.entries(payload)) {
    out(`${key}: ${value}`);
  }
}

function emitError(
  payload: Record<string, unknown>,
  args: string[],
  deps: WebCommandDeps,
  humanMessage: string,
): void {
  if (utils.hasFlag(args, '--json')) {
    const out = deps.writeStdout || ((line: string) => console.log(line));
    out(JSON.stringify(payload, null, 2));
    return;
  }
  const errOut = deps.writeStderr || ((line: string) => console.error(line));
  errOut(humanMessage);
}

function formatSpawnFailure(command: string, result: SpawnSyncLikeResult): string {
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return `${command} binary not found in PATH`;
    }
    return result.error.message;
  }
  const stderr = result.stderr ? String(result.stderr).trim() : '';
  const stdout = result.stdout ? String(result.stdout).trim() : '';
  return stderr || stdout || `${command} exited with status ${result.status ?? 'unknown'}`;
}

function webUsageText(): string {
  return [
    'Usage: sv web <subcommand> [options]',
    '',
    'Subcommands:',
    '  url [--json]                                         Print resolved dashboard URL',
    '  status [--json]                                      Check GET <url>/health (exit 0 healthy, 1 unhealthy)',
    '  open [--json]                                        Verify health, then open dashboard in default browser',
    '  start [--host HOST] [--port PORT]                    Start backend/api/app.ts via Node',
    '  expose [--funnel] [--confirm] [--port PORT] [--json] Expose via Tailscale Serve (or Funnel with auth + --confirm)',
    '  unexpose [--funnel] [--json]                         Reset Tailscale Serve (and Funnel when --funnel is passed)',
    '',
    'Safety:',
    '  `expose --funnel` exposes the dashboard to the public internet and requires BOTH',
    '  SOVEREIGN_ALLOW_LOCAL_GUEST=false and --confirm.',
  ].join('\n');
}

async function handleUrl(args: string[], deps: WebCommandDeps): Promise<number> {
  try {
    const resolved = resolveWebUrl(deps);
    emitOutput(
      { ok: true, url: resolved.url, source: resolved.source },
      args,
      deps,
      [resolved.url],
    );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitError({ ok: false, action: 'url', error: message }, args, deps, message);
    return 1;
  }
}

async function handleStatus(args: string[], deps: WebCommandDeps): Promise<number> {
  let resolved: ResolvedWebUrl;
  try {
    resolved = resolveWebUrl(deps);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitError({ ok: false, service: null, url: null, error: message }, args, deps, message);
    return 1;
  }

  const timeoutMs = deps.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const health = await checkWebHealth(resolved.url, timeoutMs);
  const payload: Record<string, unknown> = {
    ok: health.ok,
    service: health.service,
    url: health.url,
    ...(!health.ok && health.error ? { error: health.error } : {}),
  };
  emitOutput(payload, args, deps);
  return health.ok ? 0 : 1;
}

async function handleOpen(args: string[], deps: WebCommandDeps): Promise<number> {
  let resolved: ResolvedWebUrl;
  try {
    resolved = resolveWebUrl(deps);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitError({ ok: false, opened: false, url: null, error: message }, args, deps, message);
    return 1;
  }

  const timeoutMs = deps.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const health = await checkWebHealth(resolved.url, timeoutMs);
  if (!health.ok) {
    const message = `Dashboard unreachable at ${resolved.url}: ${health.error || 'health check failed'}`;
    emitError(
      {
        ok: false,
        opened: false,
        service: health.service,
        url: resolved.url,
        error: health.error || 'health check failed',
      },
      args,
      deps,
      message,
    );
    return 1;
  }

  const platform = deps.platform || process.platform;
  const opener = browserOpenSpec(resolved.url, platform);
  const spawnFn = deps.spawn || ((cmd, cmdArgs, opts) => spawn(cmd, cmdArgs, opts as Parameters<typeof spawn>[2]));

  try {
    const child = spawnFn(opener.command, opener.args, {
      shell: false,
      detached: true,
      stdio: 'ignore',
    });
    // What: Non-fatal child error listener and unref for detached browser launch.
    // Does: Prevents unhandled `ENOENT` EventEmitter crashes and allows the CLI to exit immediately after spawning the browser.
    // Why: Without both, missing desktop openers (e.g., headless Linux without `xdg-open`) crash Node or keep the CLI blocked until the browser closes.
    child.on?.('error', () => {});
    child.unref?.();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitError(
      { ok: false, opened: false, service: health.service, url: resolved.url, error: message },
      args,
      deps,
      `Failed to open browser for ${resolved.url}: ${message}`,
    );
    return 1;
  }

  emitOutput(
    { ok: true, opened: true, service: health.service, url: resolved.url },
    args,
    deps,
    [`Opened ${resolved.url}`],
  );
  return 0;
}

function handleStart(args: string[], deps: WebCommandDeps): number {
  const env = deps.env || process.env;
  const repoRoot = deps.repoRoot || utils.REPO_ROOT;
  const execPath = deps.execPath || process.execPath;
  const host = (readOption(args, '--host') || env.SOVEREIGN_WEB_HOST || DEFAULT_WEB_HOST).trim();
  let port: number;
  try {
    port = parsePort(readOption(args, '--port') || env.SOVEREIGN_WEB_PORT, DEFAULT_WEB_PORT);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitError({ ok: false, action: 'start', error: message }, args, deps, message);
    return 1;
  }

  const appPath = path.join(repoRoot, 'backend', 'api', 'app.ts');
  const spawnSyncFn = deps.spawnSync || ((cmd, cmdArgs, opts) => spawnSync(cmd, cmdArgs, opts as Parameters<typeof spawnSync>[2]));
  // What: Non-mutating child environment for `backend/api/app.ts`.
  // Does: Clones `env` and injects only `SOVEREIGN_WEB_HOST` and `SOVEREIGN_WEB_PORT` without touching `LIVE_TRADING` or caller env.
  // Why: Guarantees web server launch defaults to loopback (`127.0.0.1:8787`) and can never alter execution-safety flags.
  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    SOVEREIGN_WEB_HOST: host,
    SOVEREIGN_WEB_PORT: String(port),
  };

  const result = spawnSyncFn(execPath, [appPath], {
    cwd: repoRoot,
    env: childEnv,
    stdio: 'inherit',
    shell: false,
  });

  if (result.error) {
    const message = formatSpawnFailure(execPath, result);
    emitError({ ok: false, action: 'start', host, port, error: message }, args, deps, message);
    return 1;
  }
  return typeof result.status === 'number' ? result.status : 0;
}

function handleExpose(args: string[], deps: WebCommandDeps): number {
  const env = deps.env || process.env;
  const funnel = utils.hasFlag(args, '--funnel');
  const confirm = utils.hasFlag(args, '--confirm');

  let port: number;
  try {
    port = parsePort(readOption(args, '--port') || env.SOVEREIGN_WEB_PORT, DEFAULT_WEB_PORT);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitError({ ok: false, action: 'expose', error: message }, args, deps, message);
    return 1;
  }

  // What: Fail-closed double safety gate for Tailscale Funnel public internet exposure.
  // Does: Refuses `expose --funnel` before spawning `tailscale` unless both `SOVEREIGN_ALLOW_LOCAL_GUEST === 'false'` and `--confirm` are explicitly set.
  // Why: Without both checks, a single flag or default loopback-guest configuration could accidentally expose an unauthenticated trading API to the public internet.
  if (funnel) {
    const missing: string[] = [];
    if (env.SOVEREIGN_ALLOW_LOCAL_GUEST !== 'false') {
      missing.push('SOVEREIGN_ALLOW_LOCAL_GUEST=false must be explicitly set to enforce authentication');
    }
    if (!confirm) {
      missing.push('--confirm must be explicitly passed to acknowledge public internet exposure');
    }
    if (missing.length > 0) {
      const error = `Refusing to enable Tailscale Funnel (public internet): ${missing.join('; ')}.`;
      emitError(
        {
          ok: false,
          action: 'expose',
          mode: 'funnel',
          port,
          refused: true,
          error,
        },
        args,
        deps,
        error,
      );
      return 1;
    }
  }

  const spawnSyncFn = deps.spawnSync || ((cmd, cmdArgs, opts) => spawnSync(cmd, cmdArgs, opts as Parameters<typeof spawnSync>[2]));
  const mode: 'serve' | 'funnel' = funnel ? 'funnel' : 'serve';
  const tsArgs = [mode, '--bg', String(port)];
  const result = spawnSyncFn('tailscale', tsArgs, {
    encoding: 'utf8',
    shell: false,
  });

  if (result.error || result.status !== 0) {
    const message = formatSpawnFailure('tailscale', result);
    emitError(
      { ok: false, action: 'expose', mode, port, error: message },
      args,
      deps,
      `Failed to run tailscale ${mode}: ${message}`,
    );
    return 1;
  }

  const combinedOut = `${result.stdout ? String(result.stdout) : ''}\n${result.stderr ? String(result.stderr) : ''}`;
  let exposedUrl = extractHttpsUrl(combinedOut);

  if (funnel && !exposedUrl) {
    const statusResult = spawnSyncFn('tailscale', ['funnel', 'status'], {
      encoding: 'utf8',
      shell: false,
    });
    if (!statusResult.error && statusResult.status === 0) {
      const statusOut = `${statusResult.stdout ? String(statusResult.stdout) : ''}\n${statusResult.stderr ? String(statusResult.stderr) : ''}`;
      exposedUrl = extractHttpsUrl(statusOut);
    }
  }

  const payload: Record<string, unknown> = {
    ok: true,
    action: 'expose',
    mode,
    port,
    ...(exposedUrl ? { url: exposedUrl } : {}),
  };
  const humanLines = [
    `Tailscale ${mode} active on port ${port}${exposedUrl ? `: ${exposedUrl}` : ''}`,
  ];
  emitOutput(payload, args, deps, humanLines);
  return 0;
}

function handleUnexpose(args: string[], deps: WebCommandDeps): number {
  const funnel = utils.hasFlag(args, '--funnel');
  const spawnSyncFn = deps.spawnSync || ((cmd, cmdArgs, opts) => spawnSync(cmd, cmdArgs, opts as Parameters<typeof spawnSync>[2]));
  const commands: string[] = [];

  const serveReset = spawnSyncFn('tailscale', ['serve', 'reset'], {
    encoding: 'utf8',
    shell: false,
  });
  if (serveReset.error || serveReset.status !== 0) {
    const message = formatSpawnFailure('tailscale', serveReset);
    emitError(
      { ok: false, action: 'unexpose', funnel, error: message },
      args,
      deps,
      `Failed to reset Tailscale serve: ${message}`,
    );
    return 1;
  }
  commands.push('tailscale serve reset');

  if (funnel) {
    const funnelReset = spawnSyncFn('tailscale', ['funnel', 'reset'], {
      encoding: 'utf8',
      shell: false,
    });
    if (funnelReset.error || funnelReset.status !== 0) {
      const message = formatSpawnFailure('tailscale', funnelReset);
      emitError(
        { ok: false, action: 'unexpose', funnel, commands, error: message },
        args,
        deps,
        `Failed to reset Tailscale funnel: ${message}`,
      );
      return 1;
    }
    commands.push('tailscale funnel reset');
  }

  emitOutput(
    { ok: true, action: 'unexpose', funnel, commands },
    args,
    deps,
    [`Reset completed: ${commands.join(', ')}`],
  );
  return 0;
}

async function commandWeb(args: string[] = [], deps: WebCommandDeps = {}): Promise<number> {
  const sub = String(args[0] || '').toLowerCase();
  const rest = args.slice(1);

  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    const out = deps.writeStdout || ((line: string) => console.log(line));
    out(webUsageText());
    return 0;
  }

  switch (sub) {
    case 'url':
      return handleUrl(rest, deps);
    case 'status':
      return handleStatus(rest, deps);
    case 'open':
      return handleOpen(rest, deps);
    case 'start':
      return handleStart(rest, deps);
    case 'expose':
      return handleExpose(rest, deps);
    case 'unexpose':
      return handleUnexpose(rest, deps);
    default: {
      const error = `Unknown web subcommand: ${sub}. Available: url, status, open, start, expose, unexpose`;
      emitError({ ok: false, error }, rest, deps, error);
      return 1;
    }
  }
}

module.exports = {
  DEFAULT_WEB_HOST,
  DEFAULT_WEB_PORT,
  DEFAULT_WEB_URL,
  browserOpenSpec,
  checkWebHealth,
  commandWeb,
  extractHttpsUrl,
  normalizeWebUrl,
  parsePort,
  resolveWebUrl,
};
