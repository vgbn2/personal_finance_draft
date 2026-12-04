const DEFAULT_TTL_MS = 60 * 60 * 1000;
const MIN_TTL_MS = 1;
const MAX_TTL_MS = 86_400_000;
const MAX_VAULT_ENTRIES = 500;
const MAX_VAULT_CAPACITY = 10_000;

function validateTtlMs(ttlMs: unknown): number {
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs < MIN_TTL_MS || ttlMs > MAX_TTL_MS) {
    throw new Error(`EphemeralKeyVault: ttlMs must be a finite number between ${MIN_TTL_MS} and ${MAX_TTL_MS}`);
  }
  return ttlMs;
}

function validateMaxEntries(maxEntries: unknown): number {
  if (typeof maxEntries !== 'number' || !Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > MAX_VAULT_CAPACITY) {
    throw new Error(`EphemeralKeyVault: maxEntries must be an integer between 1 and ${MAX_VAULT_CAPACITY}`);
  }
  return maxEntries;
}

export type VaultOptions = {
  ttlMs?: number;
  maxEntries?: number;
};

export type RegisterOptions = {
  ttlMs?: number;
  role?: string;
};

type VaultSessionEntry = {
  credentials: Record<string, string>;
  role: string;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
};

/**
 * What is it?
 *   In-memory-only credential vault for multi-user and BYOK sessions.
 * What does it do?
 *   Stores session credentials with bounded capacity, TTL eviction, and masked telemetry reporting.
 * Why is it needed?
 *   Prevents plaintext user credentials from being written to disk, databases, or unmasked logs.
 */
export class EphemeralKeyVault {
  ttlMs: number;
  maxEntries: number;
  sessions: Map<string, VaultSessionEntry>;

  constructor(options: VaultOptions = {}) {
    this.ttlMs = options.ttlMs === undefined ? DEFAULT_TTL_MS : validateTtlMs(options.ttlMs);
    this.maxEntries = options.maxEntries === undefined ? MAX_VAULT_ENTRIES : validateMaxEntries(options.maxEntries);
    this.sessions = new Map<string, VaultSessionEntry>();
  }

  _cleanupExpired(): void {
    const now = Date.now();
    for (const [sessionId, entry] of this.sessions.entries()) {
      if (now > entry.expiresAt) {
        this.sessions.delete(sessionId);
      }
    }
  }

  register(
    sessionId: string,
    credentials: Record<string, unknown> = {},
    options: RegisterOptions = {},
  ): { ok: boolean; sessionId: string; expiresAt: string; keysRegistered: string[] } {
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('EphemeralKeyVault: sessionId must be a non-empty string');
    }
    if (!credentials || typeof credentials !== 'object') {
      throw new Error('EphemeralKeyVault: credentials must be an object');
    }

    const ttlMs = options.ttlMs === undefined ? this.ttlMs : validateTtlMs(options.ttlMs);
    const role = options.role ?? 'ephemeral_operator';

    this._cleanupExpired();

    if (this.sessions.size >= this.maxEntries && !this.sessions.has(sessionId)) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey !== undefined) {
        this.sessions.delete(oldestKey);
      }
    }

    const now = Date.now();
    const existing = this.sessions.get(sessionId);
    const mergedCreds: Record<string, string> = existing ? { ...existing.credentials } : {};
    for (const [key, value] of Object.entries(credentials)) {
      if (typeof value === 'string' && value.length > 0) {
        mergedCreds[key] = value;
      }
    }

    this.sessions.set(sessionId, {
      credentials: mergedCreds,
      role,
      createdAt: existing ? existing.createdAt : now,
      lastAccessedAt: now,
      expiresAt: now + ttlMs,
    });

    return {
      ok: true,
      sessionId,
      expiresAt: new Date(now + ttlMs).toISOString(),
      keysRegistered: Object.keys(mergedCreds),
    };
  }

  get(sessionId: string, keyName: string | null = null): string | Record<string, string> | null {
    this._cleanupExpired();
    const entry = this.sessions.get(sessionId);
    if (!entry) return null;

    const now = Date.now();
    if (now > entry.expiresAt) {
      this.sessions.delete(sessionId);
      return null;
    }

    entry.lastAccessedAt = now;
    entry.expiresAt = now + this.ttlMs;

    if (keyName) {
      return entry.credentials[keyName] || null;
    }

    return { ...entry.credentials };
  }

  has(sessionId: string, keyName: string): boolean {
    const val = this.get(sessionId, keyName);
    return typeof val === 'string' && val.length > 0;
  }

  revoke(sessionId: string): boolean {
    if (!this.sessions.has(sessionId)) return false;
    const entry = this.sessions.get(sessionId);
    if (entry && entry.credentials) {
      for (const k of Object.keys(entry.credentials)) {
        entry.credentials[k] = '';
      }
    }
    return this.sessions.delete(sessionId);
  }

  getTelemetry(): {
    totalActiveSessions: number;
    sessions: Array<{
      sessionId: string;
      role: string;
      createdAt: string;
      expiresAt: string;
      keys: Array<{ key: string; masked: string; configured: boolean }>;
    }>;
  } {
    this._cleanupExpired();
    const activeSessions = [];
    for (const [sessionId, entry] of this.sessions.entries()) {
      const keys = Object.keys(entry.credentials).map((k) => {
        const val = String(entry.credentials[k] || '');
        const masked = val.length > 8 ? `${val.slice(0, 4)}...${val.slice(-4)}` : '***';
        return { key: k, masked, configured: val.length > 0 };
      });
      activeSessions.push({
        sessionId,
        role: entry.role,
        createdAt: new Date(entry.createdAt).toISOString(),
        expiresAt: new Date(entry.expiresAt).toISOString(),
        keys,
      });
    }

    return {
      totalActiveSessions: activeSessions.length,
      sessions: activeSessions,
    };
  }

  clearAll(): void {
    this.sessions.clear();
  }
}

export const globalVault = new EphemeralKeyVault();
