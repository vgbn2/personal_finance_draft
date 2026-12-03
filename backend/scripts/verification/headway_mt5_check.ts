#!/usr/bin/env node

require('../../../shared/lib/runtime/env.ts');

function envValue(...keys: string[]): { key: string | null; value: string } {
  for (const key of keys) {
    const val = process.env[key];
    if (val) return { key, value: val };
  }
  return { key: null, value: '' };
}

function main(): void {
  const login = envValue('HEADWAY_MT5_LOGIN', 'MT5_LOGIN', 'MT5_LOGIN_ID');
  const password = envValue('HEADWAY_MT5_PASSWORD', 'MT5_PASSWORD');
  const server = envValue('HEADWAY_MT5_SERVER', 'MT5_SERVER');
  const exportPath = envValue('SOVEREIGN_HEADWAY_MT5_QUOTES_PATH', 'HEADWAY_MT5_QUOTES_PATH');

  console.log(JSON.stringify({
    provider: 'headway_mt5',
    account_configured: Boolean(login.value && password.value && server.value),
    quote_import_configured: Boolean(exportPath.value),
    login_configured: Boolean(login.value),
    credentials_ready: Boolean(password.value),
    server_configured: Boolean(server.value),
    mode: exportPath.value ? 'local_mt5_export_bridge' : 'credentials_present_but_no_quote_export_bridge',
    note: 'MT5 account credentials alone are not enough for direct quotes unless Headway exposes a broker API or a local MT5/bridge process writes quotes for ingestion.',
  }, null, 2));
}

main();
