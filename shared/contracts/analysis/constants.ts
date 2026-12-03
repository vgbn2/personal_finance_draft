const SCHEMA_VERSION = 3;

const FAMILIES = Object.freeze([
  'equity',
  'cryptoasset',
  'fx_pair',
  'commodity',
  'index',
] as const);

const SUBTYPES = Object.freeze([
  'common_stock',
  'native_chain',
  'protocol_token',
  'exchange_or_meme_token',
  'fx_pair',
  'energy',
  'metals',
  'agriculture',
  'index',
] as const);

const DOMAINS = Object.freeze([
  'technical',
  'fundamental',
  'macro',
  'onchain',
  'market_structure',
  'breadth',
  'supply_demand',
  'positioning',
  'sentiment',
  'catalyst',
  'data_quality',
] as const);

const DIRECTIONS = Object.freeze(['long', 'short', 'neutral'] as const);
const DECISION_STATES = Object.freeze(['eligible', 'degraded', 'excluded'] as const);
const QUALITIES = Object.freeze(['verified', 'estimated', 'degraded', 'unknown'] as const);
const HORIZONS = Object.freeze(['3m', 'intraday', '1d', '1w', '1m', '1y'] as const);

module.exports = {
  SCHEMA_VERSION,
  FAMILIES,
  SUBTYPES,
  DOMAINS,
  DIRECTIONS,
  DECISION_STATES,
  QUALITIES,
  HORIZONS,
};
