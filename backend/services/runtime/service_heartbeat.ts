'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { STORAGE_DATA_DIR } = require('./paths.ts') as { STORAGE_DATA_DIR: string };

export type HeartbeatState = 'starting' | 'running' | 'healthy' | 'degraded' | 'stopped' | 'unavailable';

export interface HeartbeatFs {
  mkdirSync: typeof fs.mkdirSync;
  writeFileSync: typeof fs.writeFileSync;
  renameSync: typeof fs.renameSync;
  unlinkSync: typeof fs.unlinkSync;
  readFileSync: typeof fs.readFileSync;
}

export interface HeartbeatPatch {
  state?: string | undefined;
  last_attempt_at?: string | number | null | undefined;
  attempted?: boolean | undefined;
  success?: boolean | undefined;
  last_success_at?: string | number | null | undefined;
  next_run_at?: string | number | null | undefined;
  instance_id?: string | undefined;
  details?: unknown;
  attempt_count?: unknown;
  success_count?: unknown;
  ttl_ms?: unknown;
  error_code?: string | null | undefined;
  error?: unknown;
}

export interface HeartbeatOptions {
  nowMs?: number | undefined;
  directory?: string | undefined;
  fsImpl?: HeartbeatFs | undefined;
}

export interface ReadServiceHeartbeatsOptions extends HeartbeatOptions {
  services?: readonly string[] | undefined;
}

export interface HeartbeatPayload {
  schema_version: number;
  service: string;
  instance_id: string;
  state: HeartbeatState;
  heartbeat_at: string;
  last_attempt_at: string;
  last_success_at: string | null;
  next_run_at: string | null;
  details: string | null;
  attempt_count: number;
  success_count: number;
  ttl_ms: number;
  error_code: string | null;
}

export interface NormalizedHeartbeat {
  service: string;
  state: HeartbeatState;
  reason: string | null;
  heartbeat_at: string | null;
  age_ms: number | null;
  last_attempt_at?: string | null;
  last_success_at: string | null;
  next_run_at?: string | null;
  details?: string | null;
  attempt_count?: number;
  success_count?: number;
  ttl_ms?: number;
  error_code: string | null;
}

export interface ReadServiceHeartbeatsResult {
  schema_version: number;
  generated_at: string;
  counts: {
    total: number;
    healthy: number;
    running: number;
    degraded: number;
    unavailable: number;
  };
  services: NormalizedHeartbeat[];
}

const HEARTBEAT_SCHEMA_VERSION = 1;
const HEARTBEAT_DIR: string = path.join(STORAGE_DATA_DIR, 'cache', 'service_heartbeats');
const SERVICE_NAMES: readonly string[] = Object.freeze([
  'paper_bot',
  'backfill',
  'portfolio_monitor',
  'host_health',
  'host_backup',
]);
const SERVICE_TTLS_MS: Readonly<Record<string, number>> = Object.freeze({
  paper_bot: 5 * 60 * 1000,
  backfill: 45 * 60 * 1000,
  portfolio_monitor: 5 * 60 * 1000,
  host_health: 15 * 60 * 1000,
  host_backup: 2 * 24 * 60 * 60 * 1000,
});
const STATES: readonly HeartbeatState[] = Object.freeze(['starting', 'running', 'healthy', 'degraded', 'stopped', 'unavailable']);

function isHeartbeatState(value: unknown): value is HeartbeatState {
  return typeof value === 'string' && (STATES as readonly string[]).includes(value);
}

function safeServiceName(value: unknown): string {
  const name = String(value || '').trim();
  if (!/^[a-z][a-z0-9_]{1,47}$/.test(name)) throw new TypeError('invalid service heartbeat name');
  return name;
}

function heartbeatPath(service: unknown, directory: string = HEARTBEAT_DIR): string {
  const name = safeServiceName(service);
  const root = path.resolve(directory);
  return path.join(root, `${name}.json`);
}

function errorCode(value: unknown): string | null {
  const text = String(value == null ? '' : value).toLowerCase();
  if (['authentication_failed', 'upstream_timeout_or_rate_limited', 'dependency_unavailable', 'permission_denied',
    'storage_unavailable', 'service_failed', 'heartbeat_missing', 'heartbeat_invalid', 'heartbeat_expired',
    'backup_failed', 'backup_retention_failed'].includes(text)) return text;
  if (/(401|403|unauthori[sz]ed|authentication|invalid.{0,12}(token|key)|token|credential)/.test(text)) return 'authentication_failed';
  if (/(timeout|timed out|etimedout|rate.?limit|429)/.test(text)) return 'upstream_timeout_or_rate_limited';
  if (/(enoent|not found|missing)/.test(text)) return 'dependency_unavailable';
  if (/(permission|eacces|eperm)/.test(text)) return 'permission_denied';
  if (/(disk|space|enospc)/.test(text)) return 'storage_unavailable';
  return text ? 'service_failed' : null;
}

function finiteNonNegative(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function isoOrNull(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Date(value).toISOString() : null;
  }
  const parsed = Date.parse(typeof value === 'string' ? value : '');
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function writeAtomic(filePath: string, payload: unknown, fsImpl: HeartbeatFs = fs): void {
  const directory = path.dirname(filePath);
  fsImpl.mkdirSync(directory, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fsImpl.writeFileSync(tempPath, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fsImpl.renameSync(tempPath, filePath);
  } catch (error) {
    try { fsImpl.unlinkSync(tempPath); } catch (_) { /* best effort cleanup */ }
    throw error;
  }
}

function readExisting(service: string, directory: string = HEARTBEAT_DIR, fsImpl: HeartbeatFs = fs): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(fsImpl.readFileSync(heartbeatPath(service, directory), 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch (_) {
    return {};
  }
}

function writeServiceHeartbeat(service: unknown, patch: HeartbeatPatch = {}, options: HeartbeatOptions = {}): HeartbeatPayload {
  const name = safeServiceName(service);
  const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const directory = options.directory || HEARTBEAT_DIR;
  const fsImpl = options.fsImpl || fs;
  const previous = readExisting(name, directory, fsImpl);
  const prevState = isHeartbeatState(previous.state) ? previous.state : 'running';
  const state: HeartbeatState = isHeartbeatState(patch.state) ? patch.state : prevState;
  const attemptedAt = Object.hasOwn(patch, 'last_attempt_at') && patch.last_attempt_at != null
    ? (isoOrNull(patch.last_attempt_at) || new Date(nowMs).toISOString())
    : (patch.attempted === false
        ? (isoOrNull(previous.last_attempt_at) || new Date(nowMs).toISOString())
        : new Date(nowMs).toISOString());
  const successful = patch.success === true || patch.last_success_at != null;
  const payload: HeartbeatPayload = {
    schema_version: HEARTBEAT_SCHEMA_VERSION,
    service: name,
    instance_id: String(patch.instance_id || previous.instance_id || `pid-${process.pid}`),
    state,
    heartbeat_at: new Date(nowMs).toISOString(),
    last_attempt_at: attemptedAt,
    last_success_at: successful
      ? (isoOrNull(patch.last_success_at) || new Date(nowMs).toISOString())
      : isoOrNull(previous.last_success_at),
    next_run_at: Object.hasOwn(patch, 'next_run_at')
      ? isoOrNull(patch.next_run_at)
      : isoOrNull(previous.next_run_at),
    details: typeof patch.details === 'string' ? patch.details.slice(0, 240) : null,
    attempt_count: finiteNonNegative(patch.attempt_count, finiteNonNegative(previous.attempt_count)) + (patch.attempted === false ? 0 : 1),
    success_count: finiteNonNegative(patch.success_count, finiteNonNegative(previous.success_count)) + (successful ? 1 : 0),
    ttl_ms: finiteNonNegative(patch.ttl_ms, SERVICE_TTLS_MS[name] || 15 * 60 * 1000),
    error_code: patch.error_code || errorCode(patch.error) || (state === 'degraded' ? 'service_failed' : null),
  };
  writeAtomic(heartbeatPath(name, directory), payload, fsImpl);
  return payload;
}

function normalizeHeartbeat(service: string, value: unknown, nowMs: number, ttlMs: number): NormalizedHeartbeat {
  if (value === null) {
    return { service, state: 'unavailable', reason: 'heartbeat_missing', heartbeat_at: null, age_ms: null, last_success_at: null, error_code: 'heartbeat_missing' };
  }
  const obj = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  if (!obj || obj.service !== service || obj.schema_version !== HEARTBEAT_SCHEMA_VERSION) {
    return { service, state: 'unavailable', reason: 'heartbeat_invalid', heartbeat_at: null, age_ms: null, last_success_at: null, error_code: 'heartbeat_invalid' };
  }
  const heartbeatMs = Date.parse(typeof obj.heartbeat_at === 'string' ? obj.heartbeat_at : '');
  const ageMs = Number.isFinite(heartbeatMs) ? Math.max(0, nowMs - heartbeatMs) : null;
  const expired = ageMs === null || ageMs > ttlMs;
  return {
    service,
    state: expired ? 'unavailable' : (isHeartbeatState(obj.state) ? obj.state : 'degraded'),
    reason: expired ? (ageMs === null ? 'heartbeat_missing_timestamp' : 'heartbeat_expired') : null,
    heartbeat_at: Number.isFinite(heartbeatMs) ? new Date(heartbeatMs).toISOString() : null,
    age_ms: ageMs,
    last_attempt_at: isoOrNull(obj.last_attempt_at),
    last_success_at: isoOrNull(obj.last_success_at),
    next_run_at: isoOrNull(obj.next_run_at),
    details: typeof obj.details === 'string' ? obj.details.slice(0, 240) : null,
    attempt_count: finiteNonNegative(obj.attempt_count),
    success_count: finiteNonNegative(obj.success_count),
    ttl_ms: ttlMs,
    error_code: obj.error_code ? errorCode(obj.error_code) : null,
  };
}

function readServiceHeartbeats(options: ReadServiceHeartbeatsOptions = {}): ReadServiceHeartbeatsResult {
  const directory = options.directory || HEARTBEAT_DIR;
  const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const fsImpl = options.fsImpl || fs;
  const names = Array.isArray(options.services) && options.services.length > 0
    ? options.services.map(safeServiceName)
    : SERVICE_NAMES;
  const services = names.map((service) => {
    let value: unknown = null;
    try {
      value = JSON.parse(fsImpl.readFileSync(heartbeatPath(service, directory), 'utf8'));
    } catch (error) {
      const errObj = error && typeof error === 'object' ? (error as { code?: unknown }) : null;
      if (errObj && errObj.code !== 'ENOENT') value = {};
    }
    return normalizeHeartbeat(service, value, nowMs, SERVICE_TTLS_MS[service] || 15 * 60 * 1000);
  });
  return {
    schema_version: HEARTBEAT_SCHEMA_VERSION,
    generated_at: new Date(nowMs).toISOString(),
    counts: {
      total: services.length,
      healthy: services.filter((service) => service.state === 'healthy').length,
      running: services.filter((service) => service.state === 'running' || service.state === 'starting').length,
      degraded: services.filter((service) => service.state === 'degraded').length,
      unavailable: services.filter((service) => service.state === 'unavailable').length,
    },
    services,
  };
}

function readServiceHeartbeat(service: unknown, options: HeartbeatOptions = {}): NormalizedHeartbeat {
  const result = readServiceHeartbeats({
    ...options,
    services: [safeServiceName(service)],
  });
  return result.services[0]!;
}

export { HEARTBEAT_DIR, HEARTBEAT_SCHEMA_VERSION, SERVICE_NAMES, SERVICE_TTLS_MS, STATES, errorCode, heartbeatPath, readServiceHeartbeat, readServiceHeartbeats, safeServiceName, writeServiceHeartbeat };
