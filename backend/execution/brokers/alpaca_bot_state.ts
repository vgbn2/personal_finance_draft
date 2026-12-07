'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);

const fs = require('node:fs');
const path = require('node:path');
const { writeJson } = require('../../research/contracts/analysis/validation.ts');
const { STORAGE_DATA_DIR } = require('../../services/runtime/paths.ts');

/**
 * Persistent Alpaca bot position tracker. Mirrors backend/execution/src/bot_state.ts's
 * shape (BotPosition/BotConfig/BotState) for the equities/crypto-via-Alpaca side of
 * the platform, which previously had no position memory at all -- the automation
 * loop (strategy.js's runAutomationPass) only ever opened positions, never tracked
 * or closed them.
 *
 * @typedef {Object} AlpacaBotPosition
 * @property {string} positionId
 * @property {string} symbol
 * @property {number} qty
 * @property {string} strategyName
 * @property {number} entryPrice      requested/signal price at entry
 * @property {number} fillPrice       broker-confirmed average price after entry
 * @property {string} entryTimestamp  ISO timestamp
 * @property {number} stopPrice
 * @property {number} targetPrice
 * @property {number} maxHoldingDays
 *
 * @typedef {Object} AlpacaBotConfig
 * @property {boolean} enabled
 * @property {number} defaultStopLossPct
 * @property {number} defaultTakeProfitPct
 * @property {number} maxPositions
 *
 * @typedef {Object} AlpacaCycleResult
 * @property {string} cycleId
 * @property {string} completedAt
 * @property {number} sellsExecuted
 * @property {string[]} errors
 *
 * @typedef {Object} AlpacaBotState
 * @property {number} version
 * @property {AlpacaBotConfig} config
 * @property {AlpacaBotPosition[]} positions
 * @property {AlpacaCycleResult[]} cycleHistory
 * @property {{signalId:string, utcDay:string, reservedNotional:number, status:'reserved'|'submitted'|'confirmed'|'released'}[]} entryIntents
 * @property {string|null} lastCycleAt
 */

type AlpacaEntryIntentStatus = 'reserved' | 'submitted' | 'confirmed' | 'released';

type AlpacaEntryIntent = {
  signalId: string;
  utcDay: string;
  reservedNotional: number;
  status: AlpacaEntryIntentStatus;
  createdAt: string;
  updatedAt?: string;
};

type AlpacaBotPosition = {
  positionId: string;
  symbol: string;
  qty: number;
  strategyName: string;
  strategy?: string;
  timeframe?: string;
  accountNamespace?: string;
  brokerOrderId?: string;
  brokerClientOrderId?: string;
  entryPrice: number;
  fillPrice: number;
  entryTimestamp: string;
  stopPrice: number;
  targetPrice: number;
  maxHoldingDays: number;
  maxHoldingBars?: number | null;
  brokerReconciliation?: string;
  exit_pending?: boolean;
  exitOrderId?: string | null;
  exitClientOrderId?: string;
  exitPlan?: Array<{ positionId: string; strategyId: string; quantity: number }>;
  exitAllocations?: Array<{ strategyId: string; quantity: number }>;
  exitFilledQty?: number;
  exitFilledNotional?: number;
  exitPositionFilledQty?: number;
  exitPendingAt?: string;
  exitReason?: 'target' | 'stop' | 'age';
  exitPrice?: number;
};

type AlpacaBotConfig = {
  enabled: boolean;
  defaultStopLossPct: number;
  defaultTakeProfitPct: number;
  maxPositions: number;
};

type AlpacaCycleResult = {
  cycleId: string;
  positionId?: string;
  strategyName?: string | null;
  symbol?: string;
  exitReason?: string;
  exitPrice?: number | null;
  realizedPnl?: number;
  soldQty?: number;
  completedAt: string;
  dryRun?: boolean;
  sellsExecuted?: number;
  errors?: string[];
};

type AlpacaBotState = {
  version: number;
  config: AlpacaBotConfig;
  positions: AlpacaBotPosition[];
  cycleHistory: AlpacaCycleResult[];
  entryIntents: AlpacaEntryIntent[];
  lastCycleAt: string | null;
};

type AlpacaStateOptions = {
  statePath?: string;
  fs?: {
    existsSync: (p: string) => boolean;
    readFileSync: (p: string, encoding: BufferEncoding) => string;
  };
};

const CACHE_DIR = path.join(STORAGE_DATA_DIR, 'cache');
const STATE_PATH = path.join(CACHE_DIR, 'alpaca_bot_state.json');
const LOCK_PATH = path.join(CACHE_DIR, 'alpaca_bot_cycle.lock');

const DEFAULT_CONFIG: AlpacaBotConfig = {
  enabled: true,
  defaultStopLossPct: 0.08,
  defaultTakeProfitPct: 0.15,
  maxPositions: 10,
};

const MAX_ENTRY_INTENTS = 500;
const ENTRY_INTENT_RETENTION_DAYS = 14;

const DEFAULT_STATE: AlpacaBotState = {
  version: 1,
  config: DEFAULT_CONFIG,
  positions: [],
  cycleHistory: [],
  entryIntents: [],
  lastCycleAt: null,
};

function normalizeEntryIntents(raw: unknown, now = Date.now()): AlpacaEntryIntent[] {
  const oldest = now - (ENTRY_INTENT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  return (Array.isArray(raw) ? raw : [])
    .filter((intent): intent is AlpacaEntryIntent => Boolean(intent) && typeof intent === 'object' && typeof (intent as Record<string, unknown>).signalId === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(String((intent as Record<string, unknown>).utcDay || ''))
      && Number.isFinite(Number((intent as Record<string, unknown>).reservedNotional)) && Number((intent as Record<string, unknown>).reservedNotional) > 0
      && ['reserved', 'submitted', 'confirmed', 'released'].includes(String((intent as Record<string, unknown>).status))
      && Number.isFinite(Date.parse(String((intent as Record<string, unknown>).createdAt))) && Date.parse(String((intent as Record<string, unknown>).createdAt)) >= oldest)
    .slice(-MAX_ENTRY_INTENTS);
}

class AlpacaBotStateError extends Error {
  code: string;
  statePath: string;

  constructor(code: string, statePath: string, cause: unknown = null) {
    super(`${code}: ${statePath}`);
    this.name = 'AlpacaBotStateError';
    this.code = code;
    this.statePath = statePath;
    if (cause) this.cause = cause;
  }
}

function assertStateShape(raw: unknown, statePath: string): asserts raw is Partial<AlpacaBotState> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AlpacaBotStateError('alpaca_bot_state_invalid', statePath);
  }
  const obj = raw as Record<string, unknown>;
  const invalid = (
    (obj.version !== undefined && obj.version !== 1)
    || (obj.config !== undefined && (
      !obj.config
      || typeof obj.config !== 'object'
      || Array.isArray(obj.config)
    ))
    || (obj.positions !== undefined && !Array.isArray(obj.positions))
    || (obj.cycleHistory !== undefined && !Array.isArray(obj.cycleHistory))
    || (obj.entryIntents !== undefined && !Array.isArray(obj.entryIntents))
    || (Array.isArray(obj.entryIntents) && obj.entryIntents.some((intent: unknown) => {
      if (!intent || typeof intent !== 'object') return true;
      const item = intent as Record<string, unknown>;
      return (
        !String(item.signalId || '').trim()
        || !/^\d{4}-\d{2}-\d{2}$/.test(String(item.utcDay || ''))
        || !Number.isFinite(Number(item.reservedNotional))
        || Number(item.reservedNotional) <= 0
        || !['reserved', 'submitted', 'confirmed', 'released'].includes(String(item.status))
      );
    }))
    || (Array.isArray(obj.positions) && obj.positions.some((position: unknown) => {
      if (!position || typeof position !== 'object') return true;
      const item = position as Record<string, unknown>;
      return (
        !String(item.positionId || '').trim()
        || !String(item.symbol || '').trim()
        || !Number.isFinite(Number(item.qty))
        || Number(item.qty) <= 0
      );
    }))
  );
  if (invalid) throw new AlpacaBotStateError('alpaca_bot_state_invalid', statePath);
}

function loadState(options: AlpacaStateOptions = {}): AlpacaBotState {
  const statePath = options.statePath || STATE_PATH;
  const fileSystem = options.fs || fs;
  if (fileSystem.existsSync(statePath)) {
    let raw: unknown;
    try {
      raw = JSON.parse(fileSystem.readFileSync(statePath, 'utf8'));
    } catch (error) {
      throw new AlpacaBotStateError('alpaca_bot_state_corrupt', statePath, error);
    }
    assertStateShape(raw, statePath);
    return {
      ...DEFAULT_STATE,
      ...raw,
      config: { ...DEFAULT_CONFIG, ...(raw.config || {}) },
      positions: raw.positions || [],
      cycleHistory: raw.cycleHistory || [],
      entryIntents: normalizeEntryIntents(raw.entryIntents),
    };
  }
  return {
    ...DEFAULT_STATE,
    config: { ...DEFAULT_CONFIG },
    positions: [],
    cycleHistory: [],
    entryIntents: [],
  };
}

function reserveEntryIntent(
  state: AlpacaBotState,
  intent: { signalId: string; utcDay: string; reservedNotional: number },
): { ok: true; intent: AlpacaEntryIntent } | { ok: false; reason: string; intent: AlpacaEntryIntent } {
  const existing = state.entryIntents.find((entry) => entry.signalId === intent.signalId && entry.status !== 'released');
  if (existing) return { ok: false, reason: 'alpaca_paper_signal_already_reserved', intent: existing };
  const createdAt = new Date().toISOString();
  const entry: AlpacaEntryIntent = {
    signalId: String(intent.signalId),
    utcDay: String(intent.utcDay),
    reservedNotional: Number(intent.reservedNotional),
    status: 'reserved',
    createdAt,
  };
  state.entryIntents = normalizeEntryIntents([...state.entryIntents, entry]);
  return { ok: true, intent: entry };
}

function setEntryIntentStatus(
  state: AlpacaBotState,
  signalId: string,
  status: AlpacaEntryIntentStatus,
): AlpacaEntryIntent {
  const entry = state.entryIntents.find((item) => item.signalId === signalId);
  if (!entry) throw new AlpacaBotStateError('alpaca_bot_entry_intent_missing', STATE_PATH);
  entry.status = status;
  entry.updatedAt = new Date().toISOString();
  state.entryIntents = normalizeEntryIntents(state.entryIntents);
  return entry;
}

function saveState(state: AlpacaBotState, options: AlpacaStateOptions = {}): void {
  const statePath = options.statePath || STATE_PATH;
  assertStateShape(state, statePath);
  writeJson(statePath, state);
}

export { AlpacaBotStateError, STATE_PATH, LOCK_PATH, DEFAULT_CONFIG, MAX_ENTRY_INTENTS, assertStateShape, normalizeEntryIntents, reserveEntryIntent, setEntryIntentStatus, loadState, saveState };
