/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/data/ingestion.
 * What does it do?
 *   Market, options, prediction, and social data ingestion entrypoints.
 * Why is it needed?
 *   Aligns backend/data/ingestion 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/data/ingestion" as const;
