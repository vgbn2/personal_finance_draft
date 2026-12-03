/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/services/native.
 * What does it do?
 *   Native C++ core bridge service entrypoint (canonical C++ source lives in backend/cpp_core/).
 * Why is it needed?
 *   Aligns backend/services/native 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/services/native" as const;
