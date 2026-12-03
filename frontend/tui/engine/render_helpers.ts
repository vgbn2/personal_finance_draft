'use strict';

interface AnsiGlyphs {
  hline: string;
  vline: string;
  pointer: string;
  selected: string;
  partial: string;
  empty: string;
  [key: string]: string;
}

interface AnsiSemantic {
  HEADER: string;
  SELECTED: string;
  VALUE: string;
  WARN: string;
  PARTIAL: string;
  [key: string]: string;
}

interface AnsiModule {
  GRAY: string;
  RESET: string;
  BOLD: string;
  BLINK: string;
  B_CYAN: string;
  B_YELLOW: string;
  GLYPH: AnsiGlyphs;
  SEMANTIC: AnsiSemantic;
  c: (color: string, text: string) => string;
  muted: (text: string) => string;
}

export interface SelectRowItem {
  type?: string;
  label?: string;
  value?: string;
  isSectorHeader?: boolean;
}

export interface RenderHeaderOptions {
  selCount?: number;
}

export interface SectorState {
  selCount?: number;
  total?: number;
}

export interface SelectAllState {
  allChecked?: boolean;
}

const A = require('../../../shared/lib/ui/ansi.js') as AnsiModule;

function sepWidth(): number {
  return Math.min(process.stdout.columns || 80, 80);
}

function renderSeparator(width?: number): string {
  const w = width !== undefined ? width : sepWidth();
  return `${A.GRAY}${A.GLYPH.hline.repeat(w)}${A.RESET}\n`;
}

function renderHeader(question: string, time: string, opts?: RenderHeaderOptions): string {
  const selCount = (opts && opts.selCount) || 0;
  let line = `${A.c(A.SEMANTIC.HEADER, 'SOVEREIGN')} ${A.muted(`| ${time} |`)} ${A.c(A.BOLD, question)}`;
  if (selCount > 0) line += ` ${A.c(A.SEMANTIC.SELECTED, `(${selCount})`)}`;
  line += '\n';
  return line;
}

function renderSearchBar(filterText: string, searchMode: boolean, matchCount: number): string {
  const suffix = matchCount === 1 ? 'match' : 'matches';
  if (searchMode && filterText) {
    return `${A.c(A.B_CYAN, A.GLYPH.pointer)} ${A.c(A.BOLD, filterText)}${A.c(A.BLINK, '_')}  ${A.muted(`${matchCount} ${suffix}`)}`;
  }
  if (searchMode) {
    return `${A.c(A.B_CYAN, A.GLYPH.pointer)} ${A.muted('type to search...')}${A.c(A.BLINK, '_')}  ${A.muted(`(${matchCount} items)`)}`;
  }
  return A.muted(`${A.GLYPH.pointer} / to search...  (${matchCount} items)`);
}

function renderSelectRow(item: SelectRowItem | string, isSelected: boolean): string {
  if (typeof item !== 'string' && item.type === 'header') {
    return `\n  ${A.c(A.B_YELLOW, `--- ${String(item.label || '').toUpperCase()} ---`)}\n`;
  }
  const label = typeof item === 'string'
    ? item
    : (item.label || item.value || String(item));
  const line = isSelected
    ? `  ${A.c(A.SEMANTIC.SELECTED, A.GLYPH.pointer)} ${A.c(A.SEMANTIC.VALUE, label)}`
    : `    ${label}`;
  return line + '\n';
}

function renderMultiSelectRow(
  item: SelectRowItem,
  isSelected: boolean,
  isChecked: boolean,
  sectorState?: SectorState,
  selectAll?: SelectAllState,
): string {
  if (item.type === 'select_all') {
    const allChecked = Boolean(selectAll && selectAll.allChecked);
    const saPrefix = allChecked ? A.c(A.SEMANTIC.SELECTED, A.GLYPH.selected) : A.GLYPH.empty;
    const saLabel = allChecked ? 'Deselect All' : 'Select All';
    return isSelected
      ? `  ${A.c(A.SEMANTIC.SELECTED, A.GLYPH.pointer)} ${saPrefix} ${A.c(A.SEMANTIC.WARN, saLabel)}\n`
      : `    ${saPrefix} ${A.c(A.SEMANTIC.WARN, saLabel)}\n`;
  }

  if (item.type === 'header') {
    return `\n  ${A.c(A.B_YELLOW, `--- ${String(item.label || '').toUpperCase()} ---`)}\n`;
  }

  if (item.isSectorHeader) {
    const { selCount: sc = 0, total = 0 } = sectorState || {};
    const prefix = sc === total && total > 0
      ? A.c(A.SEMANTIC.SELECTED, A.GLYPH.selected)
      : sc > 0
        ? A.c(A.SEMANTIC.PARTIAL, A.GLYPH.partial)
        : A.GLYPH.empty;
    const label = item.label || item.value || '';
    return isSelected
      ? `  ${A.c(A.SEMANTIC.SELECTED, A.GLYPH.pointer)} ${prefix} ${A.c(A.B_YELLOW, label)}\n`
      : `    ${prefix} ${A.c(A.SEMANTIC.WARN, label)}\n`;
  }

  const prefix = isChecked ? A.c(A.SEMANTIC.SELECTED, A.GLYPH.selected) : A.GLYPH.empty;
  const label = item.label || item.value || '';
  return isSelected
    ? `  ${A.c(A.SEMANTIC.SELECTED, A.GLYPH.pointer)} ${prefix} ${A.c(A.SEMANTIC.VALUE, label)}\n`
    : `    ${prefix} ${label}\n`;
}

const HELP_KEYBINDS_SELECT: ReadonlyArray<readonly [string, string]> = [
  ['Up / Down',  'Move selection'],
  ['Enter',      'Confirm'],
  ['/',          'Enter search'],
  ['Backspace',  'Delete search char'],
  ['ESC',        'Cancel / clear search'],
  ['?',          'Show this help (any key to close)'],
];

const HELP_KEYBINDS_MULTI: ReadonlyArray<readonly [string, string]> = [
  ['Up / Down',  'Move cursor'],
  ['Space',      'Toggle selection'],
  ['Enter',      'Confirm'],
  ['/',          'Enter search'],
  ['Backspace',  'Delete search char'],
  ['ESC',        'Cancel / clear search'],
  ['?',          'Show this help (any key to close)'],
];

function renderHelpOverlay(question: string, time: string, mode: 'select' | 'multi'): string {
  const binds = mode === 'multi' ? HELP_KEYBINDS_MULTI : HELP_KEYBINDS_SELECT;
  const w = sepWidth();
  let buffer = '';
  buffer += renderHeader(question, time);
  buffer += renderSeparator(w);
  buffer += `  ${A.c(A.SEMANTIC.HEADER, 'Keyboard shortcuts')}\n`;
  buffer += '\n';
  for (const [key, desc] of binds) {
    const keyCol = A.c(A.SEMANTIC.VALUE, key.padEnd(14));
    buffer += `    ${keyCol}  ${A.muted(desc)}\n`;
  }
  buffer += '\n';
  buffer += renderSeparator(w);
  buffer += `  ${A.muted('Press any key to close help.')}\n`;
  return buffer;
}

module.exports = {
  sepWidth,
  renderSeparator,
  renderHeader,
  renderSearchBar,
  renderSelectRow,
  renderMultiSelectRow,
  renderHelpOverlay,
  HELP_KEYBINDS_SELECT,
  HELP_KEYBINDS_MULTI,
};
