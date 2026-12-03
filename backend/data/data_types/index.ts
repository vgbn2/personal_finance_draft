/**
 * What is it?
 *   Canonical TypeScript module boundary for backend/data/data_types.
 * What does it do?
 *   Market event, OHLCV bar, macro observation, and orderbook type contracts.
 * Why is it needed?
 *   Aligns backend/data/data_types 1-to-1 with the target domain layout while preserving backend/cpp_core/ intact.
 */
export const MODULE_DOMAIN = "backend/data/data_types" as const;
