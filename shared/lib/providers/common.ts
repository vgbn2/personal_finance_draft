const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');

const { REPO_ROOT, API_CACHE_DIR } = require('../runtime/paths.ts') as {
  REPO_ROOT: string;
  API_CACHE_DIR: string;
};
const API_CACHE_TTL_MS = 60 * 60 * 1000;
const API_CACHE_PRUNE_AGE_MS = 2 * API_CACHE_TTL_MS;
const API_CACHE_MAX_ENTRIES = 25000;

interface RateLimiterEntry {
  lastCall: number;
  minDelay: number;
}

export interface PruneApiCacheOptions {
  cacheDir?: string;
  maxAgeMs?: number;
  maxEntries?: number;
  now?: number;
}

interface CacheEntryMeta {
  file: string;
  mtimeMs: number;
  size: number;
}

export interface CachedFetchResponse {
  json: () => Promise<any>;
  ok: boolean;
  status: number;
  from_cache?: boolean;
}

// Centralized rate limiters per domain
const LIMITERS = new Map<string, RateLimiterEntry>();

/**
 * Simple Token Bucket / Delay queue per host
 */
async function rateLimit(host: string): Promise<void> {
  let limiter = LIMITERS.get(host);
  if (!limiter) {
    limiter = { lastCall: 0, minDelay: 250 };
    LIMITERS.set(host, limiter);
  }
  const now = Date.now();
  const wait = Math.max(0, limiter.lastCall + limiter.minDelay - now);
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
  limiter.lastCall = Date.now();
}

async function pruneApiCache({
  cacheDir = API_CACHE_DIR,
  maxAgeMs = API_CACHE_PRUNE_AGE_MS,
  maxEntries = API_CACHE_MAX_ENTRIES,
  now = Date.now(),
}: PruneApiCacheOptions = {}): Promise<{ scanned: number; deleted: number; freed_bytes: number }> {
  let names: string[];
  try {
    names = (await fs.readdir(cacheDir)).filter((name: string) => name.endsWith('.json'));
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT') {
      return { scanned: 0, deleted: 0, freed_bytes: 0 };
    }
    throw error;
  }

  const retained: CacheEntryMeta[] = [];
  let deleted = 0;
  let freedBytes = 0;
  const batchSize = 256;

  for (let offset = 0; offset < names.length; offset += batchSize) {
    const batch = names.slice(offset, offset + batchSize);
    const entries = await Promise.all(batch.map(async (name: string): Promise<CacheEntryMeta | null> => {
      const file = path.join(cacheDir, name);
      try {
        const stat = await fs.stat(file);
        return { file, mtimeMs: stat.mtimeMs, size: stat.size };
      } catch (_) {
        return null;
      }
    }));

    for (const entry of entries.filter((item): item is CacheEntryMeta => item !== null)) {
      if (now - entry.mtimeMs > maxAgeMs) {
        try {
          await fs.unlink(entry.file);
          deleted += 1;
          freedBytes += entry.size;
        } catch (_) {}
      } else {
        retained.push(entry);
      }
    }
  }

  if (retained.length > maxEntries) {
    retained.sort((left, right) => right.mtimeMs - left.mtimeMs);
    for (const entry of retained.slice(maxEntries)) {
      try {
        await fs.unlink(entry.file);
        deleted += 1;
        freedBytes += entry.size;
      } catch (_) {}
    }
  }

  return { scanned: names.length, deleted, freed_bytes: freedBytes };
}

async function cachedFetch(
  url: string | URL,
  options: RequestInit = {},
  ttl: number = API_CACHE_TTL_MS,
): Promise<Response | CachedFetchResponse> {
  const urlStr = url.toString();
  const urlObj = new URL(urlStr);
  const host = urlObj.host;

  // Disk caching of raw HTTP responses is disabled by default to prevent disk bloating.
  // Set SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE=true only if explicit offline raw payload dumping is required.
  const isDiskCacheEnabled = process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE === 'true';

  // Use sanitized URL, method, and body to compute cache key without reading header objects
  // Strip sensitive query credentials (API keys/tokens) to prevent credential leakage into cache file names
  const safeUrl = new URL(urlStr);
  for (const param of ['api_key', 'apikey', 'key', 'token', 'secret']) {
    safeUrl.searchParams.delete(param);
  }
  const cachePayload = `${options.method || 'GET'}:${safeUrl.toString()}:${options.body ? String(options.body) : ''}`;
  const cacheKey = crypto.createHash('sha256').update(cachePayload).digest('hex').slice(0, 48);
  const cacheFile = path.join(API_CACHE_DIR, `${cacheKey}.json`);

  if (isDiskCacheEnabled) {
    try {
      const stats = await fs.stat(cacheFile);
      if (Date.now() - stats.mtimeMs < ttl) {
        const cached = await fs.readFile(cacheFile, 'utf8');
        return { json: async () => JSON.parse(cached), ok: true, status: 200, from_cache: true };
      }
    } catch (e) {}
  }

  // Apply rate limit before actual network call
  await rateLimit(host);

  const response = await fetch(url, options);
  if (response.ok && isDiskCacheEnabled) {
    try {
      const clone = response.clone();
      const data = await clone.text();
      await fs.mkdir(API_CACHE_DIR, { recursive: true });
      await fs.writeFile(cacheFile, data, 'utf8');
    } catch (_) {
      // Disk write failure should never crash network request
    }
  }
  return response;
}

async function fetchJson<T = any>(url: string | URL, options: RequestInit = {}): Promise<T> {
  const response = await cachedFetch(url, {
    ...options,
    headers: {
      ...options.headers,
      'accept': 'application/json',
      'user-agent': 'sovereign-market-ingestor/2.0',
    },
  });
  if (!response.ok) throw new Error(`Request to ${url} failed: ${response.status}`);
  return response.json() as Promise<T>;
}

export interface CommonModule {
  cachedFetch: typeof cachedFetch;
  fetchJson: typeof fetchJson;
  pruneApiCache: typeof pruneApiCache;
  REPO_ROOT: string;
  API_CACHE_DIR: string;
  API_CACHE_TTL_MS: number;
  API_CACHE_PRUNE_AGE_MS: number;
  API_CACHE_MAX_ENTRIES: number;
}

module.exports = {
  cachedFetch,
  fetchJson,
  pruneApiCache,
  REPO_ROOT,
  API_CACHE_DIR,
  API_CACHE_TTL_MS,
  API_CACHE_PRUNE_AGE_MS,
  API_CACHE_MAX_ENTRIES,
} satisfies CommonModule;
