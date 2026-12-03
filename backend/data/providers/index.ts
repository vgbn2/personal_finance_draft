/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/data/providers.
 * What does it do?
 *   External market data provider adapters.
 * Why is it needed?
 *   Aligns backend/data/providers 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/data/providers" as const;
