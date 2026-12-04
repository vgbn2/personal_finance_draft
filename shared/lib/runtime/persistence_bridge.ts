interface PersistenceOrder { side?: string; quantity?: number | string; instrumentId?: string; status?: string }

class PersistenceBridge {
  client: null = null;
  constructor() {
    this.client = null;
  }

  async logOrder(order: PersistenceOrder, _provider: unknown, _metadata: unknown = {}, _rawResponse: unknown = null) {
    // 1. JSON-mode stdout isolation guard for audit fallback logging.
    // 2. Skips unstructured stdout lines when the process is invoked with --json.
    // 3. Without this guard, fallback stdout noise pollutes machine-readable JSON gateway receipts.
    if (process.argv.includes('--json')) return;
    console.log(`[AUDIT-FALLBACK] ${String(order?.side || '').toUpperCase()} ${order?.quantity || 0} ${order?.instrumentId || ''} (Status: ${order?.status || 'unknown'})`);
  }
}

module.exports = { PersistenceBridge };
