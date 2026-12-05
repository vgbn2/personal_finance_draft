#!/usr/bin/env node

const { buildUrl, fetchJson, printSummary } = require('./shared.ts') as {
  buildUrl: (baseUrl: string, params?: Record<string, unknown>) => URL;
  fetchJson: (url: string) => Promise<unknown>;
  printSummary: (label: string, payload: unknown) => void;
};

async function main(): Promise<void> {
  const timeIdx = process.argv.indexOf('--time');
  const url = buildUrl('https://opensky-network.org/api/states/all', {
    time: timeIdx >= 0 ? (process.argv[timeIdx + 1] ?? null) : null,
  });
  const payload = await fetchJson(url.toString());
  console.log(`url: ${url.toString()}`);
  printSummary('opensky.states_all', payload);
  console.log('raw');
  console.log(JSON.stringify(payload, null, 2));
}

main().catch((error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
