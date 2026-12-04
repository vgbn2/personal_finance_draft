'use strict';

const { stripAnsi } = require('../../shared/lib/ui/ansi.ts');

type SelectOption = string | { label: string; value: unknown };

interface FlagMeta {
  t?: string;
  def?: unknown;
  opts?: SelectOption[];
}

interface ExecCommand {
  id: string;
  flags?: Record<string, FlagMeta>;
}

interface UniverseEntry {
  symbol: string;
  family?: string;
  market?: string;
  sector?: string;
  category?: string;
}

interface PickerRow {
  type: 'custom' | 'header' | 'item';
  value?: string;
  groupKey: string | null;
  label?: string;
}

function splitWords(str: unknown): string[] {
  return String(str || '').trim().split(/\s+/).filter(Boolean);
}

function isPlaceholderSelect(meta: FlagMeta | null | undefined): boolean {
  return !!meta && meta.t === 'sel' && Array.isArray(meta.opts) &&
    meta.opts.length === 1 && typeof meta.opts[0] === 'string' && /^</.test(meta.opts[0]);
}

function defaultFlagValues(cmd: ExecCommand | null | undefined): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, meta] of Object.entries((cmd && cmd.flags) || {})) {
    values[key] = meta.def;
  }
  return values;
}

function optionValue(opt: SelectOption): unknown {
  return (opt && typeof opt === 'object') ? opt.value : opt;
}

function optionLabel(meta: FlagMeta | null | undefined, value: unknown): unknown {
  const opts = (meta && meta.opts) || [];
  const found = opts.find((opt) => optionValue(opt) === value);
  if (found && typeof found === 'object') return found.label;
  return value;
}

function cycleOption(meta: FlagMeta | null | undefined, current: unknown, dir: number): unknown {
  const opts = (meta && meta.opts) || [];
  if (opts.length === 0) return current;
  const values = opts.map(optionValue);
  let idx = values.indexOf(current);
  if (idx === -1) idx = 0;
  idx = ((idx + dir) % opts.length + opts.length) % opts.length;
  return values[idx];
}

function loadStrategyOptions(): Array<{ label: string; value: unknown }> {
  try {
    const { registeredStrategyOptions } = require('../cli/commands/strategies/strategy.ts') as {
      registeredStrategyOptions: () => Array<{ label: string; value: unknown }>;
    };
    return registeredStrategyOptions().map((opt) => ({ label: stripAnsi(opt.label), value: opt.value }));
  } catch {
    return [];
  }
}

function buildArgv(cmd: ExecCommand, flagValues?: Record<string, unknown> | null): string[] {
  const argv = splitWords(cmd.id);
  const values = flagValues || {};
  for (const [key, meta] of Object.entries((cmd && cmd.flags) || {})) {
    const value = values[key];
    if (meta.t === 'yn') {
      if (value) argv.push(key);
      continue;
    }
    if (value === undefined || value === null) continue;
    const str = String(value).trim();
    if (str === '') continue;
    argv.push(key, str);
  }
  return argv;
}

// Maps a cockpit-model health state to a status-dot glyph + semantic tone.
// Presentation-agnostic on purpose (no color values) — the Ink renderer owns
// the palette; this just classifies the 4 states buildCockpitModel()'s
// status fields actually produce ('available'/'ok' -> good, 'warn' -> warn,
// anything else incl. 'unavailable' -> bad).
function healthDot(state: unknown): { tone: 'good' | 'warn' | 'bad'; glyph: string } {
  if (state === 'available' || state === 'ok') return { tone: 'good', glyph: '●' };
  if (state === 'warn') return { tone: 'warn', glyph: '◐' };
  return { tone: 'bad', glyph: '●' };
}

let _buildCockpitModel: (() => { status: { backend: string; cache: string; quote_provider: string } }) | null = null;

function loadDashboardHealth(): { backend: string; cache: string; quote_provider: string } {
  try {
    if (!_buildCockpitModel) {
      _buildCockpitModel = (require('../cli/commands/operational/status.ts') as {
        buildCockpitModel: () => { status: { backend: string; cache: string; quote_provider: string } };
      }).buildCockpitModel;
    }
    const model = _buildCockpitModel();
    return { backend: model.status.backend, cache: model.status.cache, quote_provider: model.status.quote_provider };
  } catch {
    return { backend: 'unavailable', cache: 'warn', quote_provider: 'warn' };
  }
}

async function loadFullSymbolUniverse(): Promise<Array<{ symbol: string; category: string; sector: string }>> {
  try {
    const { get_Full_Universe_Symbols } = require('../cli/lib/utils.ts') as {
      get_Full_Universe_Symbols: () => Promise<UniverseEntry[]>;
    };
    const universe = await get_Full_Universe_Symbols();
    return universe.map((u) => ({
      symbol: u.symbol,
      category: `${String(u.family || 'other').toUpperCase()}: ${u.market || 'GLOBAL'}`,
      sector: u.sector || u.family || 'Uncategorized',
    }));
  } catch {
    return [];
  }
}

// Flattens the universe into a renderable row list for the picker overlay:
// one header row per (category, sector) pair present in the filtered set,
// followed by its symbol rows -- mirrors the legacy buildHierarchy() +
// buildChoices() shape (engine/asset_picker.ts), just pre-flattened for a
// React list instead of an ANSI-rendered one. A query filters by substring
// match against symbol/category/sector; when the query doesn't exactly
// match any known symbol, a leading "custom" row lets the user select the
// typed text itself (e.g. for `ingest`, which can fetch a symbol that isn't
// in the cache yet) -- the picker is an enhanced browser, not a restriction.
const MARKET_FAMILIES = ['ALL', 'CRYPTO', 'FX', 'COMMODITIES', 'INDICES', 'EQUITIES'];

function buildSymbolPickerRows(universe: UniverseEntry[] | null | undefined, query: unknown, marketFilter = 'ALL'): PickerRow[] {
  const list = universe || [];
  const q = String(query || '').trim().toLowerCase();
  const targetMarket = String(marketFilter || 'ALL').toUpperCase();

  const filtered = list.filter((u) => {
    if (targetMarket !== 'ALL') {
      const fam = (u.family || u.category || '').toUpperCase();
      if (!fam.includes(targetMarket)) return false;
    }
    if (!q) return true;
    return (
      u.symbol.toLowerCase().includes(q) ||
      (u.category && u.category.toLowerCase().includes(q)) ||
      (u.sector && u.sector.toLowerCase().includes(q))
    );
  });

  const groups = new Map<string, { category: string; sector: string; items: UniverseEntry[] }>();
  for (const u of filtered) {
    const cat = u.category || 'OTHER';
    const sec = u.sector || 'Uncategorized';
    const groupKey = `${cat}::${sec}`;
    if (!groups.has(groupKey)) groups.set(groupKey, { category: cat, sector: sec, items: [] });
    groups.get(groupKey)!.items.push(u);
  }

  const rows: PickerRow[] = [];
  const trimmedQuery = String(query || '').trim();
  const exactMatch = q && list.some((u) => u.symbol.toLowerCase() === q);
  if (trimmedQuery && !exactMatch) {
    rows.push({ type: 'custom', value: trimmedQuery.toUpperCase(), groupKey: null });
  }
  [...groups.keys()].sort().forEach((groupKey) => {
    const { category, sector, items } = groups.get(groupKey)!;
    rows.push({ type: 'header', groupKey, label: `${category} — ${sector}` });
    items.slice().sort((a, b) => a.symbol.localeCompare(b.symbol))
      .forEach((u) => rows.push({ type: 'item', value: u.symbol, groupKey }));
  });
  return rows;
}

function groupValuesFor(rows: PickerRow[], groupKey: string): string[] {
  return rows.filter((r) => r.type === 'item' && r.groupKey === groupKey && r.value).map((r) => r.value!);
}

function toggleSet<T>(set: Iterable<T>, values: T[]): Set<T> {
  const next = new Set(set);
  const allIn = values.length > 0 && values.every((v) => next.has(v));
  if (allIn) values.forEach((v) => next.delete(v));
  else values.forEach((v) => next.add(v));
  return next;
}

function firstSelectableIndex(rows: PickerRow[], multi: boolean): number {
  if (multi) return 0;
  const idx = rows.findIndex((r) => r.type !== 'header');
  return idx === -1 ? 0 : idx;
}

function isInteractiveCmd(cmdStr: string, interactiveCmds: Iterable<string>): boolean {
  return Array.from(interactiveCmds).some((ic) => {
    if (ic === 'mt5') {
      return cmdStr === 'mt5';
    }
    return cmdStr === ic || cmdStr.startsWith(ic + ' ');
  });
}

function readDaemonStatus(statusPath: string): Record<string, unknown> | null {
  const fs = require('node:fs') as typeof import('node:fs');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(statusPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.pid !== 'number') return null;
  try {
    process.kill(parsed.pid, 0);
  } catch {
    return null;
  }
  if (parsed.status !== 'running' && parsed.status !== 'sleeping') return null;
  return parsed;
}

function renderProgressBar(completed: number, total: number, width = 10): string {
  if (!Number.isFinite(total) || total <= 0) return '░'.repeat(width);
  const ratio = Math.max(0, Math.min(1, completed / total));
  const filled = Math.round(ratio * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

module.exports = {
  splitWords, isPlaceholderSelect, defaultFlagValues, cycleOption, buildArgv,
  optionValue, optionLabel, stripAnsi, loadStrategyOptions, healthDot, loadDashboardHealth,
  isInteractiveCmd, loadFullSymbolUniverse, buildSymbolPickerRows, groupValuesFor, toggleSet,
  firstSelectableIndex, readDaemonStatus, renderProgressBar,
};
