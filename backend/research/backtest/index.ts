/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/research/backtest.
 * What does it do?
 *   Historical backtest and walk-forward evaluation entrypoints.
 * Why is it needed?
 *   Aligns backend/research/backtest 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/research/backtest" as const;
