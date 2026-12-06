import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// What is it? Canonical repository root path derived from module location.
// What does it do? Resolves three directory levels above backend/data/providers/common.ts or dist/data/providers/common.js, and five levels above builds/ts/backend/data/providers/common.js.
// Why is it needed? Supports source TS, compiled dist/ output, and isolated builds/ts/ compilation roots without resolving to builds/ts or filesystem root.
const _threeUp = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const REPO_ROOT = _threeUp.endsWith(`${path.sep}builds${path.sep}ts`)
  ? path.resolve(_threeUp, '..', '..')
  : _threeUp;
export const API_CACHE_DIR = path.join(REPO_ROOT, 'storage', 'data', 'cache', 'api_responses');
export const API_CACHE_TTL_MS = 60 * 60 * 1000;
export const API_CACHE_PRUNE_AGE_MS = 2 * API_CACHE_TTL_MS;
export const API_CACHE_MAX_ENTRIES = 25000;

export const SENSITIVE_PARAM_NAMES = Object.freeze([
  'api_key',
  'apikey',
  'key',
  'token',
  'access_token',
  'secret',
  'password',
  'cx',
  'auth',
]);

export const SENSITIVE_PARAM_SET = new Set(SENSITIVE_PARAM_NAMES);

export const SENSITIVE_URL_PARAM_REGEX = /([?&](?:api_?key|apikey|key|token|access_token|secret|password|cx|auth)=)[^&\s]+/gi;

export function redactUrlParams(value: unknown): string {
  const str = String(value == null ? '' : value);
  try {
    const isRelative = str.startsWith('/') || str.startsWith('./');
    const url = new URL(str, isRelative ? 'http://127.0.0.1' : undefined);
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_PARAM_SET.has(key.toLowerCase())) {
        url.searchParams.set(key, 'REDACTED');
      }
    }
    return isRelative ? `${url.pathname}${url.search}` : url.toString();
  } catch {
    return str.replace(SENSITIVE_URL_PARAM_REGEX, '$1REDACTED');
  }
}

const LIMITERS = new Map<string, { lastCall: number; minDelay: number }>();

async function rateLimit(host: string) {
  if (!LIMITERS.has(host)) {
    LIMITERS.set(host, { lastCall: 0, minDelay: 250 });
  }
  const limiter = LIMITERS.get(host)!;
  const now = Date.now();
  const wait = Math.max(0, limiter.lastCall + limiter.minDelay - now);
  if (wait > 0) {
    await new Promise(r => setTimeout(r, wait));
  }
  limiter.lastCall = Date.now();
}

export async function pruneApiCache({
  cacheDir = API_CACHE_DIR,
  maxAgeMs = API_CACHE_PRUNE_AGE_MS,
  maxEntries = API_CACHE_MAX_ENTRIES,
  now = Date.now(),
} = {}) {
  let names;
  try {
    names = (await fs.readdir(cacheDir)).filter((name) => name.endsWith('.json'));
  } catch (error) {
    if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') return { scanned: 0, deleted: 0, freed_bytes: 0 };
    throw error;
  }

  const retained = [];
  let deleted = 0;
  let freedBytes = 0;
  const batchSize = 256;

  for (let offset = 0; offset < names.length; offset += batchSize) {
    const batch = names.slice(offset, offset + batchSize);
    const entries = await Promise.all(batch.map(async (name) => {
      const file = path.join(cacheDir, name);
      try {
        const stat = await fs.stat(file);
        return { file, mtimeMs: stat.mtimeMs, size: stat.size };
      } catch (_) {
        return null;
      }
    }));

    for (const entry of entries.filter((entry) => entry !== null)) {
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

export async function cachedFetch(url: string | URL, options: RequestInit = {}, ttl = API_CACHE_TTL_MS) {
  const urlStr = url.toString();
  const urlObj = new URL(urlStr);
  const host = urlObj.host;

  // Raw disk caching remains opt-in, as in the source implementation.
  const isDiskCacheEnabled = process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE === 'true';
  const safeUrl = new URL(urlStr);
  for (const param of SENSITIVE_PARAM_NAMES) {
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
        return { json: async (): Promise<unknown> => JSON.parse(cached), ok: true, status: 200, from_cache: true };
      }
    } catch (_) {}
  }

  await rateLimit(host);
  const response = await fetch(url, options);
  if (response.ok && isDiskCacheEnabled) {
    try {
      const clone = response.clone();
      const data = await clone.text();
      await fs.mkdir(API_CACHE_DIR, { recursive: true });
      await fs.writeFile(cacheFile, data, 'utf8');
    } catch (_) {
      // Disk write failure should never crash network request (source contract).
    }
  }
  return response;
}

// What: Optional in-process override for `fetchJson` used during isolated tests.
// Does: Redirects `fetchJson` calls to a caller-supplied implementation when set, bypassing real HTTP fetches.
// Why: Node caches ESM provider modules by URL across tests, so mutating `require.cache` cannot swap top-level imports between test cases.
let fetchJsonOverride: typeof fetchJson | null = null;

export function setFetchJsonForTest(impl: typeof fetchJson | null): void {
  fetchJsonOverride = impl;
}

export async function fetchJson<T = any>(url: string | URL, options: RequestInit = {}): Promise<T> {
  if (fetchJsonOverride) {
    return fetchJsonOverride<T>(url, options);
  }
  const response = await cachedFetch(url, {
    ...options,
    headers: {
      ...options.headers,
      accept: 'application/json',
      'user-agent': 'sovereign-market-ingestor/2.0',
    },
  });
  if (!response.ok) throw new Error(`Request to ${url} failed: ${response.status}`);
  return response.json() as Promise<T>;
}

export interface CommonModule {
  cachedFetch: typeof cachedFetch;
  fetchJson: typeof fetchJson;
  setFetchJsonForTest: typeof setFetchJsonForTest;
  pruneApiCache: typeof pruneApiCache;
  REPO_ROOT: string;
  API_CACHE_DIR: string;
  API_CACHE_TTL_MS: number;
  API_CACHE_PRUNE_AGE_MS: number;
  API_CACHE_MAX_ENTRIES: number;
}
