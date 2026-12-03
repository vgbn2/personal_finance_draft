const YAHOO_INDEX_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  SPX: '^GSPC',
  NDX: '^NDX',
  DJI: '^DJI',
  VIX: '^VIX',
  RUT: '^RUT',
  DAX: '^GDAXI',
  FTSE: '^FTSE',
  N225: '^N225',
  IXIC: '^IXIC',
  FCHI: '^FCHI',
  HSI: '^HSI',
  AORD: '^AORD',
  IBEX: '^IBEX',
  MIB: 'FTSEMIB.MI',
});

const YAHOO_COMMODITY_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  XAUUSD: 'GC=F',
  XAGUSD: 'SI=F',
  XCUUSD: 'HG=F',
  USOIL: 'CL=F',
  UKOIL: 'BZ=F',
  NG: 'NG=F',
  WHEAT: 'ZW=F',
  CORN: 'ZC=F',
  SOYBN: 'ZS=F',
});

const YAHOO_FX_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  EURUSD: 'EURUSD=X',
  EURJPY: 'EURJPY=X',
  EURGBP: 'EURGBP=X',
  GBPUSD: 'GBPUSD=X',
  USDJPY: 'USDJPY=X',
  AUDUSD: 'AUDUSD=X',
  USDCAD: 'USDCAD=X',
  USDCHF: 'USDCHF=X',
  NZDUSD: 'NZDUSD=X',
  USDSEK: 'USDSEK=X',
});

const YAHOO_COMMODITY_REVERSE: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(YAHOO_COMMODITY_SYMBOLS).map(([symbol, providerSymbol]) => (
    [providerSymbol, symbol]
  ))),
);

module.exports = {
  YAHOO_INDEX_SYMBOLS,
  YAHOO_COMMODITY_SYMBOLS,
  YAHOO_COMMODITY_REVERSE,
  YAHOO_FX_SYMBOLS,
};
