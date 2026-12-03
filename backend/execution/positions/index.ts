/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/execution/positions.
 * What does it do?
 *   Portfolio state, PnL, and exposure monitoring contracts.
 * Why is it needed?
 *   Aligns backend/execution/positions 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/execution/positions" as const;
