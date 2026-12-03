/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/execution/risk_management.
 * What does it do?
 *   Pre-trade risk checks, drawdown guard, and sizing contracts.
 * Why is it needed?
 *   Aligns backend/execution/risk_management 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/execution/risk_management" as const;
