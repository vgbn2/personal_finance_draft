'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const os = require('node:os') as typeof import('node:os');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { STORAGE_DATA_DIR } = require('./paths.ts') as { STORAGE_DATA_DIR: string };

const CLUSTER_DIR = path.join(STORAGE_DATA_DIR, 'cache', 'cluster');
const DEFAULT_LEASE_TTL_MS = 15000;
const DEFAULT_HEARTBEAT_TTL_MS = 15000;

export interface ClusterFs {
  existsSync(filePath: string): boolean;
  readdirSync(dirPath: string): string[];
  mkdirSync(dirPath: string, options?: { recursive?: boolean }): unknown;
  writeFileSync(
    filePath: string,
    data: string,
    options?: BufferEncoding | { flag?: string; encoding?: BufferEncoding },
  ): void;
  renameSync(oldPath: string, newPath: string): void;
  unlinkSync(filePath: string): void;
  readFileSync(filePath: string, encoding: BufferEncoding): string;
}

export interface ClusterCoordinatorOptions {
  directory?: string | undefined;
  nodeId?: string | undefined;
  priority?: number | undefined;
  leaseTtlMs?: number | undefined;
  heartbeatTtlMs?: number | undefined;
  fsImpl?: ClusterFs | undefined;
  allowAutoElect?: boolean | undefined;
  peers?: string | string[] | undefined;
}

export interface RemotePeerStatus {
  peer: string;
  ok: boolean;
  data?: unknown;
  error?: string;
  latency_ms: number;
}

export interface ClusterNodeHeartbeat {
  node_id: string;
  priority: number;
  role: 'leader' | 'follower';
  fencing_token: number;
  hostname: string;
  pid: number;
  heartbeat_at: string;
  heartbeat_ms: number;
  metadata: Record<string, unknown>;
}

export interface ClusterNodeInfo extends ClusterNodeHeartbeat {
  age_ms: number;
  status: 'healthy' | 'unresponsive';
}

export interface ClusterLease {
  leader_id: string | null;
  previous_leader_id?: string | undefined;
  priority?: number | undefined;
  fencing_token: number;
  acquired_at?: string | undefined;
  renewed_at?: string | undefined;
  stepped_down_at?: string | undefined;
  expires_at: string;
  expires_ms: number;
}

export interface ElectionResult {
  ok: boolean;
  role: 'leader' | 'follower';
  reason?: string;
  leader_id: string | null;
  fencing_token: number;
  elected: boolean;
  renewed: boolean;
}

export interface OrderLockRecord {
  idempotency_key: string;
  owner_node: string;
  fencing_token: number;
  acquired_at: string;
  expires_at: string;
  expires_ms: number;
}

export interface OrderLockResult {
  ok: boolean;
  acquired?: boolean;
  error?: string;
  reason?: string;
  owner_node?: string;
  expires_at?: string;
  fencing_token?: number;
  leader_fencing_token?: number;
}

function safeId(str: unknown, fallback = 'node-1'): string {
  const clean = String(str || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return clean || fallback;
}

function writeAtomicSync(filePath: string, data: unknown, fsImpl: ClusterFs = fs): void {
  const dir = path.dirname(filePath);
  fsImpl.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fsImpl.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fsImpl.renameSync(tmp, filePath);
  } catch (err) {
    try { fsImpl.unlinkSync(tmp); } catch (_) {}
    throw err;
  }
}

function readJsonSync<T = Record<string, unknown>>(filePath: string, fsImpl: ClusterFs = fs): T | null {
  try {
    const raw = fsImpl.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (_) {
    return null;
  }
}

class ClusterCoordinator {
  directory: string;
  nodeId: string;
  priority: number;
  leaseTtlMs: number;
  heartbeatTtlMs: number;
  fsImpl: ClusterFs;
  allowAutoElect: boolean;
  nodesDir: string;
  locksDir: string;
  leasePath: string;
  role: 'leader' | 'follower';
  fencingToken: number;
  peers: string[];

  constructor(options: ClusterCoordinatorOptions = {}) {
    this.directory = path.resolve(options.directory || CLUSTER_DIR);
    this.nodeId = safeId(options.nodeId || process.env.SOVEREIGN_NODE_ID || `${os.hostname()}-${process.pid}`);
    this.priority = Number.isFinite(options.priority)
      ? (options.priority as number)
      : Number.parseInt(process.env.SOVEREIGN_NODE_PRIORITY || '100', 10);
    this.leaseTtlMs = options.leaseTtlMs || DEFAULT_LEASE_TTL_MS;
    this.heartbeatTtlMs = options.heartbeatTtlMs || DEFAULT_HEARTBEAT_TTL_MS;
    this.fsImpl = options.fsImpl || fs;

    this.allowAutoElect = options.allowAutoElect ?? (process.env.SOVEREIGN_CLUSTER_AUTO_ELECT === 'true');

    this.nodesDir = path.join(this.directory, 'nodes');
    this.locksDir = path.join(this.directory, 'order_locks');
    this.leasePath = path.join(this.directory, 'leader_lease.json');

    this.role = 'follower';
    this.fencingToken = 0;
    this.peers = this._parsePeers(options.peers || process.env.SOVEREIGN_CLUSTER_PEERS);
  }

  _parsePeers(input: string | string[] | null | undefined): string[] {
    if (!input) return [];
    if (Array.isArray(input)) return input.map((p) => String(p).trim()).filter(Boolean);
    return String(input).split(',').map((p) => p.trim()).filter(Boolean);
  }

  async fetchRemotePeerStatus(peerUrl: string, timeoutMs = 2000): Promise<RemotePeerStatus> {
    const cleanUrl = String(peerUrl).replace(/\/+$/, '');
    const target = `${cleanUrl}/api/cluster/status?action=status`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
      const res = await fetch(target, { signal: controller.signal });
      clearTimeout(timer);
      const latencyMs = Date.now() - start;
      if (!res.ok) return { peer: cleanUrl, ok: false, error: `HTTP ${res.status}`, latency_ms: latencyMs };
      const data = await res.json();
      return { peer: cleanUrl, ok: true, data, latency_ms: latencyMs };
    } catch (err) {
      clearTimeout(timer);
      const errObj = err as { name?: unknown; message?: unknown } | null | undefined;
      const errMessage = err instanceof Error ? err.message : String(errObj?.message ?? err);
      return {
        peer: cleanUrl,
        ok: false,
        error: errObj?.name === 'AbortError' ? 'timeout' : errMessage,
        latency_ms: Date.now() - start,
      };
    }
  }

  async pollRemotePeers(timeoutMs = 2000): Promise<RemotePeerStatus[]> {
    if (!this.peers.length) return [];
    return Promise.all(this.peers.map((peer) => this.fetchRemotePeerStatus(peer, timeoutMs)));
  }

  getHeartbeatPath(nodeId: string = this.nodeId): string {
    return path.join(this.nodesDir, `${safeId(nodeId)}.json`);
  }

  getOrderLockPath(key: string): string {
    const hash = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 32);
    return path.join(this.locksDir, `${hash}.json`);
  }

  registerHeartbeat(metadata: Record<string, unknown> = {}): ClusterNodeHeartbeat {
    const now = Date.now();
    const payload: ClusterNodeHeartbeat = {
      node_id: this.nodeId,
      priority: this.priority,
      role: this.role,
      fencing_token: this.fencingToken,
      hostname: os.hostname(),
      pid: process.pid,
      heartbeat_at: new Date(now).toISOString(),
      heartbeat_ms: now,
      metadata: { ...metadata },
    };

    writeAtomicSync(this.getHeartbeatPath(), payload, this.fsImpl);
    return payload;
  }

  getClusterNodes(): ClusterNodeInfo[] {
    const now = Date.now();
    const nodes: ClusterNodeInfo[] = [];

    try {
      if (!this.fsImpl.existsSync(this.nodesDir)) {
        return nodes;
      }
      const files = this.fsImpl.readdirSync(this.nodesDir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(this.nodesDir, file);
        const data = readJsonSync<ClusterNodeHeartbeat>(filePath, this.fsImpl);
        if (!data || !data.node_id) continue;

        const ageMs = now - (data.heartbeat_ms || Date.parse(data.heartbeat_at) || 0);
        const isAlive = ageMs <= this.heartbeatTtlMs;

        nodes.push({
          ...data,
          age_ms: ageMs,
          status: isAlive ? 'healthy' : 'unresponsive',
        });
      }
    } catch (_) {}

    return nodes.sort((a, b) => (b.priority - a.priority) || a.node_id.localeCompare(b.node_id));
  }

  getLeader(): ClusterLease | null {
    const lease = readJsonSync<ClusterLease>(this.leasePath, this.fsImpl);
    if (!lease || !lease.leader_id) return null;

    const now = Date.now();
    const expiresMs = lease.expires_ms || Date.parse(lease.expires_at) || 0;
    if (now >= expiresMs) {
      return null;
    }

    if (lease.leader_id === this.nodeId && Number.isFinite(lease.fencing_token)) {
      this.fencingToken = lease.fencing_token;
    }

    return lease;
  }

  isLeader(): boolean {
    const leader = this.getLeader();
    return !!(leader && leader.leader_id === this.nodeId);
  }

  evaluateElection(options: { force?: boolean | undefined } = {}): ElectionResult {
    const now = Date.now();
    const leader = this.getLeader();

    if (leader && leader.leader_id === this.nodeId) {
      this.role = 'leader';
      const token = (Number.isFinite(leader.fencing_token) && leader.fencing_token > 0)
        ? leader.fencing_token
        : Math.max(1, this.fencingToken);
      this.fencingToken = token;

      const renewedLease: ClusterLease = {
        leader_id: this.nodeId,
        priority: this.priority,
        fencing_token: token,
        acquired_at: leader.acquired_at || new Date(now).toISOString(),
        renewed_at: new Date(now).toISOString(),
        expires_at: new Date(now + this.leaseTtlMs).toISOString(),
        expires_ms: now + this.leaseTtlMs,
      };
      writeAtomicSync(this.leasePath, renewedLease, this.fsImpl);
      this.registerHeartbeat();
      return { ok: true, role: 'leader', leader_id: this.nodeId, fencing_token: token, elected: false, renewed: true };
    }

    const isForced = options.force === true;
    if (!isForced && leader && leader.leader_id !== this.nodeId) {
      this.role = 'follower';
      this.fencingToken = Number.isFinite(leader.fencing_token) ? leader.fencing_token : 0;
      this.registerHeartbeat();
      return { ok: true, role: 'follower', leader_id: leader.leader_id, fencing_token: this.fencingToken, elected: false, renewed: false };
    }

    if (!this.allowAutoElect && !isForced) {
      this.role = 'follower';
      this.registerHeartbeat();
      return {
        ok: false,
        role: 'follower',
        reason: 'auto-elect disabled; use: sovereign cluster elect',
        leader_id: null,
        fencing_token: 0,
        elected: false,
        renewed: false,
      };
    }

    const expiredLease = readJsonSync<ClusterLease>(this.leasePath, this.fsImpl);
    const expiredLeaderId = (expiredLease && (expiredLease.leader_id || expiredLease.previous_leader_id))
      ? (expiredLease.leader_id || expiredLease.previous_leader_id)
      : null;
    const lastToken = (expiredLease && Number.isFinite(expiredLease.fencing_token)) ? expiredLease.fencing_token : 0;
    const newFencingToken = Math.max(this.fencingToken, lastToken) + 1;

    const aliveNodes = this.getClusterNodes().filter((n) => {
      if (n.status !== 'healthy') return false;
      if (expiredLeaderId && n.node_id === expiredLeaderId && n.node_id !== this.nodeId) {
        return false;
      }
      return true;
    });

    const highestPriorityNode = aliveNodes[0] || { node_id: this.nodeId, priority: this.priority };

    if (isForced || highestPriorityNode.node_id === this.nodeId || this.priority >= (highestPriorityNode.priority || 0)) {
      this.role = 'leader';
      this.fencingToken = newFencingToken;
      const newLease: ClusterLease = {
        leader_id: this.nodeId,
        priority: this.priority,
        fencing_token: newFencingToken,
        acquired_at: new Date(now).toISOString(),
        renewed_at: new Date(now).toISOString(),
        expires_at: new Date(now + this.leaseTtlMs).toISOString(),
        expires_ms: now + this.leaseTtlMs,
      };
      writeAtomicSync(this.leasePath, newLease, this.fsImpl);
      this.registerHeartbeat();
      return { ok: true, role: 'leader', leader_id: this.nodeId, fencing_token: newFencingToken, elected: true, renewed: false };
    }

    this.role = 'follower';
    this.registerHeartbeat();
    return { ok: true, role: 'follower', leader_id: highestPriorityNode.node_id, fencing_token: 0, elected: false, renewed: false };
  }

  stepDown(): { ok: true; role: 'follower'; fencing_token: number } {
    this.role = 'follower';
    const currentLease = readJsonSync<ClusterLease>(this.leasePath, this.fsImpl);
    if (currentLease && currentLease.leader_id === this.nodeId) {
      const preservedToken = Number.isFinite(currentLease.fencing_token)
        ? currentLease.fencing_token
        : this.fencingToken;
      writeAtomicSync(this.leasePath, {
        leader_id: null,
        previous_leader_id: this.nodeId,
        fencing_token: preservedToken,
        stepped_down_at: new Date().toISOString(),
        expires_at: new Date(0).toISOString(),
        expires_ms: 0,
      }, this.fsImpl);
    }
    this.registerHeartbeat();
    return { ok: true, role: 'follower', fencing_token: this.fencingToken };
  }

  assertOrderEpoch(orderFencingToken: unknown): true {
    const token = Number(orderFencingToken);
    const lease = this.getLeader();
    if (!Number.isFinite(token) || token <= 0 || !lease || lease.leader_id !== this.nodeId || token !== lease.fencing_token) {
      const err = new Error(`ERR_STALE_FENCING_TOKEN: order=${orderFencingToken} active=${lease ? lease.fencing_token : 'none'}`) as Error & {
        code?: string;
      };
      err.code = 'ERR_STALE_FENCING_TOKEN';
      throw err;
    }
    return true;
  }

  acquireOrderLock(
    idempotencyKey: string,
    lockTtlMs = 60000,
    options: { fencing_token?: number | undefined } = {},
  ): OrderLockResult {
    if (!idempotencyKey) {
      return { ok: false, error: 'idempotency_key_required' };
    }

    const callerToken = Number.isFinite(options.fencing_token)
      ? (options.fencing_token as number)
      : this.fencingToken;

    const leader = this.getLeader();
    if (leader && Number.isFinite(leader.fencing_token) && callerToken > 0 && callerToken < leader.fencing_token) {
      return {
        ok: false,
        acquired: false,
        reason: 'stale_fencing_token',
        fencing_token: callerToken,
        leader_fencing_token: leader.fencing_token,
      };
    }

    const lockPath = this.getOrderLockPath(idempotencyKey);
    const now = Date.now();
    const existing = readJsonSync<OrderLockRecord>(lockPath, this.fsImpl);

    if (existing) {
      const expiresMs = existing.expires_ms || Date.parse(existing.expires_at) || 0;
      if (now < expiresMs && existing.owner_node !== this.nodeId) {
        return {
          ok: false,
          acquired: false,
          reason: 'lock_held_by_peer',
          owner_node: existing.owner_node,
          expires_at: existing.expires_at,
          fencing_token: existing.fencing_token,
        };
      }
    }

    const lockData: OrderLockRecord = {
      idempotency_key: String(idempotencyKey),
      owner_node: this.nodeId,
      fencing_token: callerToken,
      acquired_at: new Date(now).toISOString(),
      expires_at: new Date(now + lockTtlMs).toISOString(),
      expires_ms: now + lockTtlMs,
    };

    if (!existing) {
      const dir = path.dirname(lockPath);
      this.fsImpl.mkdirSync(dir, { recursive: true });
      try {
        // Concurrency invariant: POSIX O_EXCL file creation (flag 'wx') guarantees atomic mutual exclusion
        this.fsImpl.writeFileSync(lockPath, JSON.stringify(lockData, null, 2), { flag: 'wx', encoding: 'utf8' });
        return {
          ok: true,
          acquired: true,
          owner_node: this.nodeId,
          fencing_token: callerToken,
          expires_at: lockData.expires_at,
        };
      } catch (err) {
        const errObj = err as { code?: unknown } | null | undefined;
        if (errObj?.code === 'EEXIST') {
          const competitor = readJsonSync<OrderLockRecord>(lockPath, this.fsImpl);
          if (competitor && competitor.owner_node !== this.nodeId) {
            const expMs = competitor.expires_ms || Date.parse(competitor.expires_at) || 0;
            if (now < expMs) {
              return {
                ok: false,
                acquired: false,
                reason: 'lock_held_by_peer',
                owner_node: competitor.owner_node,
                expires_at: competitor.expires_at,
                fencing_token: competitor.fencing_token,
              };
            }
          }
        } else {
          throw err;
        }
      }
    }

    writeAtomicSync(lockPath, lockData, this.fsImpl);
    return {
      ok: true,
      acquired: true,
      owner_node: this.nodeId,
      fencing_token: callerToken,
      expires_at: lockData.expires_at,
    };
  }

  /**
   * What is it?
   *   Order lock release method on ClusterCoordinator.
   * What does it do?
   *   Verifies lock ownership by nodeId and unlinks the lock file, surfacing filesystem errors instead of swallowing them.
   * Why is it needed?
   *   Without propagating unlinkSync failures, callers and HTTP routes falsely report a failed unlock as released.
   */
  releaseOrderLock(idempotencyKey: string): { ok: boolean; released: boolean; error?: string } {
    const lockPath = this.getOrderLockPath(idempotencyKey);
    const existing = readJsonSync<OrderLockRecord>(lockPath, this.fsImpl);
    if (existing && existing.owner_node === this.nodeId) {
      try {
        this.fsImpl.unlinkSync(lockPath);
        return { ok: true, released: true };
      } catch (err) {
        return { ok: false, released: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    return { ok: true, released: false };
  }
}

let _defaultCoordinator: ClusterCoordinator | null = null;

function getDefaultClusterCoordinator(options?: ClusterCoordinatorOptions): ClusterCoordinator {
  if (!_defaultCoordinator || options) {
    _defaultCoordinator = new ClusterCoordinator(options);
  }
  return _defaultCoordinator;
}

export { ClusterCoordinator, getDefaultClusterCoordinator, DEFAULT_LEASE_TTL_MS, DEFAULT_HEARTBEAT_TTL_MS };
