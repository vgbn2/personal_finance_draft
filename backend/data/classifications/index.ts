/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/data/classifications.
 * What does it do?
 *   Asset classification and instrument taxonomy boundary (C++ engine remains in backend/cpp_core/).
 * Why is it needed?
 *   Aligns backend/data/classifications 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/data/classifications" as const;
