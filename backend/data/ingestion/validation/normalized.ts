const FORBIDDEN_SYMBOLS = '|&;$`><~#@!%*{}():"\'\\/\0';
const FORBIDDEN_REGEX = /[|&;$`><~#@!%*{}():"'\\/\0]/;
const CSV_FORMULA_REGEX = /^[=+\-@\t\r]/;
const SAFE_SYMBOL_REGEX = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;
const SAFE_IDENTIFIER_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function trim(str: unknown): string {
  return String(str ?? '').trim();
}

function collapseSpace(str: unknown): string {
  const trimmed = trim(str);
  if (!trimmed) return '';
  return trimmed.replace(/\s+/g, ' ');
}

function containsForbiddenSymbols(str: unknown): boolean {
  if (typeof str !== 'string') return false;
  return FORBIDDEN_REGEX.test(str);
}

function stripSpecialSymbols(str: unknown, replacement = ''): string {
  if (!str) return '';
  return collapseSpace(String(str).replace(/[|&;$`><~#@!%*{}():"'\\/\0]/g, replacement));
}

function isValidSymbol(symbol: unknown): boolean {
  if (typeof symbol !== 'string') return false;
  const upper = symbol.trim().toUpperCase();
  return SAFE_SYMBOL_REGEX.test(upper);
}

// What: Linear-time leading/trailing underscore trimmer for normalized symbols and strategy IDs.
// Does: Advances start/end pointers past '_' characters and returns a single slice in O(n) time.
// Why: Replaces `.replace(/^_+|_+$/g, '')`, whose global alternation triggers O(n^2) ReDoS backtracking on long underscore runs (CodeQL js/polynomial-redos).
function trimUnderscores(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '_') {
    start += 1;
  }
  while (end > start && value[end - 1] === '_') {
    end -= 1;
  }
  return value.slice(start, end);
}

function normalizeSymbol(rawSymbol: unknown): string | null {
  if (!rawSymbol) return null;
  const cleaned = trimUnderscores(
    String(rawSymbol)
      .trim()
      .replace(/[/\s]+/g, '_'),
  ).toUpperCase();

  return isValidSymbol(cleaned) ? cleaned : null;
}

function isValidIdentifier(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  return SAFE_IDENTIFIER_REGEX.test(id.trim());
}

function normalizeStrategyId(rawId: unknown): string | null {
  if (!rawId) return null;
  const stripped = stripSpecialSymbols(rawId, ' ');
  const cleaned = trimUnderscores(
    stripped.replace(/[\s-]+/g, '_'),
  ).toLowerCase();

  return isValidIdentifier(cleaned) ? cleaned : null;
}

function isFormulaInjection(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return CSV_FORMULA_REGEX.test(value);
}

function sanitizeCsvCell(value: unknown): string {
  if (value == null) return '';
  const str = String(value);
  return CSV_FORMULA_REGEX.test(str) ? `'${str}` : str;
}

function gateSpecialSymbols(
  input: unknown,
  options: { maxLength?: number; required?: boolean; rejectOptionFlags?: boolean; rejectFormulaInjection?: boolean } = {},
): { ok: boolean; error?: string; sanitized?: string; forbidden_chars?: string[] } {
  if (typeof input !== 'string') {
    return { ok: false, error: 'Input must be a string' };
  }

  const maxLength = options.maxLength || 128;
  const trimmed = trim(input);

  if (options.required && !trimmed) {
    return { ok: false, error: 'Input cannot be empty' };
  }

  if (trimmed.length > maxLength) {
    return { ok: false, error: `Length exceeds maximum of ${maxLength} characters` };
  }

  if (options.rejectOptionFlags !== false && trimmed.startsWith('-')) {
    return { ok: false, error: 'Input must not begin with a dash (CLI option injection prevention)' };
  }

  if (options.rejectFormulaInjection && isFormulaInjection(trimmed)) {
    return { ok: false, error: 'Input begins with spreadsheet formula trigger character (=, +, -, @, \\t, \\r)' };
  }

  if (containsForbiddenSymbols(trimmed)) {
    const found = [...new Set(trimmed.match(/[|&;$`><~#@!%*{}():"'\\/\0]/g) || [])];
    return {
      ok: false,
      error: `Input contains forbidden special characters: ${found.join(', ')}`,
      forbidden_chars: found,
    };
  }

  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code > 126) {
      return { ok: false, error: 'Input must contain only printable ASCII characters (32-126)' };
    }
  }

  return {
    ok: true,
    sanitized: trimmed,
  };
}

export { FORBIDDEN_SYMBOLS, FORBIDDEN_REGEX, CSV_FORMULA_REGEX, SAFE_SYMBOL_REGEX, SAFE_IDENTIFIER_REGEX, trim, collapseSpace, containsForbiddenSymbols, stripSpecialSymbols, isValidSymbol, normalizeSymbol, isValidIdentifier, normalizeStrategyId, isFormulaInjection, sanitizeCsvCell, gateSpecialSymbols };
