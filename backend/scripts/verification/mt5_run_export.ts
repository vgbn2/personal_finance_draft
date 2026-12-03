#!/usr/bin/env node

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');

require('../../../shared/lib/runtime/env.ts');

function envValue(...keys: string[]): string {
  for (const key of keys) {
    const val = process.env[key];
    if (val) return val;
  }
  return '';
}

const { findTool } = require('../../../shared/lib/runtime/paths.ts') as {
  findTool: (tool: string, envKey?: string) => string | null;
};

function findTerminal(): string | null {
  return findTool('metatrader5', 'MT5_TERMINAL_PATH');
}

function main(): void {
  const login = envValue('HEADWAY_MT5_LOGIN', 'MT5_LOGIN', 'MT5_LOGIN_ID');
  const password = envValue('HEADWAY_MT5_PASSWORD', 'MT5_PASSWORD');
  const server = envValue('HEADWAY_MT5_SERVER', 'MT5_SERVER');
  const terminal = findTerminal();

  if (!terminal) throw new Error('MT5 terminal64.exe was not found. Set MT5_TERMINAL_PATH.');
  if (!login || !password || !server) {
    throw new Error('Missing MT5 login credentials. Required: login, password, server.');
  }

  const configPath = path.join(os.tmpdir(), `sovereign_mt5_export_${Date.now()}.ini`);
  const config = [
    '[Common]',
    `Login=${login}`,
    `Password=${password}`,
    `Server=${server}`,
    '',
    '[StartUp]',
    'Symbol=EURUSD',
    'Period=M1',
    'Script=SovereignExport',
    '',
  ].join('\r\n');

  fs.writeFileSync(configPath, config, { encoding: 'utf8', mode: 0o600 });
  const child = spawn(terminal, [`/config:${configPath}`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();

  setTimeout(() => {
    try {
      fs.rmSync(configPath, { force: true });
    } catch {
      // Best-effort cleanup of the temporary credential file.
    }
  }, 5000);

  console.log(JSON.stringify({
    ok: true,
    terminal,
    script: 'SovereignExport',
    output: process.env.SOVEREIGN_HEADWAY_MT5_QUOTES_PATH
      || process.env.HEADWAY_MT5_QUOTES_PATH
      || path.join(process.env.APPDATA || '', 'MetaQuotes', 'Terminal', 'Common', 'Files', 'headway_mt5_quotes.json'),
    note: 'If MT5 does not auto-run startup scripts on this installation, run Scripts > SovereignExport manually in MT5.',
  }, null, 2));
}

main();
