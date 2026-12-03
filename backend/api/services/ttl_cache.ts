const DEFAULT_TTL_MS = Number.parseInt(process.env.SOVEREIGN_CACHE_TTL_MS || '30000', 10);
const DEFAULT_MAX_ENTRIES = Number.parseInt(process.env.SOVEREIGN_CACHE_MAX_ENTRIES || '50', 10);

interface CacheEntry<T = unknown> {
  value: T;
  expiresAt: number;
}

const store = new Map<string, CacheEntry>();

export function isCacheEnabled(): boolean {
  return process.env.SOVEREIGN_DISABLE_CACHE !== '1';
}

function prune(now = Date.now()): void {
  for (const [key, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(key);
    }
  }
  while (store.size > DEFAULT_MAX_ENTRIES) {
    const firstKey = store.keys().next().value;
    if (firstKey === undefined) break;
    store.delete(firstKey);
  }
}

export async function cached<T>(key: string, ttlMs: number | undefined, loader: () => Promise<T> | T): Promise<T> {
  if (!isCacheEnabled()) return loader();
  const now = Date.now();
  const existing = store.get(key) as CacheEntry<T> | undefined;
  if (existing && existing.expiresAt > now) {
    store.delete(key);
    store.set(key, existing);
    return existing.value;
  }

  const value = await loader();
  setCached(key, value, ttlMs, now);
  return value;
}

export function setCached<T>(key: string, value: T, ttlMs?: number, now = Date.now()): T {
  if (!isCacheEnabled()) return value;
  if (store.has(key)) store.delete(key);
  while (store.size >= DEFAULT_MAX_ENTRIES) {
    const firstKey = store.keys().next().value;
    if (firstKey === undefined) break;
    store.delete(firstKey);
  }
  store.set(key, { value, expiresAt: now + (ttlMs ?? DEFAULT_TTL_MS) });
  return value;
}

export function getCached<T = unknown>(key: string, now = Date.now()): T | undefined {
  if (!isCacheEnabled()) return undefined;
  const existing = store.get(key) as CacheEntry<T> | undefined;
  if (!existing) return undefined;
  if (existing.expiresAt <= now) {
    store.delete(key);
    return undefined;
  }
  store.delete(key);
  store.set(key, existing);
  return existing.value;
}

export function cacheStats(): {
  ok: boolean;
  enabled: boolean;
  entries: number;
  ttl_ms: number;
  max_entries: number;
} {
  prune();
  return {
    ok: true,
    enabled: isCacheEnabled(),
    entries: store.size,
    ttl_ms: DEFAULT_TTL_MS,
    max_entries: DEFAULT_MAX_ENTRIES,
  };
}
