/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/research/contracts.
 * What does it do?
 *   Analysis, promotion gate, and hypothesis contract definitions.
 * Why is it needed?
 *   Aligns backend/research/contracts 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/research/contracts" as const;
