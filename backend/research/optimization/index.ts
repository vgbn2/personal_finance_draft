/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/research/optimization.
 * What does it do?
 *   Grid and global parameter sweep optimization entrypoints.
 * Why is it needed?
 *   Aligns backend/research/optimization 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/research/optimization" as const;
