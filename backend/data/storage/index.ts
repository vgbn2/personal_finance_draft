/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/data/storage.
 * What does it do?
 *   Binary time-series and cache storage adapters.
 * Why is it needed?
 *   Aligns backend/data/storage 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/data/storage" as const;
