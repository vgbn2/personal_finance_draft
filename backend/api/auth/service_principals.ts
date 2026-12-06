import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const {
  CAPABILITIES,
  buildPrincipal,
  normalizeCapabilities,
} = require('./access_policy.ts') as {
  CAPABILITIES: { STATUS_READ: string };
  buildPrincipal: (opts: Record<string, unknown>) => Record<string, unknown>;
  normalizeCapabilities: (caps: unknown) => string[];
};
const { REPO_ROOT } = require('../../services/runtime/paths.ts') as { REPO_ROOT: string };

export interface ServicePrincipalRecord {
  id: string;
  salt: string;
  token_hash: string;
  capabilities: string[];
  active: boolean;
  acting_user_id: string | null;
  created_at: string | null;
  revoked_at: string | null;
}

export interface ServicePrincipalRegistry {
  schema_version: number;
  services: ServicePrincipalRecord[];
}

const SCHEMA_VERSION = 1;
const DEFAULT_REGISTRY_PATH = path.join(
  REPO_ROOT,
  'storage',
  'runtime',
  'service_principals.json',
);

function registryPath(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): string {
  return path.resolve(env.SOVEREIGN_SERVICE_PRINCIPALS_PATH || DEFAULT_REGISTRY_PATH);
}

function emptyRegistry(): ServicePrincipalRegistry {
  return { schema_version: SCHEMA_VERSION, services: [] };
}

function normalizeService(value: unknown): ServicePrincipalRecord | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = String(v.id || '').trim();
  const salt = String(v.salt || '').trim();
  const tokenHash = String(v.token_hash || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,63}$/.test(id)) return null;
  if (!/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(tokenHash)) return null;
  return {
    id,
    salt,
    token_hash: tokenHash,
    capabilities: normalizeCapabilities(v.capabilities),
    active: v.active !== false,
    acting_user_id: v.acting_user_id ? String(v.acting_user_id) : null,
    created_at: v.created_at ? String(v.created_at) : null,
    revoked_at: v.revoked_at ? String(v.revoked_at) : null,
  };
}

interface RegistryIoOptions {
  path?: string;
  env?: Record<string, string | undefined>;
  readFileSync?: (p: string, enc: BufferEncoding) => string;
  statSync?: (p: string) => { mode?: number };
  mkdirSync?: (p: string, opts: { recursive: boolean; mode: number }) => void;
  writeFileSync?: (p: string, data: string, opts: { encoding: BufferEncoding; mode: number }) => void;
  renameSync?: (from: string, to: string) => void;
  unlinkSync?: (p: string) => void;
  existsSync?: (p: string) => boolean;
  registry?: ServicePrincipalRegistry;
}

function readRegistry(options: RegistryIoOptions = {}): ServicePrincipalRegistry {
  const filePath = path.resolve(options.path || registryPath(options.env));
  const readFileSync = options.readFileSync || ((p: string, enc: BufferEncoding) => fs.readFileSync(p, enc));
  const statSync = options.statSync || ((p: string) => fs.statSync(p));
  try {
    if (process.platform !== 'win32' && fs.existsSync(filePath)) {
      const stats = statSync(filePath);
      if (stats.mode && (stats.mode & 0o077) !== 0) {
        console.warn(`[SECURITY] Service principal registry ${filePath} has broad permissions (${(stats.mode & 0o777).toString(8)}). Expected 600.`);
      }
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { schema_version?: number; services?: unknown[] };
    if (!parsed || parsed.schema_version !== SCHEMA_VERSION || !Array.isArray(parsed.services)) {
      throw new Error('unsupported_service_principal_registry');
    }
    const services = parsed.services.map(normalizeService).filter((s): s is ServicePrincipalRecord => s !== null);
    if (services.length !== parsed.services.length) {
      throw new Error('invalid_service_principal_registry');
    }
    if (new Set(services.map((service) => service.id)).size !== services.length) {
      throw new Error('duplicate_service_principal_id');
    }
    return { schema_version: SCHEMA_VERSION, services };
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return emptyRegistry();
    throw error;
  }
}

function tokenDigest(token: string, salt: string): string {
  return crypto.scryptSync(String(token || ''), Buffer.from(salt, 'hex'), 32).toString('hex');
}

function constantTimeHexEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(String(left)) || !/^[a-f0-9]{64}$/.test(String(right))) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function authenticateServiceToken(token: string, options: RegistryIoOptions = {}) {
  const candidate = String(token || '');
  if (candidate.length < 32 || candidate.length > 512) return null;
  const registry = options.registry || readRegistry(options);
  for (const service of registry.services) {
    if (!service.active) continue;
    const digest = tokenDigest(candidate, service.salt);
    if (!constantTimeHexEqual(digest, service.token_hash)) continue;
    const entropy = crypto.randomBytes(8).toString('hex');
    const sessionId = crypto.createHash('sha256')
      .update(`service:${service.id}:${digest}:${entropy}`)
      .digest('hex')
      .slice(0, 24);
    return buildPrincipal({
      id: service.id,
      identityType: 'service',
      role: 'service',
      capabilities: service.capabilities,
      authenticated: true,
      source: 'service_registry',
      sessionId,
      actingUserId: service.acting_user_id,
    });
  }
  return null;
}

function writeRegistry(registry: ServicePrincipalRegistry, options: RegistryIoOptions = {}): string {
  const filePath = path.resolve(options.path || registryPath(options.env));
  const mkdirSync = options.mkdirSync || ((p: string, opts: { recursive: boolean; mode: number }) => fs.mkdirSync(p, opts));
  const writeFileSync = options.writeFileSync || ((p: string, d: string, opts: { encoding: BufferEncoding; mode: number }) => fs.writeFileSync(p, d, opts));
  const renameSync = options.renameSync || ((a: string, b: string) => fs.renameSync(a, b));
  const unlinkSync = options.unlinkSync || ((p: string) => fs.unlinkSync(p));
  const existsSync = options.existsSync || ((p: string) => fs.existsSync(p));
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(registry, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(temporary, filePath);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
  return filePath;
}

function createServicePrincipal({
  id,
  capabilities = [CAPABILITIES.STATUS_READ],
  actingUserId = null,
}: {
  id?: string;
  capabilities?: string[];
  actingUserId?: string | null;
} = {}, options: RegistryIoOptions = {}) {
  const normalizedId = String(id || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,63}$/.test(normalizedId)) {
    throw new TypeError('service id must be 3-64 safe characters');
  }
  const registry = readRegistry(options);
  if (registry.services.some((service) => service.id === normalizedId)) {
    throw new Error('service_principal_exists');
  }
  const normalizedCapabilities = normalizeCapabilities(capabilities);
  if (normalizedCapabilities.length === 0) {
    throw new TypeError('service principal requires at least one valid capability');
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const salt = crypto.randomBytes(16).toString('hex');
  const service: ServicePrincipalRecord = {
    id: normalizedId,
    salt,
    token_hash: tokenDigest(token, salt),
    capabilities: normalizedCapabilities,
    active: true,
    acting_user_id: actingUserId ? String(actingUserId) : null,
    created_at: new Date().toISOString(),
    revoked_at: null,
  };
  writeRegistry({ ...registry, services: [...registry.services, service] }, options);
  return {
    token,
    service: {
      id: service.id,
      capabilities: service.capabilities,
      active: service.active,
      acting_user_id: service.acting_user_id,
      created_at: service.created_at,
    },
  };
}

function listServicePrincipals(options: RegistryIoOptions = {}) {
  return readRegistry(options).services.map((service) => ({
    id: service.id,
    capabilities: service.capabilities,
    active: service.active,
    acting_user_id: service.acting_user_id,
    created_at: service.created_at,
    revoked_at: service.revoked_at,
  }));
}

function revokeServicePrincipal(id: string, options: RegistryIoOptions = {}) {
  const registry = readRegistry(options);
  const service = registry.services.find((entry) => entry.id === String(id || ''));
  if (!service) throw new Error('service_principal_not_found');
  if (!service.active) return { changed: false, service: { id: service.id, active: false } };
  service.active = false;
  service.revoked_at = new Date().toISOString();
  writeRegistry(registry, options);
  return { changed: true, service: { id: service.id, active: false, revoked_at: service.revoked_at } };
}

export {
  DEFAULT_REGISTRY_PATH,
  SCHEMA_VERSION,
  authenticateServiceToken,
  createServicePrincipal,
  emptyRegistry,
  listServicePrincipals,
  readRegistry,
  registryPath,
  revokeServicePrincipal,
  tokenDigest,
  writeRegistry,
};
