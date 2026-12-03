/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/research/strategies.
 * What does it do?
 *   Strategy registry and alpha strategy definitions.
 * Why is it needed?
 *   Aligns backend/research/strategies 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/research/strategies" as const;
