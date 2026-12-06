#!/usr/bin/env node
'use strict';

// What: Canonical TypeScript CLI/TUI entrypoint invoked by root `./sv`.
// Does: Handles fast-path `--version`/`-v` and delegates command dispatch and TUI dashboard launch to `sovereign_cli.ts`.
// Why: Mirrors the `personal_finance/frontend/cli/main.ts` entrypoint contract so `./sv` boots cleanly under Node 24 without a build step.
interface CliEntryModule {
  main: () => Promise<number>;
  handleCommand: (args: string[]) => Promise<number>;
}

if (process.argv[2] === '--version' || process.argv[2] === '-v') {
  const pkg = require('../../package.json') as { version: string };
  process.stdout.write(`v${pkg.version}\n`);
  process.exit(0);
}

// What: Emitted-JS `.ts` -> `.js` CommonJS require resolver hook.
// Does: Loads `./lib/emitted_ts_resolve` only when running compiled `.js` output so CJS `require('./...ts')` calls resolve to emitted `.js` files.
// Why: TypeScript's `rewriteRelativeImportExtensions` skips `require()` literals; without this hook, emitted `builds/ts/frontend/cli/main.js` throws MODULE_NOT_FOUND.
if (typeof __filename === 'string' && __filename.endsWith('.js')) {
  require('./lib/emitted_ts_resolve');
}

const cli = require('./sovereign_cli.ts') as CliEntryModule;

if (require.main === module) {
  cli.main()
    .then((code: number) => {
      process.exitCode = Number.isInteger(code) ? code : 0;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? (error.stack || error.message) : String(error);
      console.error(message);
      process.exitCode = 1;
    });
}

module.exports = cli;
