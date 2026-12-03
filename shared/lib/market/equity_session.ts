const NYSE_OPEN_MINUTES = 9 * 60 + 30;
const NYSE_CLOSE_MINUTES = 16 * 60;

export interface SessionBar {
  timestamp?: string;
  family?: string;
  timeframe?: string;
  [key: string]: unknown;
}

export interface ExchangeSession {
  tz: string;
  open: [number, number];
  close: [number, number];
  breakOpen: [number, number] | null;
  breakClose: [number, number] | null;
}

function etMinuteOfDay(isoTimestamp: string): number {
  const d = new Date(isoTimestamp);
  const etStr = d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = etStr.split(':');
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  return h * 60 + m;
}

function filterEquitySessionGaps<T extends SessionBar>(bars: T[]): T[] {
  if (!Array.isArray(bars) || bars.length === 0) return bars;

  const kept: T[] = [];
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    if (!bar || !bar.timestamp) continue;
    const ms = Date.parse(bar.timestamp);
    if (!Number.isFinite(ms)) continue;
    let minute: number;
    try { minute = etMinuteOfDay(bar.timestamp); } catch { continue; }
    if (minute < NYSE_OPEN_MINUTES || minute >= NYSE_CLOSE_MINUTES) continue;
    kept.push(bar);
  }
  return kept;
}

const SESSION_GUARDED_FAMILIES: Readonly<Record<string, boolean>> = { equities: true, indices: true };
const SUB_DAILY_TFS: Readonly<Record<string, boolean>> = { '1m': true, '5m': true, '15m': true, '30m': true, '1h': true, '4h': true };

function guardEquitySessionBars<T extends SessionBar>(records: T[]): { records: T[]; dropped: number } {
  if (!Array.isArray(records) || records.length === 0) return { records, dropped: 0 };

  const kept: T[] = [];
  let dropped = 0;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    const fam = String(rec.family || '').toLowerCase();
    const guarded = Boolean(SESSION_GUARDED_FAMILIES[fam] && rec.timeframe && SUB_DAILY_TFS[rec.timeframe]);
    if (!guarded || !rec.timestamp) { kept.push(rec); continue; }
    let minute: number;
    try { minute = etMinuteOfDay(rec.timestamp); } catch { kept.push(rec); continue; }
    if (minute < NYSE_OPEN_MINUTES || minute >= NYSE_CLOSE_MINUTES) { dropped++; continue; }
    kept.push(rec);
  }
  return { records: kept, dropped };
}

const EXCHANGE_SESSIONS: Readonly<Record<string, ExchangeSession>> = Object.freeze({
  NYSE: { tz: 'America/New_York', open: [9, 30], close: [16, 0], breakOpen: null, breakClose: null },
  HOSE: { tz: 'Asia/Ho_Chi_Minh', open: [9, 0], close: [15, 0], breakOpen: [11, 30], breakClose: [13, 0] },
  HNX: { tz: 'Asia/Ho_Chi_Minh', open: [9, 0], close: [15, 0], breakOpen: [11, 30], breakClose: [13, 0] },
  SGX: { tz: 'Asia/Singapore', open: [9, 0], close: [17, 0], breakOpen: [12, 0], breakClose: [13, 0] },
});

function getExchangeSession(market?: string): ExchangeSession {
  const key = String(market || 'NYSE').toUpperCase();
  return EXCHANGE_SESSIONS[key] || EXCHANGE_SESSIONS.NYSE!;
}

module.exports = {
  NYSE_OPEN_MINUTES,
  NYSE_CLOSE_MINUTES,
  SESSION_GUARDED_FAMILIES,
  SUB_DAILY_TFS,
  filterEquitySessionGaps,
  guardEquitySessionBars,
  EXCHANGE_SESSIONS,
  getExchangeSession,
};
