
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const path = require('node:path') as typeof import('node:path');
const { pruneQuarantineRecords } = require('../ingestion/validation/quarantine.ts') as {
  pruneQuarantineRecords: (daysToKeep?: number, options?: Record<string, unknown>) => { pruned_files: number; freed_bytes: number };
};

async function pruneTable(table: string, _timeColumn: string, _daysToKeep: number, _options: Record<string, unknown> = {}) {
  return {
    table,
    archived: 0,
    deleted: 0,
    status: 'skipped_no_database',
  };
}

async function runMaintenance(daysToKeep = 30, archiveDir: string | null = null, options: Record<string, unknown> = {}) {
  const results: Array<Record<string, unknown>> = [];
  const archivePath = archiveDir || path.join(process.cwd(), 'data', 'archive');

  try {
    const macroResult = await pruneTable('macro_observations', 'observed_at', daysToKeep, { archivePath });
    results.push(macroResult);

    const ordersResult = await pruneTable('orders', 'created_at', daysToKeep, { archivePath });
    results.push(ordersResult);

    const quarantineResult = pruneQuarantineRecords(daysToKeep, options);
    results.push({
      table: 'storage/data/quarantine',
      archived: 0,
      deleted: quarantineResult.pruned_files,
      freed_bytes: quarantineResult.freed_bytes,
      status: 'success',
    });
  } catch (error) {
    console.error(`[PRUNING] Maintenance failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }

  return results;
}

export { pruneTable, runMaintenance, pruneQuarantineRecords };
