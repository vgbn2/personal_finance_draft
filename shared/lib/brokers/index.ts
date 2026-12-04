const { spec: alpaca, buildAlpacaReport, resolveAlpacaSettings } = require('./alpaca_env');
const { spec: gateio, buildGateIoReport, resolveGateIoSettings } = require('./gateio_env');
const { signGateIoRequest, sha512Hex } = require('./gateio_sign');
const { spec: mt5, buildMt5Report, resolveMt5Settings } = require('./mt5_env');
const { spec: polymarket, buildPolymarketReport } = require('./polymarket_env');

const REGISTRY: Record<string, { broker: string }> = {
  alpaca,
  gateio,
  mt5,
  polymarket,
};

const BUILDERS: Record<string, (env?: Record<string, string | undefined>, options?: Record<string, unknown>) => unknown> = {
  alpaca: buildAlpacaReport,
  gateio: buildGateIoReport,
  mt5: buildMt5Report,
  polymarket: buildPolymarketReport,
};

function listBrokers() {
  return Object.keys(REGISTRY);
}

function getBrokerSpec(name: unknown) {
  return REGISTRY[String(name || '').toLowerCase()] || null;
}

function buildBrokerReport(name: unknown, env: Record<string, string | undefined> = process.env, options: Record<string, unknown> = {}) {
  const spec = getBrokerSpec(name);
  if (!spec) return null;
  const builder = BUILDERS[spec.broker];
  return builder ? builder(env, options) : null;
}

module.exports = {
  REGISTRY,
  BUILDERS,
  listBrokers,
  getBrokerSpec,
  buildBrokerReport,
  resolveAlpacaSettings,
  resolveGateIoSettings,
  resolveMt5Settings,
  signGateIoRequest,
  sha512Hex,
};
