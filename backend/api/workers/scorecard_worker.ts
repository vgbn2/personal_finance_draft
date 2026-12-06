import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { parentPort, workerData } = require('node:worker_threads') as typeof import('node:worker_threads');

const { buildScorecard } = require('../../../frontend/cli/commands/research/scorecard.ts') as {
  buildScorecard: (args: string[]) => Promise<unknown>;
};

const data = (workerData ?? {}) as { args?: string[] };

buildScorecard(Array.isArray(data.args) ? data.args : [])
  .then((payload) => parentPort?.postMessage(payload))
  .catch((error: unknown) => parentPort?.postMessage({
    ok: false,
    type: 'scorecard',
    error_code: 'scorecard_calculation_failed',
    error: error instanceof Error ? error.message : String(error),
  }));
