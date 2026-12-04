'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { STORAGE_DATA_DIR } = require('../../../services/runtime/paths.ts') as { STORAGE_DATA_DIR: string };

const SCHEMA_VERSION = 1;
const GENESIS = '0'.repeat(64);
const DEFAULT_ROOT = path.join(STORAGE_DATA_DIR, 'combined_workflow');

interface WorkflowActor {
  principal_id?: unknown;
  identity_type?: unknown;
  acting_user_id?: unknown;
}

interface WorkflowEvent {
  schema_version: number;
  event_id: string;
  idempotency_key: string;
  sequence: number;
  event_type: string;
  event_time: string;
  actor: {
    principal_id: string;
    identity_type: string;
    acting_user_id: string | null;
  };
  payload: unknown;
  prior_checksum: string;
  checksum?: string;
}

interface WorkflowPrincipal {
  authenticated?: unknown;
  id?: unknown;
  acting_user_id?: unknown;
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, stable(record[key])]));
}

function digest(value: unknown): string {
  return crypto.createHash('sha256').update(
    typeof value === 'string' ? value : JSON.stringify(stable(value)),
  ).digest('hex');
}

function scopePath(root: string, scopeId: string): string {
  if (!scopeId) throw new TypeError('workflow scope identity is required');
  return path.join(root, digest(`scope:${scopeId}`).slice(0, 32), 'events.jsonl');
}

function checksum(event: WorkflowEvent): string {
  const unsigned = { ...event };
  delete unsigned.checksum;
  return digest(unsigned);
}

function readWorkflow(root = DEFAULT_ROOT, scopeId = '') {
  const file = scopePath(root, scopeId);
  if (!fs.existsSync(file)) return { ok: true as const, events: [] as WorkflowEvent[], last_checksum: GENESIS };
  const text = fs.readFileSync(file, 'utf8');
  if (text && !text.endsWith('\n')) return { ok: false as const, error: 'truncated_workflow_log', events: [] as WorkflowEvent[] };
  const events: WorkflowEvent[] = [];
  let prior = GENESIS;
  for (const [index, line] of text.split('\n').filter(Boolean).entries()) {
    let event: WorkflowEvent;
    try {
      event = JSON.parse(line) as WorkflowEvent;
    } catch {
      return { ok: false as const, error: 'malformed_workflow_event', sequence: index + 1, events };
    }
    if (event.schema_version !== SCHEMA_VERSION
      || event.sequence !== index + 1
      || event.prior_checksum !== prior
      || typeof event.checksum !== 'string'
      || event.checksum !== checksum(event)) {
      return { ok: false as const, error: 'workflow_checksum_mismatch', sequence: index + 1, events };
    }
    events.push(event);
    prior = event.checksum;
  }
  return { ok: true as const, events, last_checksum: prior };
}

function appendWorkflowEvent({
  root = DEFAULT_ROOT,
  scopeId,
  eventType,
  idempotencyKey,
  actor,
  payload,
  now = new Date().toISOString(),
}: {
  root?: string;
  scopeId: string;
  eventType: string;
  idempotencyKey: string;
  actor: WorkflowActor;
  payload: unknown;
  now?: string;
}) {
  if (!eventType || !idempotencyKey) throw new TypeError('event type and idempotency key are required');
  if (!/^[a-zA-Z0-9:_.-]{1,160}$/.test(String(idempotencyKey))) {
    throw new TypeError('idempotency key must be 1-160 safe characters');
  }
  const file = scopePath(root, scopeId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  let lockFd: number | undefined;
  try {
    lockFd = fs.openSync(lock, 'wx', 0o600);
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'EEXIST') {
      return { ok: false as const, error: 'workflow_writer_busy' };
    }
    throw error;
  }
  try {
    const loaded = readWorkflow(root, scopeId);
    if (!loaded.ok) return loaded;
    const duplicate = loaded.events.find((event) => event.idempotency_key === idempotencyKey);
    if (duplicate) return { ok: true as const, duplicate: true, event: duplicate };
    const event: WorkflowEvent = {
      schema_version: SCHEMA_VERSION,
      event_id: digest(`${scopeId}:${eventType}:${idempotencyKey}`).slice(0, 32),
      idempotency_key: String(idempotencyKey),
      sequence: loaded.events.length + 1,
      event_type: String(eventType),
      event_time: new Date(now).toISOString(),
      actor: {
        principal_id: String(actor.principal_id),
        identity_type: String(actor.identity_type),
        acting_user_id: actor.acting_user_id ? String(actor.acting_user_id) : null,
      },
      payload: stable(payload),
      prior_checksum: loaded.last_checksum,
    };
    event.checksum = checksum(event);
    fs.appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    return { ok: true as const, duplicate: false, event };
  } finally {
    if (lockFd !== undefined) fs.closeSync(lockFd);
    try { fs.unlinkSync(lock); } catch {}
  }
}

function workflowScope(principal: WorkflowPrincipal | null | undefined): unknown {
  if (!principal || !principal.authenticated || !principal.id) return null;
  return principal.acting_user_id || principal.id;
}

export { DEFAULT_ROOT, appendWorkflowEvent, digest, readWorkflow, scopePath, stable, workflowScope };
