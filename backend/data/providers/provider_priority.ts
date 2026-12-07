/**
 * What is it? Canonical provider precedence contract for canonical bins and immutable segments.
 * What does it do? Maps each provider identifier to a numeric priority weight (higher wins timestamp conflicts).
 * Why is it needed? Ensures deterministic conflict resolution across storage and segment writers.
 */
const PROVIDER_PRIORITY: Readonly<Record<string, number>> = Object.freeze({
  binance: 3,
  alpaca: 3,
  yahoo: 1,
  twelvedata: 1,
  frankfurter: 1,
  ecb: 1,
});

export { PROVIDER_PRIORITY };
export default PROVIDER_PRIORITY;
