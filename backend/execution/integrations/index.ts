/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/execution/integrations.
 * What does it do?
 *   External broker terminal integrations (IBKR, MT5).
 * Why is it needed?
 *   Aligns backend/execution/integrations 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/execution/integrations" as const;
