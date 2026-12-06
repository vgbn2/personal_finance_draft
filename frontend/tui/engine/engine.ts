'use strict';

const readline = require('node:readline') as typeof import('node:readline');

interface AnsiGlyphs {
  hline: string;
  warning: string;
  [key: string]: string;
}

interface AnsiSemantic {
  HEADER: string;
  ERROR: string;
  SUCCESS: string;
  WARN: string;
  [key: string]: string;
}

interface AnsiModule {
  KEY_ESC: string;
  KEY_CTRL_C: string;
  KEY_BS: string;
  KEY_UP: string;
  KEY_DOWN: string;
  GLYPH: AnsiGlyphs;
  SEMANTIC: AnsiSemantic;
  BOLD: string;
  c: (color: string, text: string) => string;
  muted: (text: string) => string;
}

interface SettingsRuntimeModule {
  formatTimeForSettings: () => string;
  layoutConfig: () => { multiSelectPageSize: number; selectPageSize: number };
}

interface ExitGuardModule {
  registerCtrlCPress: () => boolean;
}

interface VisualizationsModule {
  renderSigmaSparkline: (mean: number, stddev: number, currentPrice: number, width?: number) => string;
  renderCorrelationHeatmap: (
    labels: string[],
    values: number[][],
    prices?: Record<string, number>,
    meta?: Record<string, unknown>,
  ) => string;
  centerCell: (value: string | number, width: number) => string;
}

interface RenderHelpersModule {
  renderSeparator: (width?: number) => string;
  renderHeader: (question: string, time: string, opts?: { selCount?: number }) => string;
  renderSearchBar: (filterText: string, searchMode: boolean, matchCount: number) => string;
  renderSelectRow: (item: GroupedRow | string, isSelected: boolean) => string;
  renderMultiSelectRow: (
    item: GroupedRow,
    isSelected: boolean,
    isChecked: boolean,
    sectorState?: { selCount?: number; total?: number } | null,
    selectAll?: { allChecked?: boolean } | null,
  ) => string;
  renderHelpOverlay: (question: string, time: string, mode: 'select' | 'multi') => string;
}

export interface PromptOptionObject<T = unknown> {
  label?: string;
  value?: T;
  category?: string;
  sectorGroup?: string;
  isSectorHeader?: boolean;
}

export type PromptOption<T = unknown> = PromptOptionObject<T> | string;

interface GroupedRow<T = unknown> extends PromptOptionObject<T> {
  type: 'header' | 'item' | 'select_all';
}

interface FlagSpec {
  type: 'select' | 'text' | 'confirm';
  label?: string;
  default?: string | boolean;
  required?: boolean;
  options?: PromptOption[] | (() => Promise<PromptOption[]> | PromptOption[]);
}

interface ManifestCommand {
  id: string;
  label: string;
  prefix?: string[];
  flags?: Record<string, FlagSpec>;
}

interface ManifestCategory {
  id: string;
  label: string;
}

interface ManifestModule {
  categories: ManifestCategory[];
  commands: Record<string, ManifestCommand[]>;
}

interface CustomSelectionState {
  terms: string[];
  custom: unknown[];
  missing: string[];
}

const MANIFEST = require('../manifest.ts') as ManifestModule;
const A = require('../../cli/lib/ansi.ts') as AnsiModule;
const { formatTimeForSettings, layoutConfig } = require('../../../backend/services/runtime/runtime.ts') as SettingsRuntimeModule;
const { registerCtrlCPress } = require('../../cli/lib/exit_guard.ts') as ExitGuardModule;
const { renderSigmaSparkline, renderCorrelationHeatmap, centerCell } = require('../visualizations.ts') as VisualizationsModule;
const {
  renderSeparator,
  renderHeader,
  renderSearchBar: renderSearchBarHelper,
  renderSelectRow,
  renderMultiSelectRow,
  renderHelpOverlay,
} = require('./render_helpers.ts') as RenderHelpersModule;

let _authEmail: string | null = null;
function setAuthEmail(email: string | null): void {
  _authEmail = email;
}

let _statusLine: string | null = null;
function setStatusLine(line: string | null): void {
  _statusLine = line;
}

function exitTerminal(code: number = 130): never {
  if (process.stdin.setRawMode) {
    try { process.stdin.setRawMode(false); } catch { /* ignore */ }
  }
  process.stdout.write('\x1b[?2026l\x1b[?25h\x1b[0m\n');
  process.exit(code);
}

function visualLineCount(buf: string): number {
  const cols = process.stdout.columns || 80;
  const stripped = buf.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = stripped.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let count = 0;
  for (const line of lines) {
    count += Math.max(1, Math.ceil((line.length || 0) / cols));
  }
  return count;
}

// What: Rich interactive terminal capability predicate.
// Does: Fails closed under SOVEREIGN_NONINTERACTIVE=true and requires both stdout and stdin TTYs when not forced.
// Why: Prevents bare interactive prompts from hanging when stdout is a PTY while stdin is piped/closed or non-interactive mode is requested.
function isRichTerminal(): boolean {
  if (isNonInteractive()) return false;
  if (process.env.SOVEREIGN_FORCE_TUI === 'true') return true;
  return Boolean(process.stdout.isTTY && process.stdin.isTTY && !process.env.CI);
}

// What: Strict live-confirmation interactivity predicate.
// Does: Requires live TTY on both stdin and stdout without CI, SOVEREIGN_NONINTERACTIVE, or --json, ignoring SOVEREIGN_FORCE_TUI.
// Why: Prevents live trade confirmation prompts from hanging on piped stdin or JSON invocations under SOVEREIGN_FORCE_TUI.
function isInteractiveLiveTerminal(args: readonly unknown[] = []): boolean {
  const hasJson = Array.isArray(args) && args.map((v) => String(v)).includes('--json');
  if (hasJson || isNonInteractive() || process.env.CI) return false;
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

function isNonInteractive(): boolean {
  return process.env.SOVEREIGN_NONINTERACTIVE === 'true';
}

const CHROME_LINES = 4;

function derivePageSize(cap: number, rows: number | undefined, chromeLines?: number): number {
  const chrome = chromeLines !== undefined ? chromeLines : CHROME_LINES;
  if (!rows || rows <= 0) return cap;
  const derived = rows - chrome;
  return Math.max(5, Math.min(cap, derived));
}

function paint(code: string, text: string): string {
  return A.c(code, text);
}

function separator(width?: number): string {
  return renderSeparator(width);
}

function searchBar(filterText: string, searchMode: boolean, matchCount: number): string {
  return renderSearchBarHelper(filterText, searchMode, matchCount);
}

function searchText(value: unknown): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function optionSearchText(option: PromptOptionObject): string {
  return searchText([
    option.label,
    option.value,
    option.category,
    option.sectorGroup,
  ].filter(Boolean).join(' '));
}

function optionSearchFields(option: PromptOptionObject): string[] {
  return [
    option.label,
    option.value,
    option.category,
    option.sectorGroup,
  ].filter(Boolean).map(searchText).filter(Boolean);
}

function searchTerms(filterText: string): string[] {
  return String(filterText || '')
    .split(/&+/)
    .map(searchText)
    .filter(Boolean);
}

function matchesSearch(option: PromptOptionObject, filterText: string): boolean {
  const terms = searchTerms(filterText);
  if (!terms.length) return true;
  const targets = optionSearchFields(option);
  return terms.some((term) => targets.some((target) => target.includes(term)));
}

function groupedOptions(
  options: PromptOptionObject[],
  filterText: string,
): { filtered: PromptOptionObject[]; grouped: GroupedRow[] } {
  const filtered = options.filter((o) => matchesSearch(o, filterText));
  const grouped: GroupedRow[] = [];
  let lastCat: string | null = null;
  filtered.forEach((o) => {
    if (o.category && o.category !== lastCat) {
      grouped.push({ type: 'header', label: o.category });
      lastCat = o.category;
    }
    grouped.push({ type: 'item', ...o });
  });
  return { filtered, grouped };
}

function optionValue<T>(option: PromptOptionObject<T> | undefined): T | PromptOptionObject<T> | undefined {
  if (!option) return undefined;
  return option.value !== undefined ? option.value : option;
}

function uniqueValues<T>(values: T[]): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = String(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildCustomSelection(options: PromptOptionObject[], filterText: string): CustomSelectionState {
  const terms = searchTerms(filterText);
  const selectable = options.filter((option) => !option.isSectorHeader);
  const custom: unknown[] = [];
  const missing: string[] = [];

  for (const term of terms) {
    const matches = selectable.filter((option) => (
      optionSearchFields(option).some((target) => target.includes(term))
    ));
    if (matches.length === 0) {
      missing.push(term);
    } else {
      custom.push(...matches.map((m) => optionValue(m)));
    }
  }

  return {
    terms,
    custom: uniqueValues(custom),
    missing: uniqueValues(missing),
  };
}

function customSelectionBar(customState: CustomSelectionState): string {
  if (!customState.terms.length) return '';
  const custom = customState.custom.slice(0, 8).join(', ');
  const more = customState.custom.length > 8 ? ` +${customState.custom.length - 8} more` : '';
  const missing = customState.missing.length
    ? ` ${paint(A.SEMANTIC.ERROR, `Missing: ${customState.missing.join(', ')}`)}`
    : '';
  const useText = customState.custom.length
    ? `${paint(A.SEMANTIC.SUCCESS, `Custom: ${custom}${more}`)}`
    : paint(A.SEMANTIC.WARN, 'Custom: no selectable matches');
  return `  ${useText}${missing}\n`;
}

function keyTokens(input: string | Buffer): string[] {
  const text = String(input || '');
  const tokens: string[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === A.KEY_ESC && text[index + 1] === '[' && text[index + 2]) {
      tokens.push(text.slice(index, index + 3));
      index += 2;
    } else if (ch !== undefined) {
      tokens.push(ch);
    }
  }
  return tokens;
}

async function promptMultiSelect(
  question: string,
  options: PromptOption[] | (() => Promise<PromptOption[]> | PromptOption[]),
  { initialValues = [] }: { initialValues?: unknown[] } = {},
): Promise<unknown[] | null> {
  if (isNonInteractive()) return initialValues;
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('keypress');
  process.stdin.removeAllListeners('line');
  if (process.stdin.setRawMode) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');

  let selectedIndex = 0;
  let filterText = '';
  let searchMode = false;
  let helpMode = false;
  const rawOptions = typeof options === 'function' ? await options() : options;
  const resolvedOptions: PromptOptionObject[] = rawOptions.map((o) => (
    typeof o === 'object' && o !== null ? o : { label: String(o), value: o }
  ));
  const initSet = new Set(initialValues);
  const selectedIndices = new Set<number>(
    resolvedOptions.reduce<number[]>((acc, o, i) => {
      if (initSet.has(o.value)) acc.push(i);
      return acc;
    }, []),
  );

  const PAGE_SIZE = derivePageSize(layoutConfig().multiSelectPageSize, process.stdout.rows);
  let scrollOffset = 0;

  return new Promise((resolve) => {
    let prevLineCount = 0;

    const getFiltered = (): PromptOptionObject[] => resolvedOptions.filter((o) => matchesSearch(o, filterText));

    const buildGrouped = (): GroupedRow[] => {
      const filtered = getFiltered();
      const groups: GroupedRow[] = filtered.length > 0 ? [{ type: 'select_all' }] : [];
      let lastCat: string | null = null;
      filtered.forEach((o) => {
        if (o.category && o.category !== lastCat) {
          groups.push({ type: 'header', label: o.category });
          lastCat = o.category;
        }
        groups.push({ type: 'item', ...o });
      });
      return groups;
    };

    const getFilteredIndices = (): number[] => (
      getFiltered()
        .map((fi) => resolvedOptions.findIndex((o) => o.value === fi.value && o.label === fi.label))
        .filter((i) => i >= 0)
    );

    const render = (): void => {
      const time = formatTimeForSettings();
      if (helpMode) {
        const buffer = renderHelpOverlay(question, time, 'multi');
        let writeBuf = '\x1b[?25l\x1b[?2026h';
        if (prevLineCount > 0) {
          writeBuf += `\x1b[${prevLineCount}A\x1b[J`;
        }
        writeBuf += buffer + '\x1b[?2026l\x1b[?25h';
        process.stdout.write(writeBuf);
        prevLineCount = visualLineCount(buffer);
        return;
      }
      const grouped = buildGrouped();
      const customState = buildCustomSelection(resolvedOptions, filterText);
      if (selectedIndex >= grouped.length) selectedIndex = Math.max(0, grouped.length - 1);
      while (grouped[selectedIndex]?.type === 'header' && selectedIndex < grouped.length - 1) selectedIndex++;
      if (selectedIndex < scrollOffset) scrollOffset = selectedIndex;
      else if (selectedIndex >= scrollOffset + PAGE_SIZE) scrollOffset = selectedIndex - PAGE_SIZE + 1;
      const visible = grouped.slice(scrollOffset, scrollOffset + PAGE_SIZE);
      let buffer = '';
      const selCount = selectedIndices.size;
      buffer += renderHeader(question, time, { selCount });
      buffer += separator();
      const matchCount = filterText
        ? getFiltered().filter((o) => !o.isSectorHeader).length
        : resolvedOptions.filter((o) => !o.isSectorHeader).length;
      const searchDisplay = searchBar(filterText, searchMode, matchCount);
      if (visible.length === 0) {
        buffer += `    ${A.muted('No matches')}\n`;
      }
      visible.forEach((item, i) => {
        const actualIndex = i + scrollOffset;
        const isSelected = actualIndex === selectedIndex;
        if (item.type === 'select_all') {
          const fi = getFilteredIndices();
          const allChecked = fi.length > 0 && fi.every((idx) => selectedIndices.has(idx));
          buffer += renderMultiSelectRow(item, isSelected, false, null, { allChecked });
        } else if (item.isSectorHeader) {
          const childIndices = resolvedOptions.reduce<number[]>((acc, o, idx) => {
            if (o.sectorGroup === item.sectorGroup && !o.isSectorHeader) acc.push(idx);
            return acc;
          }, []);
          const sc = childIndices.filter((idx) => selectedIndices.has(idx)).length;
          const total = childIndices.length;
          buffer += renderMultiSelectRow(item, isSelected, false, { selCount: sc, total }, null);
        } else {
          const foundIdx = resolvedOptions.findIndex((o) => o.value === item.value && o.label === item.label);
          const isChecked = selectedIndices.has(foundIdx);
          buffer += renderMultiSelectRow(item, isSelected, isChecked, null, null);
        }
      });
      buffer += separator();
      if (searchMode && filterText) buffer += customSelectionBar(customState);
      buffer += `  ${searchDisplay}\n`;
      let writeBuf = '\x1b[?25l\x1b[?2026h';
      if (prevLineCount > 0) {
        writeBuf += `\x1b[${prevLineCount}A\x1b[J`;
      }
      writeBuf += buffer + '\x1b[?2026l\x1b[?25h';
      process.stdout.write(writeBuf);
      prevLineCount = visualLineCount(buffer);
    };

    render();

    const handleKey = (key: string): void => {
      if (helpMode && key !== A.KEY_CTRL_C) { helpMode = false; render(); return; }
      if (helpMode) { helpMode = false; }
      if (key === '?') { helpMode = true; render(); return; }

      const isEnter = /[\r\n]/.test(key);
      const isControl = key === A.KEY_CTRL_C || isEnter || key === A.KEY_ESC || key === A.KEY_BS || key === '\b' || key === ' ';
      const isArrow = key === A.KEY_UP || key === A.KEY_DOWN;
      const isPrintable = key.length === 1 && key >= ' ' && key <= '~' && key !== ' ';
      if (!isControl && !isArrow && !isPrintable) return;

      if (key === A.KEY_CTRL_C) {
        const shouldExit = registerCtrlCPress();
        process.stdout.write('\n');
        if (shouldExit) {
          process.stdin.removeListener('data', onData);
          exitTerminal(130);
        } else {
          process.stdout.write('Press Ctrl+C again to exit.\n');
          render();
        }
      } else if (key === A.KEY_ESC) {
        if (searchMode && filterText.length > 0) {
          filterText = ''; selectedIndex = 1; render();
        } else if (searchMode) {
          searchMode = false; selectedIndex = 0; render();
        } else {
          process.stdin.removeListener('data', onData);
          if (process.stdin.setRawMode) process.stdin.setRawMode(false);
          process.stdout.write('\n');
          resolve(null);
        }
      } else if (key === A.KEY_BS || key === '\b') {
        if (searchMode) { filterText = filterText.slice(0, -1); selectedIndex = filterText.length > 0 ? 1 : 0; render(); }
      } else if (isPrintable && key === '/') {
        if (!searchMode) { searchMode = true; selectedIndex = 1; render(); }
        else { selectedIndex = filterText.length > 0 ? 1 : 0; render(); }
      } else if (isPrintable) {
        if (!searchMode) searchMode = true;
        filterText += key; selectedIndex = 1; render();
      } else if (key === ' ') {
        const grouped = buildGrouped();
        const item = grouped[selectedIndex];
        if (item?.type === 'select_all') {
          const fi = getFilteredIndices();
          const allChecked = fi.length > 0 && fi.every((idx) => selectedIndices.has(idx));
          if (allChecked) fi.forEach((idx) => selectedIndices.delete(idx));
          else fi.forEach((idx) => selectedIndices.add(idx));
        } else if (item?.type === 'item' && item.isSectorHeader) {
          const childIndices = resolvedOptions.reduce<number[]>((acc, o, idx) => {
            if (o.sectorGroup === item.sectorGroup && !o.isSectorHeader) acc.push(idx);
            return acc;
          }, []);
          const allChecked = childIndices.length > 0 && childIndices.every((idx) => selectedIndices.has(idx));
          if (allChecked) childIndices.forEach((idx) => selectedIndices.delete(idx));
          else childIndices.forEach((idx) => selectedIndices.add(idx));
        } else if (item?.type === 'item') {
          const origIdx = resolvedOptions.findIndex((o) => o.value === item.value && o.label === item.label);
          if (selectedIndices.has(origIdx)) selectedIndices.delete(origIdx); else selectedIndices.add(origIdx);
        }
        render();
      } else if (key === A.KEY_UP) {
        const grouped = buildGrouped();
        if (grouped.length === 0) return;
        let nextIdx = selectedIndex;
        do { nextIdx = nextIdx > 0 ? nextIdx - 1 : grouped.length - 1; }
        while (grouped[nextIdx]?.type === 'header' && grouped.length > 1);
        selectedIndex = nextIdx; render();
      } else if (key === A.KEY_DOWN) {
        const grouped = buildGrouped();
        if (grouped.length === 0) return;
        let nextIdx = selectedIndex;
        do { nextIdx = nextIdx < grouped.length - 1 ? nextIdx + 1 : 0; }
        while (grouped[nextIdx]?.type === 'header' && grouped.length > 1);
        selectedIndex = nextIdx; render();
      } else if (isEnter) {
        process.stdin.removeListener('data', onData);
        if (process.stdin.setRawMode) process.stdin.setRawMode(false);
        process.stdout.write('\n');
        const customState = buildCustomSelection(resolvedOptions, filterText);
        const shouldUseCustom = searchMode && filterText && customState.custom.length > 0;
        resolve(shouldUseCustom
          ? customState.custom
          : Array.from(selectedIndices).map((idx) => optionValue(resolvedOptions[idx])));
      }
    };
    const onData = (chunk: string | Buffer): void => {
      for (const key of keyTokens(chunk)) handleKey(key);
    };
    process.stdin.on('data', onData);
  });
}

async function promptSelect<T = unknown>(
  question: string,
  options: PromptOption<T>[] | (() => Promise<PromptOption<T>[]> | PromptOption<T>[]),
): Promise<T | PromptOptionObject<T> | null> {
  if (isNonInteractive()) {
    const resolved = typeof options === 'function' ? await options() : options;
    const first = resolved[0];
    if (first === undefined) return null;
    if (typeof first === 'object' && first !== null) {
      return (first.value !== undefined ? first.value : first) as T | PromptOptionObject<T>;
    }
    return first as unknown as T;
  }
  if (!isRichTerminal()) {
    console.log(`\n? ${question}`);
    const resolved = typeof options === 'function' ? await options() : options;
    resolved.forEach((opt, i) => {
      const label = typeof opt === 'object' && opt !== null ? (opt.label || String(opt.value || '')) : String(opt);
      console.log(`${i + 1}) ${label}`);
    });
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => {
      rl.question('Select number: ', (answer: string) => {
        rl.close();
        const idx = parseInt(answer, 10) - 1;
        const selected = resolved[idx] ?? resolved[0];
        if (selected === undefined) {
          resolve(null);
          return;
        }
        if (typeof selected === 'object' && selected !== null) {
          resolve((selected.value !== undefined ? selected.value : selected) as T | PromptOptionObject<T>);
        } else {
          resolve(selected as unknown as T);
        }
      });
    });
  }

  if (process.stdin.setRawMode) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');

  let selectedIndex = 0;
  let filterText = '';
  let searchMode = false;
  let helpMode = false;
  const rawOptions = typeof options === 'function' ? await options() : options;

  const resolvedOptions: PromptOptionObject<T>[] = rawOptions.map((o) => {
    if (typeof o === 'object' && o !== null) return o;
    return { label: String(o), value: o as unknown as T };
  });

  const PAGE_SIZE = derivePageSize(layoutConfig().selectPageSize, process.stdout.rows);
  let scrollOffset = 0;

  return new Promise((resolve) => {
    let prevLineCount = 0;

    const getGrouped = (): { filtered: PromptOptionObject[]; grouped: GroupedRow[] } => (
      groupedOptions(resolvedOptions as PromptOptionObject[], filterText)
    );

    const render = (): void => {
      const time = formatTimeForSettings();
      if (helpMode) {
        const buffer = renderHelpOverlay(question, time, 'select');
        let writeBuf = '\x1b[?2026h\x1b[?25l';
        if (prevLineCount > 0) {
          writeBuf += `\x1b[${prevLineCount}A\x1b[J`;
        }
        writeBuf += buffer + '\x1b[?2026l\x1b[?25h';
        process.stdout.write(writeBuf);
        prevLineCount = visualLineCount(buffer);
        return;
      }

      const { filtered, grouped } = getGrouped();

      if (selectedIndex >= grouped.length) selectedIndex = Math.max(0, grouped.length - 1);
      while (grouped[selectedIndex]?.type === 'header' && selectedIndex < grouped.length - 1) selectedIndex++;

      if (selectedIndex < scrollOffset) scrollOffset = selectedIndex;
      else if (selectedIndex >= scrollOffset + PAGE_SIZE) scrollOffset = selectedIndex - PAGE_SIZE + 1;

      const visible = grouped.slice(scrollOffset, scrollOffset + PAGE_SIZE);

      let buffer = '';

      buffer += renderHeader(question, time);
      buffer += separator();
      if (visible.length === 0) {
        buffer += `    ${A.muted('No matches')}\n`;
      }

      for (let i = 0; i < visible.length; i++) {
        const item = visible[i];
        if (!item) continue;
        const isSelected = (i + scrollOffset) === selectedIndex;
        buffer += renderSelectRow(item, isSelected);
      }
      buffer += separator();
      buffer += `  ${searchBar(filterText, searchMode, filtered.length)}\n`;

      let writeBuf = '\x1b[?25l\x1b[?2026h';
      if (prevLineCount > 0) {
        writeBuf += `\x1b[${prevLineCount}A\x1b[J`;
      }
      writeBuf += buffer + '\x1b[?2026l\x1b[?25h';
      process.stdout.write(writeBuf);
      prevLineCount = visualLineCount(buffer);
    };

    render();

    const handleKey = (key: string): void => {
      if (helpMode && key !== A.KEY_CTRL_C) { helpMode = false; render(); return; }
      if (helpMode) { helpMode = false; }
      if (key === '?') { helpMode = true; render(); return; }

      const isEnter = /[\r\n]/.test(key);
      const isControl = key === A.KEY_CTRL_C || isEnter || key === A.KEY_ESC || key === A.KEY_BS || key === '\b';
      const isArrow = key === A.KEY_UP || key === A.KEY_DOWN;
      const isPrintable = key.length === 1 && key >= ' ' && key <= '~' && key !== ' ';

      if (!isControl && !isArrow && !isPrintable) return;

      if (key === A.KEY_CTRL_C) {
        process.stdin.removeListener('data', onData);
        exitTerminal(130);
      } else if (key === A.KEY_ESC) {
        if (searchMode && filterText.length > 0) {
          filterText = '';
          selectedIndex = 0;
          render();
        } else if (searchMode) {
          searchMode = false;
          selectedIndex = 0;
          render();
        } else {
          process.stdin.removeListener('data', onData);
          if (process.stdin.setRawMode) process.stdin.setRawMode(false);
          process.stdout.write('\n');
          resolve(null);
        }
      } else if (key === A.KEY_BS || key === '\b') {
        if (searchMode) {
          filterText = filterText.slice(0, -1);
          selectedIndex = 0;
          render();
        }
      } else if (isPrintable && key === '/') {
        if (!searchMode) {
          searchMode = true;
          selectedIndex = 0;
          render();
        } else {
          selectedIndex = 0;
          render();
        }
      } else if (isPrintable) {
        if (!searchMode) searchMode = true;
        filterText += key;
        selectedIndex = 0;
        render();
      } else if (key === A.KEY_UP) {
        const { grouped } = getGrouped();
        if (grouped.length === 0) return;
        let nextIdx = selectedIndex;
        do {
          nextIdx = nextIdx > 0 ? nextIdx - 1 : grouped.length - 1;
        } while (grouped[nextIdx]?.type === 'header' && grouped.length > 1);
        selectedIndex = nextIdx;
        render();
      } else if (key === A.KEY_DOWN) {
        const { grouped } = getGrouped();
        if (grouped.length === 0) return;
        let nextIdx = selectedIndex;
        do {
          nextIdx = nextIdx < grouped.length - 1 ? nextIdx + 1 : 0;
        } while (grouped[nextIdx]?.type === 'header' && grouped.length > 1);
        selectedIndex = nextIdx;
        render();
      } else if (isEnter) {
        process.stdin.removeListener('data', onData);
        if (process.stdin.setRawMode) process.stdin.setRawMode(false);
        process.stdout.write('\n');
        const { grouped } = getGrouped();
        const finalSelection = grouped[selectedIndex];
        resolve(finalSelection && finalSelection.type === 'item'
          ? (finalSelection.value !== undefined ? finalSelection.value : finalSelection) as T | PromptOptionObject<T>
          : null);
      }
    };
    const onData = (chunk: string | Buffer): void => {
      for (const key of keyTokens(chunk)) handleKey(key);
    };
    process.stdin.on('data', onData);
  });
}

async function promptText(question: string, defaultValue: string = ''): Promise<string> {
  if (isNonInteractive()) return defaultValue;
  if (!isRichTerminal()) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => {
      rl.question(`? ${question} ${defaultValue ? `(${defaultValue}) ` : ''}`, (answer: string) => {
        rl.close();
        resolve(answer.trim() || defaultValue);
      });
    });
  }
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('keypress');
  process.stdin.removeAllListeners('line');
  if (process.stdin.setRawMode) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  let input = '';
  process.stdout.write(`${paint(A.SEMANTIC.HEADER, '?')} ${paint(A.BOLD, question)} ${defaultValue ? `${A.muted(`(${defaultValue})`)} ` : ''}`);
  return new Promise((resolve) => {
    const onKey = (key: string): boolean => {
      if (/[\r\n]/.test(key)) {
        process.stdin.removeListener('data', onData);
        if (process.stdin.setRawMode) process.stdin.setRawMode(false);
        process.stdout.write('\n');
        resolve(input.trim() || defaultValue);
        return true;
      } else if (key === A.KEY_CTRL_C) {
        process.stdin.removeListener('data', onData);
        exitTerminal(130);
      } else if (key === A.KEY_BS || key === '\b' || key === '\x7f') {
        if (input.length > 0) { input = input.slice(0, -1); process.stdout.write('\b \b'); }
      } else if (key.length === 1 && key >= ' ') {
        input += key; process.stdout.write(key);
      }
      return false;
    };
    const onData = (chunk: string | Buffer): void => {
      for (const key of keyTokens(chunk)) {
        if (onKey(key)) break;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function promptConfirm(question: string): Promise<boolean> {
  if (isNonInteractive()) return false;
  const choice = await promptSelect<boolean>(question, [
    { label: 'Yes', value: true },
    { label: 'No', value: false },
  ]);
  return Boolean(choice);
}

async function resolveFlags(flags?: Record<string, FlagSpec>): Promise<string[] | null> {
  const finalArgs: string[] = [];
  if (!flags) return finalArgs;

  for (const [flagKey, spec] of Object.entries(flags)) {
    let value: unknown;
    const label = spec.label || flagKey;
    if (spec.type === 'select') {
      value = await promptSelect(`${label}:`, spec.options || []);
    } else if (spec.type === 'text') {
      const def = typeof spec.default === 'string' ? spec.default : '';
      value = await promptText(`${label}:`, def);
      if (spec.required && !value) {
        process.stdout.write(`\n${paint(A.SEMANTIC.ERROR, `${A.GLYPH.warning} ${label} is required.`)}\n`);
        return null;
      }
    } else if (spec.type === 'confirm') {
      value = await promptConfirm(label);
    }

    if (value !== undefined && value !== false) {
      if (flagKey.startsWith('--')) {
        finalArgs.push(flagKey);
        if (value !== true) finalArgs.push(String(value));
      } else {
        finalArgs.push(String(value));
      }
    }
  }
  return finalArgs;
}

type PostCommandAction = 'menu' | 'rerun' | 'back' | 'exit';

function postCommandActionForKey(key: string): PostCommandAction | null {
  if (/[\r\n]/.test(key)) return 'menu';
  const normalized = String(key || '').toLowerCase();
  if (normalized === 'r') return 'rerun';
  if (normalized === 'b' || key === A.KEY_ESC) return 'back';
  if (key === A.KEY_CTRL_C) return 'exit';
  return null;
}

async function waitForPostCommandAction(): Promise<Exclude<PostCommandAction, 'exit'>> {
  if (isNonInteractive() || !process.stdin.isTTY) {
    return 'menu';
  }
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('keypress');
  process.stdin.removeAllListeners('line');
  if (process.stdin.setRawMode) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  return new Promise((resolve) => {
    const onKey = (key: string): void => {
      const action = postCommandActionForKey(key);
      if (!action) return;
      process.stdin.removeListener('data', onKey);
      if (action === 'exit') {
        exitTerminal(130);
      }
      if (process.stdin.setRawMode) process.stdin.setRawMode(false);
      process.stdout.write('\n');
      resolve(action);
    };
    process.stdin.on('data', onKey);
  });
}

function clearScreen(): void {
  process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
}

async function runInteractiveMenu(handleCommand: (args: string[]) => Promise<unknown>): Promise<void> {
  clearScreen();
  console.log(`${paint(A.SEMANTIC.HEADER, 'SOVEREIGN TERMINAL')} ${A.muted('v1.2.2')}`);
  console.log(`${A.muted('Navigate with Up/Down arrows and Enter.')}\n`);

  let lastFullArgs: string[] | null = null;

  while (true) {
    const categories = MANIFEST.categories || [];
    const categoryChoices: PromptOption<string>[] = [
      ...(lastFullArgs ? [{ label: `↩  Rerun: ${lastFullArgs.join(' ')}`, value: '__rerun__' }] : []),
      ...categories.map((c) => ({ label: c.label, value: c.id })),
      { label: 'Exit', value: 'exit' },
    ];
    const categoryId = await promptSelect<string>('Select Category:', categoryChoices);

    if (categoryId === 'exit' || typeof categoryId !== 'string') {
      console.log('Exiting Sovereign CLI.');
      process.exit(0);
    }

    if (categoryId === '__rerun__' && lastFullArgs) {
      let action: Exclude<PostCommandAction, 'exit'> = 'rerun';
      while (action === 'rerun') {
        clearScreen();
        console.log(`${paint(A.SEMANTIC.HEADER, 'SOVEREIGN')} ${A.muted(`> ${lastFullArgs.join(' ')}`)}\n`);
        try {
          await handleCommand(lastFullArgs);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`${paint(A.SEMANTIC.ERROR, 'Error:')} ${message}`);
        }
        process.stdout.write(`\n${A.muted(A.GLYPH.hline.repeat(60))}\n`);
        process.stdout.write(A.muted('  Enter: menu | R: rerun function | B/Esc: back'));
        action = await waitForPostCommandAction();
      }
      clearScreen();
      continue;
    }

    let returnToCategoryMenu = true;
    while (returnToCategoryMenu) {
      const commandList = (MANIFEST.commands && MANIFEST.commands[categoryId]) || [];
      const commandChoices: PromptOption<ManifestCommand | 'back'>[] = [
        ...commandList.map((c) => ({ label: c.label, value: c })),
        { label: '< Back', value: 'back' },
      ];
      const categorySpec = MANIFEST.categories.find((c) => c.id === categoryId);
      const commandSpec = await promptSelect<ManifestCommand | 'back'>(
        `${categorySpec ? categorySpec.label : categoryId}:`,
        commandChoices,
      );

      if (!commandSpec || commandSpec === 'back' || typeof commandSpec !== 'object' || !('id' in commandSpec)) break;

      const extraArgs = await resolveFlags(commandSpec.flags);
      if (extraArgs === null) continue;

      const fullArgs = [...(commandSpec.prefix || []), commandSpec.id, ...extraArgs];
      lastFullArgs = fullArgs;
      let action: Exclude<PostCommandAction, 'exit'> = 'rerun';

      while (action === 'rerun') {
        clearScreen();
        console.log(`${paint(A.SEMANTIC.HEADER, 'SOVEREIGN')} ${A.muted(`> ${fullArgs.join(' ')}`)}\n`);

        try {
          await handleCommand(fullArgs);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`${paint(A.SEMANTIC.ERROR, 'Error:')} ${message}`);
        }

        if (fullArgs[0] === 'settings' && fullArgs[1] === 'layout') {
          const presetIdx = fullArgs.indexOf('--preset');
          const preset = presetIdx !== -1 ? fullArgs[presetIdx + 1] : null;
          if (preset && preset !== 'legacy') {
            console.log(`\n${A.muted('Switching to the dashboard...')}`);
            return;
          }
        }

        process.stdout.write(`\n${A.muted(A.GLYPH.hline.repeat(60))}\n`);
        process.stdout.write(A.muted('  Enter: menu | R: rerun function | B/Esc: back'));
        action = await waitForPostCommandAction();
      }

      clearScreen();
      returnToCategoryMenu = action === 'back';
    }
  }
}

module.exports = {
  promptSelect,
  promptMultiSelect,
  promptText,
  promptConfirm,
  runInteractiveMenu,
  setAuthEmail,
  setStatusLine,
  isRichTerminal,
  isInteractiveLiveTerminal,
  renderSigmaSparkline,
  renderCorrelationHeatmap,
  _test: {
    searchText,
    optionSearchText,
    optionSearchFields,
    searchTerms,
    matchesSearch,
    groupedOptions,
    keyTokens,
    postCommandActionForKey,
    centerCell,
    buildCustomSelection,
    derivePageSize,
  },
};
