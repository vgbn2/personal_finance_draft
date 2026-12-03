/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/execution/paper.
 * What does it do?
 *   Virtual paper trading and checksummed paper ledger entrypoints.
 * Why is it needed?
 *   Aligns backend/execution/paper 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/execution/paper" as const;
