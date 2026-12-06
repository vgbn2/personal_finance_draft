const DEFAULT_PROVIDER_PRIORITY: Readonly<Record<string, number>> = {
  headway_mt5: 101,
  mt5: 100,
  webull: 92,
  alpaca: 88,
  polygon: 86,
  binance: 82,
  coinbase: 80,
  stooq: 62,
  yahoo: 58,
  fred: 55,
  default: 10,
};

const CURRENCY_CODES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'CNH', 'VND']);
const COMMODITY_SYMBOLS = new Set(['XAUUSD', 'XAGUSD', 'XCUUSD', 'USOIL', 'UKOIL', 'NG', 'WHEAT', 'CORN', 'SOYBN']);
const VN_EQUITY_SYMBOLS = new Set(['VCB', 'BID', 'CTG', 'TCB', 'FPT', 'CMG', 'VIC', 'VHM', 'VRE', 'VNM', 'MSN', 'HPG', 'FMC', 'GAS']);
const COMMODITY_ALIASES: Readonly<Record<string, string>> = {
  'GC=F': 'XAUUSD',
  'SI=F': 'XAGUSD',
  'HG=F': 'XCUUSD',
  'CL=F': 'USOIL',
  'BZ=F': 'UKOIL',
  'NG=F': 'NG',
  'ZW=F': 'WHEAT',
  'ZC=F': 'CORN',
  'ZS=F': 'SOYBN',
};
const INDEX_ALIASES: Readonly<Record<string, string>> = {
  US500: 'SPX',
  SP500: 'SPX',
  SPX500: 'SPX',
  NAS100: 'NDX',
  US100: 'NDX',
  DJ30: 'DJI',
  US30: 'DJI',
};

export interface QuoteRecord {
  symbol?: string;
  instrument?: string;
  instrument_id?: string;
  ticker?: string;
  family?: string;
  provider?: string;
  timeframe?: string;
  period?: string;
  quote_type?: string;
  timestamp?: string;
  time?: string;
  datetime?: string;
  date?: string;
  quality_score?: unknown;
  volume?: unknown;
  last_size?: unknown;
  bid?: unknown;
  ask?: unknown;
  last?: unknown;
  price?: unknown;
  close?: unknown;
  open?: unknown;
  high?: unknown;
  low?: unknown;
  [key: string]: unknown;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
}

function normalizeProvider(provider: unknown): string {
  return String(provider || 'unknown').trim().toLowerCase();
}

function normalizeFamily(family: unknown): string | null {
  const value = String(family || '').trim().toLowerCase();
  if (['stock', 'stocks', 'equity', 'equities'].includes(value)) return 'equities';
  if (['index', 'indices'].includes(value)) return 'indices';
  if (['forex', 'currency', 'currencies', 'fx'].includes(value)) return 'fx';
  if (['commodity', 'commodities'].includes(value)) return 'commodities';
  if (['crypto', 'cryptocurrency'].includes(value)) return 'crypto';
  return value || null;
}

function normalizeSymbol(symbol: unknown, family: string | null = null): string {
  const raw = String(symbol || '').trim().toUpperCase();
  if (COMMODITY_ALIASES[raw]) return COMMODITY_ALIASES[raw]!;
  if (raw.endsWith('.VN')) {
    const base = raw.slice(0, -3);
    if (VN_EQUITY_SYMBOLS.has(base)) return base;
  }
  const hadUsSuffix = /\.(US|us)$|:(US|us)$|\/(US|us)$/.test(raw.trim());
  let value = raw.replace(/\s+/g, '');
  value = value.replace(/[./:_-]/g, '');
  value = INDEX_ALIASES[value] || value;
  if (family === 'crypto' && value.endsWith('USD') && !value.endsWith('USDT')) {
    value = `${value.slice(0, -3)}USDT`;
  } else if (family && family !== 'crypto') {
    value = value.replace(/USDT$/, 'USD');
  }
  if ((family === 'equities' || !family) && hadUsSuffix && value.endsWith('US') && value.length > 2) {
    value = value.slice(0, -2);
  }
  if (value.endsWith('VN') && VN_EQUITY_SYMBOLS.has(value.slice(0, -2))) {
    value = value.slice(0, -2);
  }
  return value;
}

function inferFamily(symbol: unknown, explicitFamily: unknown = null): string {
  const normalizedFamily = normalizeFamily(explicitFamily);
  if (normalizedFamily) return normalizedFamily;

  const normalized = normalizeSymbol(symbol);
  if (COMMODITY_SYMBOLS.has(normalized)) return 'commodities';
  if (Object.values(INDEX_ALIASES).includes(normalized) || ['SPX', 'NDX', 'DJI', 'VIX'].includes(normalized)) return 'indices';
  if (normalized.length === 6 && CURRENCY_CODES.has(normalized.slice(0, 3)) && CURRENCY_CODES.has(normalized.slice(3))) return 'fx';
  if (['BTCUSD', 'ETHUSD', 'BNBUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'SUIUSD', 'ADAUSD', 'BTCUSDT', 'ETHUSDT'].includes(normalized)) return 'crypto';
  return 'equities';
}

function providerRank(provider: unknown, priority: Readonly<Record<string, number>> = DEFAULT_PROVIDER_PRIORITY): number {
  const normalized = normalizeProvider(provider);
  return priority[normalized] ?? priority.default ?? 0;
}

function quoteIdentity(record: QuoteRecord): string {
  const family = inferFamily(record.symbol || record.instrument_id, record.family);
  const symbol = normalizeSymbol(record.symbol || record.instrument_id, family);
  return [
    family,
    symbol,
    record.timeframe || record.quote_type || 'point',
    record.timestamp || '',
  ].join(':');
}

function selectPreferredQuoteRecords(
  records: QuoteRecord[],
  options: { providerPriority?: Readonly<Record<string, number>> } = {},
): QuoteRecord[] {
  const priority = options.providerPriority || DEFAULT_PROVIDER_PRIORITY;
  const selected = new Map<string, QuoteRecord>();

  const seriesCounts = new Map<string, Map<string, number>>();
  for (const record of records || []) {
    const family = inferFamily(record.symbol || record.instrument_id, record.family);
    const symbol = normalizeSymbol(record.symbol || record.instrument_id, family);
    const seriesKey = `${family}:${symbol}:${record.timeframe || 'point'}`;
    const provider = normalizeProvider(record.provider);

    let counts = seriesCounts.get(seriesKey);
    if (!counts) {
      counts = new Map();
      seriesCounts.set(seriesKey, counts);
    }
    counts.set(provider, (counts.get(provider) || 0) + 1);
  }

  const getEnrichedScore = (record: QuoteRecord): number => {
    const rank = providerRank(record.provider, priority);
    const family = inferFamily(record.symbol || record.instrument_id, record.family);
    const symbol = normalizeSymbol(record.symbol || record.instrument_id, family);
    const seriesKey = `${family}:${symbol}:${record.timeframe || 'point'}`;
    const provider = normalizeProvider(record.provider);

    const count = seriesCounts.get(seriesKey)?.get(provider) || 0;
    const quality = finiteNumber(record.quality_score) ?? 0;
    const volume = finiteNumber(record.volume) ?? finiteNumber(record.last_size) ?? 0;

    return (rank * 1000000000) + (Math.min(count, 999999) * 1000) + (quality * 10) + Math.min(volume, 9);
  };

  for (const record of records || []) {
    const key = quoteIdentity(record);
    const existing = selected.get(key);
    if (!existing || getEnrichedScore(record) > getEnrichedScore(existing)) {
      selected.set(key, record);
    }
  }
  return Array.from(selected.values());
}

function quoteRowsFromPayload(payload: unknown): QuoteRecord[] {
  if (Array.isArray(payload)) return payload as QuoteRecord[];
  if (!payload || typeof payload !== 'object') return [];
  const p = payload as Record<string, unknown>;
  return [
    ...(Array.isArray(p.sources) ? (p.sources as QuoteRecord[]) : []),
    ...(Array.isArray(p.quotes) ? (p.quotes as QuoteRecord[]) : []),
    ...(Array.isArray(p.ticks) ? (p.ticks as QuoteRecord[]) : []),
    ...(Array.isArray(p.bars) ? (p.bars as QuoteRecord[]) : []),
  ];
}

function normalizeExternalQuoteRecord(row: QuoteRecord | null | undefined, provider?: string, options: { family?: string } = {}) {
  // What is it? Null/non-object record guard in quote normalization.
  // What does it do? Returns null before accessing properties on malformed or null quote rows.
  // Why is it needed? Without this guard, null entries in external quote payloads crash normalization with TypeError instead of being quarantined.
  if (!row || typeof row !== 'object') {
    return null;
  }
  const sourceProvider = normalizeProvider(row.provider || provider);
  const rawSymbol = row.symbol || row.instrument || row.instrument_id || row.ticker;
  const family = inferFamily(rawSymbol, row.family || options.family);
  const symbol = normalizeSymbol(rawSymbol, family);
  const timestamp = row.timestamp || row.time || row.datetime || row.date;
  const parsedTimestamp = Date.parse(timestamp || '');
  const bid = finiteNumber(row.bid);
  const ask = finiteNumber(row.ask);
  const rawLast = finiteNumber(row.last) ?? finiteNumber(row.price) ?? finiteNumber(row.close);
  const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const last = rawLast !== null && rawLast > 0 ? rawLast : null;
  const close = last ?? mid;
  if (!symbol || !Number.isFinite(parsedTimestamp) || close === null) {
    return null;
  }

  const open = finiteNumber(row.open) ?? close;
  const high = finiteNumber(row.high) ?? Math.max(open, close);
  const low = finiteNumber(row.low) ?? Math.min(open, close);
  const volume = finiteNumber(row.volume) ?? finiteNumber(row.last_size) ?? 0;
  const timeframe = row.timeframe || row.period || 'tick';
  const isTick = String(timeframe).toLowerCase() === 'tick' && row.open == null && row.high == null && row.low == null;
  return {
    family,
    provider: sourceProvider,
    symbol,
    timeframe,
    timestamp: new Date(parsedTimestamp).toISOString(),
    open,
    high,
    low,
    close,
    volume,
    bid,
    ask,
    last: close,
    quote_type: isTick ? 'tick' : 'bar',
    source: `${sourceProvider}-quote-import`,
    source_url: `${sourceProvider}://local-quote-export`,
  };
}

function externalQuoteRejection(row: QuoteRecord, provider?: string, options: { family?: string } = {}): string {
  if (!row || typeof row !== 'object') {
    return 'invalid_row';
  }

  const rawSymbol = row.symbol || row.instrument || row.instrument_id || row.ticker;
  const family = inferFamily(rawSymbol, row.family || options.family);
  const symbol = normalizeSymbol(rawSymbol, family);
  if (!symbol) {
    return 'missing_symbol';
  }

  const timestamp = row.timestamp || row.time || row.datetime || row.date;
  if (!Number.isFinite(Date.parse(timestamp || ''))) {
    return 'invalid_timestamp';
  }

  const bid = finiteNumber(row.bid);
  const ask = finiteNumber(row.ask);
  const rawLast = finiteNumber(row.last) ?? finiteNumber(row.price) ?? finiteNumber(row.close);
  const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const last = rawLast !== null && rawLast > 0 ? rawLast : null;
  if ((last ?? mid) === null) {
    return 'missing_price';
  }

  return `unknown_${normalizeProvider(provider)}`;
}

function summarizeExternalQuoteRejections(rejected: Array<{ reason: string }>): Record<string, number> {
  return rejected.reduce<Record<string, number>>((acc, item) => {
    acc[item.reason] = (acc[item.reason] || 0) + 1;
    return acc;
  }, {});
}

function normalizeExternalQuotePayloadWithReport(payload: unknown, provider?: string, options: { family?: string } = {}) {
  const rows = quoteRowsFromPayload(payload);
  const records: NonNullable<ReturnType<typeof normalizeExternalQuoteRecord>>[] = [];
  const rejected: Array<{ row_index: number; provider: string; symbol: string | null; reason: string }> = [];

  rows.forEach((row, index) => {
    const record = normalizeExternalQuoteRecord(row, provider, options);
    if (record) {
      records.push(record);
      return;
    }

    rejected.push({
      row_index: index,
      provider: normalizeProvider(row?.provider || provider),
      symbol: (row?.symbol || row?.instrument || row?.instrument_id || row?.ticker || null) as string | null,
      reason: externalQuoteRejection(row, provider, options),
    });
  });

  return {
    records,
    rejected,
    report: {
      input_rows: rows.length,
      usable_records: records.length,
      rejected_records: rejected.length,
      rejection_reasons: summarizeExternalQuoteRejections(rejected),
    },
  };
}

function normalizeExternalQuotePayload(payload: unknown, provider?: string, options: { family?: string } = {}) {
  return normalizeExternalQuotePayloadWithReport(payload, provider, options).records;
}

export { DEFAULT_PROVIDER_PRIORITY, externalQuoteRejection, inferFamily, normalizeExternalQuotePayload, normalizeExternalQuotePayloadWithReport, normalizeExternalQuoteRecord, normalizeFamily, normalizeProvider, normalizeSymbol, providerRank, quoteIdentity, selectPreferredQuoteRecords, summarizeExternalQuoteRejections };
