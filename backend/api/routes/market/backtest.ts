import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');

const { backendStats, backtestSummary, DEFAULT_BACKTEST_REPORT } = require('../../services/cli_executor.ts') as {
  backendStats: (query: Record<string, unknown>) => Record<string, unknown>;
  backtestSummary: (report: unknown) => Record<string, unknown>;
  DEFAULT_BACKTEST_REPORT: string;
};

function readJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

const __routeExport = {
  path: '/api/backtest',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => ({
    ok: true,
    type: 'backtest_summary',
    hint: 'Use the CLI backtest command for the authoritative result; this route exposes the latest stats snapshot.',
    stats: backendStats(query),
    summary: backtestSummary(readJsonFile(DEFAULT_BACKTEST_REPORT)),
  }),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;
