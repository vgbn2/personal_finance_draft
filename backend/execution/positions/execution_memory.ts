
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const path = require('node:path') as typeof import('node:path');
const fs = require('node:fs') as typeof import('node:fs');
const { writeJson } = require('../../research/contracts/analysis/validation.ts') as { writeJson: (filePath: string, value: unknown) => void };
const { REPO_ROOT } = require('../../services/runtime/paths.ts') as { REPO_ROOT: string };

const MEMORY_PATH = path.join(REPO_ROOT, 'storage', 'data', 'cache', 'execution_memory.json');
const TTL_MS = 180 * 24 * 60 * 60 * 1000;

class PersistentExecutionMemory {
  private memory = new Map<string, number>();
  private initialized = false;

  init(): void {
    if (this.initialized) return;
    try {
      if (fs.existsSync(MEMORY_PATH)) {
        const raw: unknown = JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
        const now = Date.now();
        const entries = Array.isArray(raw) ? raw : [];
        for (const entry of entries) {
          if (Array.isArray(entry)) {
            const [id, ts] = entry as [unknown, unknown];
            if (typeof id === 'string' && typeof ts === 'number' && now - ts < TTL_MS) this.memory.set(id, ts);
          } else if (typeof entry === 'string') {
            this.memory.set(entry, now);
          }
        }
      }
      this.initialized = true;
    } catch (error) {
      console.warn(`[MEMORY] Failed to load execution memory: ${error instanceof Error ? error.message : String(error)}`);
      this.initialized = true;
    }
  }

  has(signalId: string): boolean { this.init(); return this.memory.has(signalId); }
  add(signalId: string): void { this.init(); this.memory.set(signalId, Date.now()); this.save(); }
  save(): void {
    try {
      const now = Date.now();
      const entries = Array.from(this.memory.entries()).filter(([, ts]) => now - ts < TTL_MS);
      writeJson(MEMORY_PATH, entries);
    } catch (error) {
      console.error(`[MEMORY] Failed to save execution memory: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  clear(): void { this.memory.clear(); this.save(); }
  size(): number { this.init(); return this.memory.size; }
}

export default new PersistentExecutionMemory();
