/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/execution/brokers.
 * What does it do?
 *   Broker environment, capability, and adapter registry.
 * Why is it needed?
 *   Aligns backend/execution/brokers 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/execution/brokers" as const;
