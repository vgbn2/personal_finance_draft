const binance = require('./binance.ts');
const coinbase = require('./coinbase.ts');
const yahoo = require('./yahoo.ts');
const macro = require('./macro.ts');
const alternative = require('./alternative.ts');
const fx = require('./fx.ts');
const common = require('./common.ts');
const weather = require('./weather.ts');
const interest = require('./interest.ts');
const alpaca = require('./alpaca.ts');
const tradingview = require('./tradingview.ts');
const coingecko = require('./coingecko.ts');
const finnhub = require('./finnhub.ts');
const twelve = require('./twelve.ts');
const ecb = require('./ecb.ts');

module.exports = {
  ...binance,
  ...coinbase,
  ...yahoo,
  ...macro,
  ...alternative,
  ...fx,
  ...weather,
  ...interest,
  ...alpaca,
  ...tradingview,
  ...coingecko,
  ...finnhub,
  ...twelve,
  ...ecb,
  ...common
};
