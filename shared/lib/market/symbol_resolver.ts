export interface UniverseEntry {
  symbol: string;
  coordinate_id?: string | null;
}

function resolveSymbols(inputSymbols: string | string[] | null | undefined, universe: UniverseEntry[] = []): string[] {
  if (!universe || universe.length === 0) {
    return Array.isArray(inputSymbols)
      ? inputSymbols.map((s) => String(s).toUpperCase())
      : String(inputSymbols || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  }

  const symbols = Array.isArray(inputSymbols)
    ? inputSymbols
    : String(inputSymbols || '').split(',').map((s) => s.trim()).filter(Boolean);

  return symbols.map((s) => {
    const upper = s.toUpperCase();

    const exact = universe.find((u) => {
      const sym = String(u.symbol || '').toUpperCase();
      const cid = String(u.coordinate_id || '').toUpperCase();
      return sym === upper || cid === upper;
    });
    if (exact) return exact.symbol;

    const startsWith = universe.find((u) => {
      const sym = String(u.symbol || '').toUpperCase();
      return Boolean(sym) && sym.startsWith(upper);
    });
    if (startsWith) return startsWith.symbol;

    const endsWith = universe.find((u) => {
      const sym = String(u.symbol || '').toUpperCase();
      return Boolean(sym) && sym.endsWith(upper);
    });
    if (endsWith) return endsWith.symbol;

    return upper;
  });
}

module.exports = {
  resolveSymbols,
};
