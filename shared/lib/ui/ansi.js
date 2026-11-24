// Centralized terminal escape codes and raw-mode key codes.
//
// ANSI escape codes are byte sequences that terminals interpret as commands
// instead of printable text. Keep this file ASCII-only so terminal UI code can
// avoid scattered literal escape bytes and Unicode glyphs.

const ESC = '\u001b';

// Text styles
const RESET = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const BLINK = `${ESC}[5m`;

// Foreground colors
const GRAY = `${ESC}[90m`;
const RED = `${ESC}[31m`;
const GREEN = `${ESC}[32m`;
const YELLOW = `${ESC}[33m`;
const BLUE = `${ESC}[34m`;
const MAGENTA = `${ESC}[35m`;
const CYAN = `${ESC}[36m`;
const WHITE = `${ESC}[37m`;

// Bold foreground colors
const B_RED = `${ESC}[1;31m`;
const B_GREEN = `${ESC}[1;32m`;
const B_YELLOW = `${ESC}[1;33m`;
const B_BLUE = `${ESC}[1;34m`;
const B_MAGENTA = `${ESC}[1;35m`;
const B_CYAN = `${ESC}[1;36m`;
const B_WHITE = `${ESC}[1;37m`;

// Cursor and screen control
const CUR_SAVE = `${ESC}[s`;
const CUR_RESTORE = `${ESC}[u`;
const CUR_HIDE = `${ESC}[?25l`;
const CUR_SHOW = `${ESC}[?25h`;
const CLR_LINE = `${ESC}[K`;
const ERASE_LINE = `${ESC}[2K`;
const CLR_DOWN = `${ESC}[J`;
const CLR_ALL = `${ESC}[2J`;
const HOME = `${ESC}[0;0H`;
// Synchronized output (DEC Mode 2026) - atomic frame buffer updates
const BSU = `${ESC}[?2026h`;
const ESU = `${ESC}[?2026l`;

// Raw-mode key codes
const KEY_CTRL_C = '\u0003';
const KEY_ESC = ESC;
const KEY_BS = '\u007f';
const KEY_TAB = '\u0009';
const KEY_UP = `${ESC}[A`;
const KEY_DOWN = `${ESC}[B`;
const KEY_RIGHT = `${ESC}[C`;
const KEY_LEFT = `${ESC}[D`;

// ASCII UI glyphs. Prefer these over terminal-specific Unicode symbols.
// Rich equivalents (Unicode) are gated by isRichTerminal() at call sites;
// this object always contains the ASCII fallback values.
const GLYPH = {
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
  // Box-drawing / status glyphs (rich-gate these at call sites)
  dline: '=',        // ASCII fallback for ═ (double horizontal rule)
  indicator: '*',    // ASCII fallback for ■ (status indicator dot)
};

// Rich-terminal Unicode alternatives for GLYPH keys that have them.
// Only consume via richGlyph(key) which applies the isRichTerminal gate.
const GLYPH_RICH = {
  dline: '═',
  indicator: '■',
};

/**
 * Return the rich Unicode glyph for a key when isRichTerminalFn() is true,
 * otherwise return the ASCII GLYPH fallback.
 *
 * @param {string} key             - key in GLYPH / GLYPH_RICH
 * @param {()=>boolean} isRichFn   - isRichTerminal gate (passed in to avoid
 *                                    circular dep between ansi.js and engine.js)
 * @returns {string}
 */
function richGlyph(key, isRichFn) {
  if (isRichFn && isRichFn() && GLYPH_RICH[key] !== undefined) {
    return GLYPH_RICH[key];
  }
  return GLYPH[key] !== undefined ? GLYPH[key] : key;
}

function c(code, text) {
  return code + text + RESET;
}

function bold(text) {
  return c(BOLD, text);
}

function muted(text) {
  return c(GRAY, text);
}

// ---------------------------------------------------------------------------
// SEMANTIC color map — one definition, one comment block.
// Use these names in TUI code instead of raw color codes so the visual
// language stays consistent across all prompts.
//
//   HEADER   — titles and section labels        (bold cyan)
//   SELECTED — focused/checked/active items     (green)
//   SUCCESS  — positive outcomes, custom match  (green)
//   WARN     — degraded / partial state         (yellow)
//   PARTIAL  — mixed selection, partial match   (yellow)
//   ERROR    — failures, missing terms          (red)
//   MUTED    — timestamps, hints, decorators    (gray)
//   VALUE    — visible text of selectable items (bold white)
// ---------------------------------------------------------------------------
const SEMANTIC = {
  HEADER:   B_CYAN,
  SELECTED: GREEN,
  SUCCESS:  GREEN,
  WARN:     YELLOW,
  PARTIAL:  YELLOW,
  ERROR:    RED,
  MUTED:    GRAY,
  VALUE:    B_WHITE,
};

function statusColor(status) {
  if (status === 'ok' || status === 'available' || status === true) return GREEN;
  if (status === 'warn' || status === 'warning') return YELLOW;
  return RED;
}

function status(status, text = String(status)) {
  return c(statusColor(status), text);
}

const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]/g;

function stripAnsi(str) {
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
  MAGENTA,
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
