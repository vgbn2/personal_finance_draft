/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/services/runtime.
 * What does it do?
 *   Runtime configuration, environment pipeline, paths, and cluster services.
 * Why is it needed?
 *   Aligns backend/services/runtime 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/services/runtime" as const;
