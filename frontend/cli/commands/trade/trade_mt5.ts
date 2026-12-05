'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const utils = require('../../lib/utils.ts');
const { requireAuth } = require('../../lib/auth.ts');
const A = require('../../lib/ansi.ts');
const {
  pageText,
  promptSelect,
  promptText,
  promptConfirm,
  hasFlag,
  optionValue,
  printPayload,
} = utils;

interface Mt5ProfileLike {
  slot?: string;
  label?: string;
  login?: string;
  server?: string;
  has_password?: boolean;
  password?: string | null;
  terminal_path?: string;
}

interface Mt5DiagnosticCheck {
  key: string;
  ok: boolean;
  label: string;
  detail: string;
}

interface Mt5DiagnosticsReport {
  ok: boolean;
  type: string;
  slot: string;
  login: string | null;
  server: string | null;
  terminal: string;
  checks: Mt5DiagnosticCheck[];
  next_action: string;
}

function setSuppressLogs(value: boolean): void {
  (globalThis as { suppressLogs?: boolean }).suppressLogs = value;
}

interface Mt5ProfileSummary {
  slot: string | undefined;
  label: string | undefined;
  login: string;
  server: string | undefined;
  terminal_path: string | undefined;
  credentials_configured: boolean;
}

function maskLogin(login: unknown): string {
  const text = String(login || '').trim();
  if (!text) return 'n/a';
  if (text.length <= 4) return '*'.repeat(text.length);
  return text.replace(/^(.{2}).*(.{2})$/, '$1***$2');
}

/**
 * What is it? Explicit MT5 profile summary sanitizer for CLI JSON output.
 * What does it do? Projects only non-secret fields, masks the login ID, and derives
 * `credentials_configured` via a literal boolean branch without forwarding `password` or `has_password`.
 * Why is it needed / What happens without it? Passing raw profile records or `has_password`
 * directly into `printPayload` triggers CodeQL `js/clear-text-logging` and risks leaking plaintext secrets.
 */
function sanitizeMt5ProfileSummary(profile: Mt5ProfileLike): Mt5ProfileSummary {
  return {
    slot: profile.slot,
    label: profile.label,
    login: maskLogin(profile.login),
    server: profile.server,
    terminal_path: profile.terminal_path,
    credentials_configured: profile.has_password ? true : false,
  };
}

function inspectMt5Setup(
  slot: string,
  profile: Mt5ProfileLike | null | undefined,
  terminalPath: string | null | undefined,
  bridgeInstalled: boolean,
): Mt5DiagnosticsReport {
  const hasStoredCredentials = profile && profile.has_password ? true : false;
  const checks = [
    {
      key: 'profile',
      ok: Boolean(profile),
      label: 'Saved profile',
      detail: profile ? `${profile.label || slot} | ${profile.server || 'server missing'}` : 'No saved MT5 profile for this slot',
    },
    {
      key: 'login',
      ok: Boolean(profile && profile.login),
      label: 'Login ID',
      detail: profile && profile.login ? maskLogin(profile.login) : 'Missing login ID',
    },
    {
      key: 'server',
      ok: Boolean(profile && profile.server),
      label: 'Server',
      detail: profile && profile.server ? profile.server : 'Missing MT5 server',
    },
    {
      key: 'password',
      ok: hasStoredCredentials,
      label: 'Password',
      detail: hasStoredCredentials ? 'Encrypted secret stored' : 'No encrypted password saved',
    },
    {
      key: 'terminal',
      ok: Boolean(terminalPath && fs.existsSync(terminalPath)),
      label: 'Terminal',
      detail: terminalPath && fs.existsSync(terminalPath)
        ? terminalPath
        : 'terminal64.exe not found; set SOVEREIGN_MT5_TERMINAL_PATH or save terminal_path in the profile',
    },
    {
      key: 'bridge',
      ok: Boolean(bridgeInstalled),
      label: 'EA bridge installer',
      detail: bridgeInstalled
        ? path.join(utils.REPO_ROOT, 'backend', 'scripts', 'verification', 'mt5_bridge_install.ts')
        : 'Bridge installer script is missing',
    },
  ];

  const ready = checks.every((check) => check.ok);
  const failing = checks.filter((check) => !check.ok).map((check) => check.label);
  return {
    ok: ready,
    type: 'mt5_diagnostics',
    slot,
    login: profile && profile.login ? maskLogin(profile.login) : null,
    server: profile && profile.server ? profile.server : null,
    terminal: terminalPath || '',
    checks,
    next_action: ready
      ? 'Run `sovereign mt5 connect --slot <slot>` to launch MetaTrader with this profile.'
      : `Fix: ${failing.join(', ')}`,
  };
}

function renderMt5Diagnostics(report: Mt5DiagnosticsReport): string {
  const lines = [
    A.B_CYAN + 'MT5 Doctor' + A.RESET,
    A.GRAY + '='.repeat(72) + A.RESET,
    `  Slot: ${report.slot || 'n/a'}`,
  ];
  if (report.login) lines.push(`  Login: ${report.login}`);
  if (report.server) lines.push(`  Server: ${report.server}`);
  lines.push('');
  report.checks.forEach((check) => {
    const status = check.ok ? A.GREEN + 'OK' + A.RESET : A.RED + 'FAIL' + A.RESET;
    lines.push(`  [${status}] ${check.label}`);
    lines.push(`      ${check.detail}`);
  });
  lines.push('');
  lines.push(`  Next: ${report.next_action}`);
  return lines.join('\n');
}

function renderMt5ProfileList(profiles: Mt5ProfileLike[]): string {
  const lines = [
    A.B_CYAN + 'MT5 Profiles' + A.RESET,
    A.GRAY + '='.repeat(72) + A.RESET,
  ];
  profiles.forEach((profile) => {
    lines.push(`  ${profile.label || profile.slot} | login ${maskLogin(profile.login)} | ${profile.server || 'server missing'} | password ${profile.has_password ? 'saved' : 'missing'}`);
  });
  return lines.join('\n');
}

/**
 * MT5 sub-menu dispatcher — shown when user picks "MT5 / EA" from Execution.
 * Routes to profile management, connect, or bridge based on interactive choice.
 */
async function commandMt5(args: string[]): Promise<number> {
  if (args.length > 0) {
    const sub = args[0];
    if (sub === 'profile') return commandMt5Profile(args.slice(1));
    if (sub === 'connect') return commandMt5Connect(args.slice(1));
    if (sub === 'doctor' || sub === 'diag') return commandMt5Doctor(args.slice(1));
    if (sub === 'bridge') return commandMt5Bridge(args.slice(1));
    if (sub === 'buy' || sub === 'sell' || sub === 'positions' || sub === 'balance' || sub === 'cancel') {
      const { commandTrade } = require('./trade.ts');
      return commandTrade([sub, ...args.slice(1), '--broker', 'mt5']);
    }
  }

  setSuppressLogs(true);
  const action = await promptSelect('MT5 / EA:', [
    { label: 'List saved accounts', value: 'list' },
    { label: 'Add / Edit account  (login ID · server · password)', value: 'add' },
    { label: 'Positions (view open MT5 holdings)', value: 'positions' },
    { label: 'Balance   (check account equity & margin)', value: 'balance' },
    { label: 'Buy       (submit market/limit buy order)', value: 'buy' },
    { label: 'Sell      (submit market/limit sell order)', value: 'sell' },
    { label: 'Doctor  (check profile, terminal, bridge)', value: 'doctor' },
    { label: 'Connect  (launch terminal with saved profile)', value: 'connect' },
    { label: 'Install EA Scripts (Export + Trade Bridge)', value: 'bridge' },
    { label: 'Delete account profile', value: 'delete' },
  ]);
  setSuppressLogs(false);

  if (action === 'list') return commandMt5Profile(['list']);
  if (action === 'add') return commandMt5Profile(['add']);
  if (action === 'delete') return commandMt5Profile(['delete']);
  if (action === 'positions') return commandMt5(['positions']);
  if (action === 'balance') return commandMt5(['balance']);
  if (action === 'buy') return commandMt5(['buy']);
  if (action === 'sell') return commandMt5(['sell']);
  if (action === 'doctor') return commandMt5Doctor([]);
  if (action === 'connect') return commandMt5Connect([]);
  if (action === 'bridge') return commandMt5Bridge([]);
  return 0;
}

/**
 * Guided wizard to register a new broker or trading platform.
 * Supports REST API brokers (Alpaca-style), MT5 terminals, and custom/webhook setups.
 */
async function commandAddPlatform(args: string[]): Promise<number> {
  const { promptPassword } = require('../../lib/auth.ts');
  const A = require('../../lib/ansi.ts');

  console.log(`\n${A.c(A.B_CYAN, 'SOVEREIGN')} ${A.muted('— Add Broker / Platform')}\n`);

  setSuppressLogs(true);
  const type = await promptSelect('Platform type:', [
    { label: 'Alpaca  (REST API — US stocks, crypto)', value: 'alpaca' },
    { label: 'MT5 / MetaTrader  (terminal — forex, CFDs, futures)', value: 'mt5' },
    { label: 'Other / Custom  (webhook, FIX, proprietary API)', value: 'custom' },
  ]);
  setSuppressLogs(false);

  if (type === 'mt5') {
    console.log(A.muted('\n  Launching MT5 profile setup...\n'));
    return commandMt5Profile(['add']);
  }

  if (type === 'alpaca') {
    console.log(A.muted('\n  Alpaca uses API keys stored in your .env file.'));
    console.log(A.muted('  Keys are NOT stored in the vault — keep your .env outside version control.\n'));
    setSuppressLogs(true);
    const key = await promptText('Alpaca API Key ID:', '');
    setSuppressLogs(false);
    if (!key) { console.error('API Key ID is required.'); return 1; }
    const secret = await promptPassword('Alpaca Secret Key');
    const mode = await promptSelect('Environment:', [
      { label: 'Paper trading (safe, simulated)', value: 'paper' },
      { label: 'Live trading (real money)', value: 'live' },
    ]);
    const envPath = path.join(utils.REPO_ROOT, '.env');
    const prefix = mode === 'paper' ? 'ALPACA_PAPER' : 'ALPACA_LIVE';
    const baseUrl = mode === 'paper'
      ? 'https://paper-api.alpaca.markets'
      : 'https://api.alpaca.markets';
    const block = [
      '',
      `# Alpaca ${mode} broker`,
      `${prefix}_API_KEY=${key}`,
      `${prefix}_SECRET_KEY=${secret}`,
      `${prefix}_BASE_URL=${baseUrl}`,
      '',
    ].join('\n');
    fs.appendFileSync(envPath, block, 'utf8');
    console.log(`\n${A.c(A.GREEN, '●')} Alpaca credentials appended to ${envPath}`);
    console.log(A.muted('  Run: sovereign trade balance  to verify the connection.'));
    return 0;
  }

  if (type === 'custom') {
    setSuppressLogs(true);
    const name = await promptText('Platform name:', '');
    setSuppressLogs(false);
    if (!name) { console.error('Platform name is required.'); return 1; }
    setSuppressLogs(true);
    const endpoint = await promptText('API endpoint or connection type:', '');
    setSuppressLogs(false);

    // Ask AI for setup guidance
    const { ask: aiAsk, isAvailable: aiAvailable } = require('../../../../backend/research/ai/ai_client.ts');
    const aiReady = await aiAvailable();
    if (aiReady) {
      process.stdout.write(A.muted('\n  Asking AI for setup guidance...\n'));
      const system = 'You are a financial trading platform integration expert. Give concise, actionable setup steps for connecting a trading platform to a local trading system. Focus on: auth method, required credentials, API endpoints, and any known gotchas. Keep it under 10 bullet points.';
      const result = await aiAsk(`How do I connect "${name}" (${endpoint || 'unknown endpoint'}) to a local trading CLI? What credentials and configuration steps are needed?`, system);
      if (result) {
        console.log(`\n${A.c(A.B_CYAN, `AI Guidance`)} ${A.muted(`(via ${result.source})`)}`);
        console.log(A.muted('─'.repeat(60)));
        console.log(result.text);
        console.log(A.muted('─'.repeat(60)));
      }
    } else {
      console.log(A.muted('\n  Tip: run `ollama pull qwen2.5-coder:7b` to enable local AI-guided setup.'));
    }

    setSuppressLogs(true);
    const notes = await promptText('Notes (auth type, docs URL, etc.):', '');
    setSuppressLogs(false);

    const brokersPath = path.join(utils.REPO_ROOT, 'configs', 'brokers.yaml');
    const entry = [
      '',
      `- name: "${name}"`,
      `  endpoint: "${endpoint}"`,
      `  notes: "${notes}"`,
      `  added: "${new Date().toISOString()}"`,
      '',
    ].join('\n');
    fs.mkdirSync(path.dirname(brokersPath), { recursive: true });
    fs.appendFileSync(brokersPath, entry, 'utf8');
    printPayload({ ok: true, saved: { name, endpoint }, config: brokersPath }, args);
    return 0;
  }

  return 0;
}

/**
 * MT5 profile management: list / add / delete.
 * Stores credentials encrypted in the local vault.
 */
async function commandMt5Profile(args: string[]): Promise<number> {
  const {
    listMt5Profiles, upsertMt5Profile, deleteMt5Profile, getMt5ProfileChoices,
  } = require('../../../../backend/execution/intergrations/MT5/mt5_profiles.ts');
  const { promptPassword } = require('../../lib/auth.ts');
  const subcommand = args[0] || 'list';

  if (subcommand === 'list') {
    const profiles = listMt5Profiles();
    if (hasFlag(args, '--json')) {
      printPayload({ profiles: profiles.map(sanitizeMt5ProfileSummary) }, args);
    } else {
      pageText(renderMt5ProfileList(profiles), args);
    }
    return 0;
  }

  if (subcommand === 'add' || subcommand === 'edit') {
    setSuppressLogs(true);
    const slot = await promptSelect('Account slot:', getMt5ProfileChoices());
    const login = await promptText('MT5 Login ID:', '');
    setSuppressLogs(false);
    if (!login) { console.error('Login ID is required.'); return 1; }
    setSuppressLogs(true);
    const server = await promptText('MT5 Server (e.g. ICMarkets-Live01):', '');
    setSuppressLogs(false);
    if (!server) { console.error('Server is required.'); return 1; }
    const password = await promptPassword('MT5 Password (stored encrypted)');
    setSuppressLogs(true);
    const notes = await promptText('Notes (optional):', '');
    setSuppressLogs(false);
    const profile = upsertMt5Profile({ slot, login, server, password, notes });
    printPayload({ ok: true, saved: profile ? sanitizeMt5ProfileSummary(profile) : null }, args);
    return 0;
  }

  if (subcommand === 'delete') {
    setSuppressLogs(true);
    const slot = args[1] || await promptSelect('Select slot to delete:', getMt5ProfileChoices());
    setSuppressLogs(false);
    const confirmed = await promptConfirm(`Delete MT5 profile for slot "${slot}"?`);
    if (!confirmed) return 0;
    const { deleteMt5Profile: del } = require('../../../../backend/execution/intergrations/MT5/mt5_profiles.ts');
    const removed = del(slot);
    printPayload({ ok: true, removed: removed ? sanitizeMt5ProfileSummary(removed) : null }, args);
    return 0;
  }

  printPayload({ commands: ['list', 'add', 'delete'] }, args);
  return 0;
}

async function commandMt5Doctor(args: string[]): Promise<number> {
  const {
    getMt5Profile,
    getMt5ProfileChoices,
    getDefaultMt5TerminalPath,
  } = require('../../../../backend/execution/intergrations/MT5/mt5_profiles.ts');

  let slot = optionValue(args, '--slot', null);
  if (!slot) {
    setSuppressLogs(true);
    slot = await promptSelect('Select MT5 account to diagnose:', getMt5ProfileChoices());
    setSuppressLogs(false);
  }

  const profile = getMt5Profile(slot, { includeSecret: false });
  const terminal = profile && profile.terminal_path ? profile.terminal_path : getDefaultMt5TerminalPath();
  const bridgeInstalled = fs.existsSync(path.join(utils.REPO_ROOT, 'backend', 'scripts', 'verification', 'mt5_bridge_install.ts'));
  const report = inspectMt5Setup(slot, profile, terminal, bridgeInstalled);

  if (hasFlag(args, '--json')) {
    printPayload(report, args);
  } else {
    pageText(renderMt5Diagnostics(report), args);
  }
  return report.ok ? 0 : 1;
}

/**
 * Launches MT5 terminal using a saved vault profile.
 */
async function commandMt5Connect(args: string[]): Promise<number> {
  if (!(await requireAuth('MT5 connect'))) return 1;
  const os = require('node:os');
  const { spawn } = require('node:child_process');
  const {
    getMt5Profile, getMt5ProfileChoices, getDefaultMt5TerminalPath,
  } = require('../../../../backend/execution/intergrations/MT5/mt5_profiles.ts');

  let slot = optionValue(args, '--slot', null);
  if (!slot) {
    setSuppressLogs(true);
    slot = await promptSelect('Select MT5 account to connect:', getMt5ProfileChoices());
    setSuppressLogs(false);
  }

  const profile = getMt5Profile(slot, { includeSecret: true });
  const terminal = profile && profile.terminal_path ? profile.terminal_path : getDefaultMt5TerminalPath();
  const bridgeInstalled = fs.existsSync(path.join(utils.REPO_ROOT, 'backend', 'scripts', 'verification', 'mt5_bridge_install.ts'));
  // What is it? Explicit non-secret projection passed to MT5 setup diagnostics.
  // What does it do? Copies only public profile metadata and a boolean credential presence flag into `inspectMt5Setup`.
  // Why is it needed / What happens without it? Spreading `...profile` carries plaintext `profile.password` into diagnostic objects that can be logged via `printPayload`.
  const diagnosticProfile: Mt5ProfileLike | null = profile
    ? {
        slot: profile.slot,
        label: profile.label,
        login: profile.login,
        server: profile.server,
        terminal_path: profile.terminal_path,
        has_password: profile.password ? true : false,
      }
    : null;
  const report = inspectMt5Setup(slot, diagnosticProfile, terminal, bridgeInstalled);
  if (!report.ok) {
    if (hasFlag(args, '--json')) {
      printPayload(report, args);
    } else {
      pageText(renderMt5Diagnostics(report), args);
    }
    return 1;
  }

  const configPath = path.join(os.tmpdir(), `sovereign_mt5_${Date.now()}.ini`);
  const config = [
    '[Common]',
    `Login=${profile.login}`,
    `Password=${profile.password}`,
    `Server=${profile.server}`,
    'ProxyEnable=0',
    '',
  ].join('\r\n');
  fs.writeFileSync(configPath, config, { encoding: 'utf8', mode: 0o600 });
  const configLen = Buffer.byteLength(config, 'utf8');
  profile.password = null; // Clear raw secret from JS heap memory immediately

  const cleanupConfig = () => {
    try {
      if (fs.existsSync(configPath)) {
        fs.writeFileSync(configPath, crypto.randomBytes(configLen));
        fs.unlinkSync(configPath);
      }
    } catch {}
  };

  process.once('exit', cleanupConfig);
  process.once('SIGINT', cleanupConfig);
  process.once('SIGTERM', cleanupConfig);

  const isWine = process.platform !== 'win32' && terminal.toLowerCase().endsWith('.exe');
  const spawnBin = isWine ? 'wine' : terminal;
  const spawnArgs = isWine ? [terminal, `/config:${configPath}`] : [`/config:${configPath}`];
  const spawnEnv = { ...process.env };
  if (isWine && terminal.includes('.mt5')) {
    spawnEnv.WINEPREFIX = spawnEnv.WINEPREFIX || path.join(os.homedir(), '.mt5');
  }

  const child = spawn(spawnBin, spawnArgs, { detached: true, stdio: 'ignore', windowsHide: false, env: spawnEnv });
  child.unref();

  setTimeout(() => {
    cleanupConfig();
    process.removeListener('exit', cleanupConfig);
    process.removeListener('SIGINT', cleanupConfig);
    process.removeListener('SIGTERM', cleanupConfig);
  }, 2000);

  const masked = String(profile.login).replace(/^(.{2}).*(.{2})$/, '$1***$2');
  printPayload({ ok: true, slot, login: masked, server: profile.server, terminal }, args);
  return 0;
}

/**
 * Installs the SovereignExport EA bridge into the MT5 terminal data directory.
 */
function commandMt5Bridge(_args: string[]): number {
  const bridgePath = path.join(utils.REPO_ROOT, 'backend', 'scripts', 'verification', 'mt5_bridge_install.ts');
  if (!fs.existsSync(bridgePath)) {
    console.error('MT5 bridge script not found: ' + bridgePath);
    return 1;
  }
  const result = spawnSync(process.execPath, [bridgePath], {
    cwd: utils.REPO_ROOT,
    stdio: 'inherit',
    env: { ...process.env },
  });
  return result.status ?? 0;
}

module.exports = {
  maskLogin,
  sanitizeMt5ProfileSummary,
  inspectMt5Setup,
  renderMt5Diagnostics,
  renderMt5ProfileList,
  commandMt5,
  commandAddPlatform,
  commandMt5Profile,
  commandMt5Doctor,
  commandMt5Connect,
  commandMt5Bridge,
};
