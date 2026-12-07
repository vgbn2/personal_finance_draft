const test = require('node:test');
const assert = require('node:assert/strict');
const {
  YAHOO_COMMODITY_REVERSE,
  YAHOO_COMMODITY_SYMBOLS,
  YAHOO_FX_SYMBOLS,
  YAHOO_INDEX_SYMBOLS,
} = require('../../../../backend/data/providers/provider_symbols.ts');

test('exports the canonical Yahoo symbol maps and exact reverse commodity map', () => {
  assert.deepEqual(YAHOO_INDEX_SYMBOLS, {
    SPX: '^GSPC', NDX: '^NDX', DJI: '^DJI', VIX: '^VIX', RUT: '^RUT', DAX: '^GDAXI', FTSE: '^FTSE',
    N225: '^N225', IXIC: '^IXIC', FCHI: '^FCHI', HSI: '^HSI', AORD: '^AORD', IBEX: '^IBEX', MIB: 'FTSEMIB.MI',
  });
  assert.deepEqual(YAHOO_COMMODITY_SYMBOLS, {
    XAUUSD: 'GC=F', XAGUSD: 'SI=F', XCUUSD: 'HG=F', USOIL: 'CL=F', UKOIL: 'BZ=F',
    NG: 'NG=F', WHEAT: 'ZW=F', CORN: 'ZC=F', SOYBN: 'ZS=F',
  });
  assert.deepEqual(YAHOO_COMMODITY_REVERSE, {
    'GC=F': 'XAUUSD', 'SI=F': 'XAGUSD', 'HG=F': 'XCUUSD', 'CL=F': 'USOIL', 'BZ=F': 'UKOIL',
    'NG=F': 'NG', 'ZW=F': 'WHEAT', 'ZC=F': 'CORN', 'ZS=F': 'SOYBN',
  });
  assert.deepEqual(YAHOO_FX_SYMBOLS, {
    EURUSD: 'EURUSD=X', EURJPY: 'EURJPY=X', EURGBP: 'EURGBP=X', GBPUSD: 'GBPUSD=X', USDJPY: 'USDJPY=X',
    AUDUSD: 'AUDUSD=X', USDCAD: 'USDCAD=X', USDCHF: 'USDCHF=X', NZDUSD: 'NZDUSD=X', USDSEK: 'USDSEK=X',
  });
});
