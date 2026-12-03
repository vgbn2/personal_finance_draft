/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/data/feeds.
 * What does it do?
 *   Quote feed and exchange adapter contracts.
 * Why is it needed?
 *   Aligns backend/data/feeds 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/data/feeds" as const;
