const ESC = '\u001b';

const RESET = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const BLINK = `${ESC}[5m`;

const GRAY = `${ESC}[90m`;
const RED = `${ESC}[31m`;
const GREEN = `${ESC}[32m`;
const YELLOW = `${ESC}[33m`;
const BLUE = `${ESC}[34m`;
const CYAN = `${ESC}[36m`;
const WHITE = `${ESC}[37m`;

const B_RED = `${ESC}[1;31m`;
const B_GREEN = `${ESC}[1;32m`;
const B_YELLOW = `${ESC}[1;33m`;
const B_BLUE = `${ESC}[1;34m`;
const B_MAGENTA = `${ESC}[1;35m`;
const B_CYAN = `${ESC}[1;36m`;
const B_WHITE = `${ESC}[1;37m`;

const CUR_SAVE = `${ESC}[s`;
const CUR_RESTORE = `${ESC}[u`;
const CUR_HIDE = `${ESC}[?25l`;
const CUR_SHOW = `${ESC}[?25h`;
const CLR_LINE = `${ESC}[K`;
const ERASE_LINE = `${ESC}[2K`;
const CLR_DOWN = `${ESC}[J`;
const CLR_ALL = `${ESC}[2J`;
const HOME = `${ESC}[0;0H`;
const BSU = `${ESC}[?2026h`;
const ESU = `${ESC}[?2026l`;

const KEY_CTRL_C = '\u0003';
const KEY_ESC = ESC;
const KEY_BS = '\u007f';
const KEY_TAB = '\u0009';
const KEY_UP = `${ESC}[A`;
const KEY_DOWN = `${ESC}[B`;
const KEY_RIGHT = `${ESC}[C`;
const KEY_LEFT = `${ESC}[D`;

const GLYPH: Readonly<Record<string, string>> = {
  pointer: '>',
  selected: '[x]',
  partial: '[-]',
  empty: '[ ]',
  hline: '-',
  vline: '|',
  corner: '+',
  block: '#',
  marker: '^',
  pair: '<->',
  warning: '!',
  dline: '=',
  indicator: '*',
};

const GLYPH_RICH: Readonly<Record<string, string>> = {
  dline: '═',
  indicator: '■',
};

function richGlyph(key: string, isRichFn?: () => boolean): string {
  if (isRichFn && isRichFn() && GLYPH_RICH[key] !== undefined) {
    return GLYPH_RICH[key]!;
  }
  return GLYPH[key] !== undefined ? GLYPH[key]! : key;
}

function c(code: string, text: string): string {
  return code + text + RESET;
}

function bold(text: string): string {
  return c(BOLD, text);
}

function muted(text: string): string {
  return c(GRAY, text);
}

const SEMANTIC = {
  HEADER: B_CYAN,
  SELECTED: GREEN,
  SUCCESS: GREEN,
  WARN: YELLOW,
  PARTIAL: YELLOW,
  ERROR: RED,
  MUTED: GRAY,
  VALUE: B_WHITE,
} as const;

function statusColor(statusValue: unknown): string {
  if (statusValue === 'ok' || statusValue === 'available' || statusValue === true) return GREEN;
  if (statusValue === 'warn' || statusValue === 'warning') return YELLOW;
  return RED;
}

function status(statusValue: unknown, text = String(statusValue)): string {
  return c(statusColor(statusValue), text);
}

const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]/g;

function stripAnsi(str: unknown): string {
  if (str == null || str === '') return '';
  return String(str).replace(ANSI_PATTERN, '');
}

module.exports = {
  ESC,
  RESET,
  BOLD,
  DIM,
  BLINK,
  GRAY,
  RED,
  GREEN,
  YELLOW,
  BLUE,
  CYAN,
  WHITE,
  B_RED,
  B_GREEN,
  B_YELLOW,
  B_BLUE,
  B_MAGENTA,
  B_CYAN,
  B_WHITE,
  CUR_SAVE,
  CUR_RESTORE,
  CUR_HIDE,
  CUR_SHOW,
  CLR_LINE,
  ERASE_LINE,
  CLR_DOWN,
  CLR_ALL,
  HOME,
  BSU,
  ESU,
  KEY_CTRL_C,
  KEY_ESC,
  KEY_BS,
  KEY_TAB,
  KEY_UP,
  KEY_DOWN,
  KEY_RIGHT,
  KEY_LEFT,
  GLYPH,
  GLYPH_RICH,
  richGlyph,
  SEMANTIC,
  c,
  bold,
  muted,
  status,
  statusColor,
  ANSI_PATTERN,
  stripAnsi,
};
