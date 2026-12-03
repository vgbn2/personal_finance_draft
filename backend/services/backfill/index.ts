/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/services/backfill.
 * What does it do?
 *   Historical market data backfill daemon and scheduling services.
 * Why is it needed?
 *   Aligns backend/services/backfill 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/services/backfill" as const;
