/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/execution/simulation.
 * What does it do?
 *   Paper broker, kill-switch, and execution simulation contracts.
 * Why is it needed?
 *   Aligns backend/execution/simulation 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/execution/simulation" as const;
