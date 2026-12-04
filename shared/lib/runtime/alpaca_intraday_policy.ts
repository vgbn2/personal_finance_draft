'use strict';

const ALL_SUPPORTED_TIMEFRAMES = Object.freeze(['1m', '5m', '15m', '1h', '1d'] as const);
const DEFAULT_ALLOWED_TIMEFRAMES = ALL_SUPPORTED_TIMEFRAMES;
type EntryIntent = { utcDay: string; status: string; reservedNotional: number };
type EntryBudgetRequest = { requestedNotional: number; perOrderMaxNotional: number; dailyMaxNotional: number; entryIntents: EntryIntent[]; now?: string };

function parseAllowedTimeframes(value: readonly string[] | string = DEFAULT_ALLOWED_TIMEFRAMES): string[] {
  const values: readonly string[] = Array.isArray(value) ? value : String(value).split(',');
  const normalized = [...new Set(values.map((item) => String(item).trim()).filter(Boolean))];
  if (normalized.length === 0 || normalized.some((item) => !ALL_SUPPORTED_TIMEFRAMES.includes(item as typeof ALL_SUPPORTED_TIMEFRAMES[number]))) {
    throw new Error('alpaca_paper_allowed_timeframes_invalid');
  }
  return normalized;
}

function positiveLimit(value: number | string, name: string): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${name}_invalid`);
  return number;
}

function utcDay(iso = new Date().toISOString()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) throw new Error('alpaca_paper_timestamp_invalid');
  return date.toISOString().slice(0, 10);
}

function usedEntryNotional(entryIntents: EntryIntent[] = [], day: string): number {
  return entryIntents.reduce((total, intent) => (
    intent?.utcDay === day && ['reserved', 'submitted', 'confirmed'].includes(intent.status)
      ? total + Number(intent.reservedNotional || 0)
      : total
  ), 0);
}

function decideEntryBudget({ requestedNotional, perOrderMaxNotional, dailyMaxNotional, entryIntents, now }: EntryBudgetRequest) {
  const requested = positiveLimit(requestedNotional, 'alpaca_paper_requested_notional');
  const perOrder = positiveLimit(perOrderMaxNotional, 'alpaca_paper_per_order_notional');
  const daily = positiveLimit(dailyMaxNotional, 'alpaca_paper_daily_notional');
  const day = utcDay(now);
  const used = usedEntryNotional(entryIntents, day);
  const remaining = Math.max(0, daily - used);
  const approvedNotional = Math.min(requested, perOrder, remaining);
  return { ok: approvedNotional > 0, utcDay: day, usedNotional: used, remainingNotional: remaining,
    approvedNotional, reason: approvedNotional > 0 ? null : 'alpaca_paper_daily_budget_exhausted' };
}

module.exports = { ALL_SUPPORTED_TIMEFRAMES, DEFAULT_ALLOWED_TIMEFRAMES, parseAllowedTimeframes, positiveLimit, utcDay, usedEntryNotional, decideEntryBudget };
