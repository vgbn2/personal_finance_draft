'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);

const crypto = require('node:crypto');
const { acquireLock, releaseLock } = require('../../services/runtime/process_lock.ts');
const { runGatewayCommand } = require('../../services/runtime/backend_bridge.ts');
const botState = require('./alpaca_bot_state.ts');

type AlpacaExitReason = 'target' | 'stop' | 'age';

type AlpacaExitAllocation = {
  strategyId: string;
  quantity: number;
};

type AlpacaExitPlanItem = {
  positionId: string;
  strategyId: string;
  quantity: number;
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
  exitPlan?: AlpacaExitPlanItem[];
  exitAllocations?: AlpacaExitAllocation[];
  exitFilledQty?: number;
  exitFilledNotional?: number;
  exitPositionFilledQty?: number;
  exitPendingAt?: string;
  exitReason?: AlpacaExitReason;
  exitPrice?: number;
};

type AlpacaBotState = {
  version: number;
  config: {
    enabled: boolean;
    defaultStopLossPct: number;
    defaultTakeProfitPct: number;
    maxPositions: number;
  };
  positions: AlpacaBotPosition[];
  cycleHistory: Array<Record<string, unknown>>;
  entryIntents: Array<Record<string, unknown>>;
  lastCycleAt: string | null;
};

type AlpacaStateStore = {
  LOCK_PATH: string;
  loadState: () => AlpacaBotState;
  saveState: (state: AlpacaBotState) => void;
};

type AlpacaBrokerPosition = {
  symbol: string;
  quantity: number | string;
  qty_available?: number | string | null;
  marketValue?: number | string;
};

type FetchPositionsResult = {
  status: 'unavailable' | 'incomplete' | 'confirmed_empty' | 'confirmed';
  positions: AlpacaBrokerPosition[];
  reason: string | null;
  accountNamespace?: string;
};

type FetchPositionsOptions = {
  runGatewayCommand?: (args: string[]) => Record<string, unknown> | null | undefined;
  paperProvider?: boolean;
};

type RecordEntryOptions = FetchPositionsOptions & {
  stateStore?: AlpacaStateStore;
  acquireLock?: (lockPath: string) => boolean;
  releaseLock?: (lockPath: string) => void;
  ledgerPath?: string;
};

type EntryStrategy = {
  name?: string;
  horizon?: number;
  timeframe?: string;
  market?: { timeframe?: string };
  risk?: {
    stop_loss_pct?: number;
    take_profit_pct?: number;
    max_holding_days?: number;
    max_holding_bars?: number;
  };
};

type OrderReceipt = {
  accountNamespace?: string;
  orderId?: string;
  clientOrderId?: string;
  symbol?: string;
  side?: string;
  filledQty?: number | string;
  filledAvgPrice?: number | string;
};

type RecordEntryInput = {
  symbol: string;
  qty: number;
  strategy?: EntryStrategy;
  requestedPrice: number;
  live?: boolean;
  timeframe?: string;
  orderReceipt?: OrderReceipt;
};

type TradeFnReceipt = number | {
  ok?: boolean;
  error?: string;
  order?: {
    orderId?: string;
    accountNamespace?: string;
    clientOrderId?: string;
  };
};

type ExitOrderReceipt = {
  ok?: boolean;
  order?: {
    orderId?: string;
    accountNamespace?: string;
    symbol?: string;
    side?: string;
    status?: string;
    quantity?: number;
    filledQty?: number | string;
    filledAvgPrice?: number | string;
  };
  pending?: {
    account_namespace?: string;
    client_id?: string;
    order_id?: string;
    symbol?: string;
    side?: string;
    quantity?: number;
    filled_qty?: number;
    filled_notional?: number;
    terminal?: boolean;
    allocations?: Array<{
      strategyId: string;
      quantity: number;
      filled_qty: number;
    }>;
  };
};

type ExitCheckOptions = {
  stateStore?: AlpacaStateStore;
  acquireLock?: (lockPath: string) => boolean;
  releaseLock?: (lockPath: string) => void;
  fetchPositions?: (live: boolean, opts?: FetchPositionsOptions) => FetchPositionsResult;
  fetchOrder?: (orderId: string) => Promise<ExitOrderReceipt> | ExitOrderReceipt;
  commandTrade?: (args: string[], opts: { receipt: boolean }) => Promise<TradeFnReceipt>;
};

type ExitCheckResult = {
  cycleId: string;
  sellsExecuted: number;
  sellsSubmitted?: number;
  errors: string[];
  blocked: boolean;
  inventoryStatus: string | null;
};

let parseTimeframeMs: (tf: unknown) => number | null;
try {
  ({ parseTimeframeMs } = require('../../scripts/data_ops/ingest_market_data/constants.ts') as {
    parseTimeframeMs: (tf: unknown) => number | null;
  });
} catch {
  parseTimeframeMs = (tf: unknown): number | null => {
    const match = /^(\d+)(m|h|d|w)$/.exec(String(tf || ''));
    if (!match) return null;
    const count = match[1];
    const unit = match[2] as 'm' | 'h' | 'd' | 'w' | undefined;
    if (!count || !unit) return null;
    const mult = { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[unit] || 0;
    return parseInt(count, 10) * mult;
  };
}

function decideExit(
  position: AlpacaBotPosition,
  currentPrice: number,
  ageDays: number,
  elapsedBars: number | null = null,
): AlpacaExitReason | null {
  if (currentPrice > 0 && currentPrice >= position.targetPrice) return 'target';
  if (currentPrice > 0 && currentPrice <= position.stopPrice) return 'stop';
  if (
    elapsedBars !== null
    && Number.isFinite(elapsedBars)
    && position.maxHoldingBars !== null
    && position.maxHoldingBars !== undefined
    && Number.isFinite(position.maxHoldingBars)
    && elapsedBars >= position.maxHoldingBars
  ) return 'age';
  if (Number.isFinite(ageDays) && Number.isFinite(position.maxHoldingDays) && ageDays >= position.maxHoldingDays) return 'age';
  return null;
}

function canOpenPosition(openCount: number, maxPositions: number): boolean {
  if (!Number.isFinite(maxPositions) || maxPositions <= 0) return true; // no/invalid cap = unlimited
  return openCount < maxPositions;
}

function resolveEntryQty(brokerPos: { quantity?: number | string } | undefined, requestedQty: number | string): number {
  const brokerQty = brokerPos ? Number(brokerPos.quantity) : NaN;
  return Number.isFinite(brokerQty) && brokerQty > 0 ? brokerQty : Number(requestedQty);
}

function resolveExitQty(positionQty: number, availableQty: number): number {
  return Math.max(0, Math.min(Number(positionQty), Number(availableQty)));
}

function buildExitOutcome(
  position: AlpacaBotPosition,
  exitReason: AlpacaExitReason,
  currentPrice: number | null,
  sellQty: number,
  cycleId: string,
  isLive: boolean,
) {
  const soldQty = Math.max(0, Math.min(Number(sellQty), Number(position.qty)));
  const remainingQty = position.qty - soldQty;
  const historyEntry = {
    cycleId,
    positionId: position.positionId,
    strategyName: position.strategyName || position.strategy || null,
    symbol: position.symbol,
    exitReason,
    exitPrice: currentPrice,
    realizedPnl: (Number(currentPrice) - position.fillPrice) * soldQty,
    soldQty,
    completedAt: new Date().toISOString(),
    dryRun: !isLive,
  };
  const remainingPosition: AlpacaBotPosition | null = remainingQty > 0 ? { ...position, qty: remainingQty } : null;
  return { historyEntry, remainingPosition };
}

function fetchAlpacaPositions(live: boolean, options: FetchPositionsOptions = {}): FetchPositionsResult {
  const runGateway = options.runGatewayCommand || runGatewayCommand;
  let payload: Record<string, unknown> | null | undefined;
  try {
    payload = runGateway([
      'positions',
      ...(live ? ['--live'] : (options.paperProvider ? ['--paper-provider'] : [])),
      '--json',
    ]);
  } catch (error: unknown) {
    return { status: 'unavailable', positions: [], reason: error instanceof Error ? error.message : String(error) };
  }
  if (!payload || payload.ok !== true) {
    return {
      status: 'unavailable',
      positions: [],
      reason: String(payload?.error || payload?.reason || 'alpaca_positions_unavailable'),
    };
  }
  if (!Array.isArray(payload.positions)) {
    return { status: 'unavailable', positions: [], reason: 'alpaca_positions_invalid_payload' };
  }
  const pagination = payload.pagination as Record<string, unknown> | undefined;
  if (
    payload.complete === false
    || payload.truncated === true
    || pagination?.complete === false
  ) {
    return { status: 'incomplete', positions: payload.positions as AlpacaBrokerPosition[], reason: 'alpaca_positions_incomplete' };
  }
  return {
    status: payload.positions.length === 0 ? 'confirmed_empty' : 'confirmed',
    positions: payload.positions as AlpacaBrokerPosition[],
    ...(typeof payload.accountNamespace === 'string' && payload.accountNamespace ? { accountNamespace: payload.accountNamespace } : {}),
    reason: null,
  };
}

function recordAlpacaEntry(
  { symbol, qty: _qty, strategy, requestedPrice, live = true, timeframe, orderReceipt }: RecordEntryInput,
  options: RecordEntryOptions = {},
): AlpacaBotPosition {
  const stateStore = options.stateStore || (botState as AlpacaStateStore);
  const acquire = options.acquireLock || acquireLock;
  const release = options.releaseLock || releaseLock;
  if (!acquire(stateStore.LOCK_PATH)) throw new Error('Alpaca bot cycle lock held');
  try {
  const state = stateStore.loadState();
  const inventory = fetchAlpacaPositions(live, {
    ...options,
    paperProvider: options.paperProvider ?? !live,
  });
  let accountNamespace: string;
  if (inventory.status !== 'confirmed' || typeof inventory.accountNamespace !== 'string') {
    throw new Error('Alpaca entry requires confirmed authenticated inventory namespace');
  }
  accountNamespace = inventory.accountNamespace;
  if (!orderReceipt || orderReceipt.accountNamespace !== accountNamespace
      || typeof orderReceipt.orderId !== 'string' || !orderReceipt.orderId
      || orderReceipt.symbol !== symbol
      || orderReceipt.side !== 'buy' || !Number.isFinite(Number(orderReceipt.filledQty))
      || Number(orderReceipt.filledQty) <= 0 || !Number.isFinite(Number(orderReceipt.filledAvgPrice))
      || Number(orderReceipt.filledAvgPrice) <= 0) {
    throw new Error('Alpaca entry requires a matching order-specific fill receipt');
  }
  const { loadAccountLedger } = require('../positions/sub_positions_ledger.ts') as {
    loadAccountLedger: (ledgerPath: string | undefined, accountNamespace: string) => {
      positions: Record<string, Array<{ order_id?: string; strategy_id?: string; status?: string; quantity?: number | string; entry_price?: number | string }>>;
    };
  };
  const ledger = loadAccountLedger(options.ledgerPath, accountNamespace);
  const rows = (ledger.positions[symbol] || []).filter((row) => row.order_id === orderReceipt.orderId
    && row.strategy_id === strategy?.name && row.status === 'open');
  if (rows.length !== 1) throw new Error('Alpaca entry receipt has no unique ledger allocation');
  const ledgerRow = rows[0]!;
  const filledQty = Number(ledgerRow.quantity);
  const fillPrice = Number(ledgerRow.entry_price);
  if (Math.abs(filledQty - Number(orderReceipt.filledQty)) > 1e-9
      || Math.abs(fillPrice - Number(orderReceipt.filledAvgPrice)) > 1e-9) {
    throw new Error('Alpaca entry receipt does not match its ledger allocation');
  }
  if (!Number.isFinite(filledQty) || filledQty <= 0 || !Number.isFinite(fillPrice) || fillPrice <= 0) {
    throw new Error('Invalid Alpaca entry fill');
  }

  const risk = strategy?.risk || {};
  const stopLossPct = typeof risk.stop_loss_pct === 'number' && Number.isFinite(risk.stop_loss_pct) ? risk.stop_loss_pct : state.config.defaultStopLossPct;
  const takeProfitPct = typeof risk.take_profit_pct === 'number' && Number.isFinite(risk.take_profit_pct) ? risk.take_profit_pct : state.config.defaultTakeProfitPct;
  const maxHoldingDays = typeof risk.max_holding_days === 'number' && Number.isFinite(risk.max_holding_days) ? risk.max_holding_days : 30;
  const maxHoldingBars = typeof risk.max_holding_bars === 'number' && Number.isFinite(risk.max_holding_bars)
    ? risk.max_holding_bars
    : (typeof strategy?.horizon === 'number' && Number.isFinite(strategy.horizon) ? strategy.horizon : null);
  const positionTimeframe = timeframe || strategy?.timeframe || strategy?.market?.timeframe || '1d';

  const existing = state.positions.find((row) => row.accountNamespace === accountNamespace
    && row.symbol === symbol && row.strategyName === (strategy?.name || 'unknown')
    && row.brokerOrderId === orderReceipt.orderId);
  const position: AlpacaBotPosition = {
    positionId: `${symbol}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    symbol,
    accountNamespace,
    brokerOrderId: orderReceipt.orderId,
    ...(orderReceipt.clientOrderId ? { brokerClientOrderId: orderReceipt.clientOrderId } : {}),
    qty: filledQty,
    strategyName: strategy?.name || 'unknown',
    timeframe: positionTimeframe,
    entryPrice: Number(requestedPrice),
    fillPrice,
    entryTimestamp: new Date().toISOString(),
    stopPrice: fillPrice * (1 - stopLossPct),
    targetPrice: fillPrice * (1 + takeProfitPct),
    maxHoldingDays,
    maxHoldingBars,
    brokerReconciliation: accountNamespace ? 'confirmed' : 'pending',
  };

  if (existing) {
    Object.assign(existing, {
      qty: position.qty,
      fillPrice: position.fillPrice,
      entryPrice: position.entryPrice,
      stopPrice: position.stopPrice,
      targetPrice: position.targetPrice,
      brokerReconciliation: 'confirmed',
    });
    stateStore.saveState(state);
    return existing;
  }
  state.positions.push(position);
  stateStore.saveState(state);
  return position;
  } finally {
    release(stateStore.LOCK_PATH);
  }
}

/**
 * Review phase: checks every tracked position for a target/stop/age exit and,
 * in --live mode, closes it via a real sell order. Runs before the entry loop
 * in strategy.js's runAutomationPass, mirroring the Polymarket cycle's
 * review-then-buy ordering.
 */
async function runAlpacaExitCheck(args: string[] = [], options: ExitCheckOptions = {}): Promise<ExitCheckResult> {
  const isLive = args.includes('--live');
  const providerPaper = args.includes('--paper-provider');
  const executionEnabled = isLive || providerPaper;
  const stateStore = options.stateStore || (botState as AlpacaStateStore);
  const acquire = options.acquireLock || acquireLock;
  const release = options.releaseLock || releaseLock;
  const fetchPositions = options.fetchPositions || fetchAlpacaPositions;
  const result: ExitCheckResult = {
    cycleId: `acycle_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    sellsExecuted: 0,
    errors: [],
    blocked: false,
    inventoryStatus: null,
  };

  if (!acquire(stateStore.LOCK_PATH)) {
    result.errors.push('Alpaca bot cycle already in progress (lock held) -- skipping exit check.');
    result.blocked = true;
    return result;
  }

  try {
    const state = stateStore.loadState();
    if (state.positions.length === 0) return result;

    const inventory = fetchPositions(isLive, { paperProvider: providerPaper });
    result.inventoryStatus = inventory.status;
    if (!['confirmed', 'confirmed_empty'].includes(inventory.status)) {
      result.blocked = true;
      result.errors.push(`Alpaca broker inventory ${inventory.status}: ${inventory.reason || 'unknown reason'}`);
      return result;
    }
    if (executionEnabled && (typeof inventory.accountNamespace !== 'string'
      || !new RegExp(`^alpaca:${isLive ? 'live' : 'paper'}:[A-Za-z0-9][A-Za-z0-9_-]*$`).test(inventory.accountNamespace))) {
      result.blocked = true;
      result.errors.push('Alpaca authenticated inventory account namespace unavailable');
      return result;
    }
    const brokerPositions = inventory.positions;
    const brokerBySymbol = new Map<string, AlpacaBrokerPosition>(brokerPositions.map((p) => [p.symbol, p]));
    // Broker shares still sellable per symbol, decremented as we exit -- so two
    // bot positions stacked on one symbol can't together oversell the holding.
    // Liquidity constraint: prioritize broker qty_available; fallback to gross quantity for backward compatibility
    const availableBySymbol = new Map<string, number>(brokerPositions.map((p) => [
      p.symbol,
      p.qty_available !== undefined && p.qty_available !== null && Number.isFinite(Number(p.qty_available))
        ? Math.max(0, Number(p.qty_available))
        : Math.max(0, Number(p.quantity))
    ]));
    const remaining: AlpacaBotPosition[] = [];
    const exitingBySymbol = new Map<string, Array<{ position: AlpacaBotPosition; exitReason: AlpacaExitReason; currentPrice: number }>>();
    const pendingBySymbol = new Map<string, AlpacaBotPosition[]>();

    // Inventory changes cannot identify which order filled.
    for (const position of state.positions) {
      if (position.exit_pending) {
        const key = `${position.accountNamespace}:${position.exitClientOrderId || position.exitOrderId || `legacy:${position.symbol}`}`;
        const list = pendingBySymbol.get(key) ?? [];
        list.push(position);
        pendingBySymbol.set(key, list);
      }
    }

    for (const pendingList of pendingBySymbol.values()) {
      const first = pendingList[0];
      if (!first) continue;
      try {
        if (!first.exitOrderId) throw new Error('legacy pending exit needs order reconciliation');
        if (first.accountNamespace !== inventory.accountNamespace || !Array.isArray(first.exitPlan)
          || !Array.isArray(first.exitAllocations) || !first.exitClientOrderId) {
          throw new Error('Pending exit account or persisted allocation plan unavailable');
        }
        const fetchOrder = options.fetchOrder || ((orderId: string) => runGatewayCommand([
          'order',
          orderId,
          ...(isLive ? ['--live'] : []),
          ...(providerPaper ? ['--paper-provider'] : []),
          '--json',
        ]) as ExitOrderReceipt);
        const receipt = await fetchOrder(first.exitOrderId);
        const order = receipt?.order;
        const pending = receipt?.pending;
        const previousQty = Number(first.exitFilledQty || 0);
        const previousNotional = Number(first.exitFilledNotional || 0);
        const filledQty = Number(order?.filledQty);
        const notional = filledQty === 0 ? 0 : filledQty * Number(order?.filledAvgPrice);
        const pendingQty = pendingList.reduce((sum, position) => sum + Number(position.qty), 0);
        if (receipt?.ok !== true || !order || !pending || order.orderId !== first.exitOrderId ||
            order.accountNamespace !== first.accountNamespace || pending.account_namespace !== first.accountNamespace ||
            pending.client_id !== first.exitClientOrderId || pending.order_id !== first.exitOrderId ||
            pending.symbol !== first.symbol || pending.side !== 'sell' ||
            pending.quantity !== first.exitAllocations.reduce((sum, item) => sum + item.quantity, 0) ||
            order.quantity !== pending.quantity || pending.filled_qty !== filledQty || pending.filled_notional !== notional ||
            !Array.isArray(pending.allocations) || pending.allocations.length !== first.exitAllocations.length ||
            pending.allocations.some((allocation, index) => {
              const expectedAlloc = first.exitAllocations?.[index];
              return !expectedAlloc
                || allocation.strategyId !== expectedAlloc.strategyId
                || allocation.quantity !== expectedAlloc.quantity
                || !Number.isFinite(allocation.filled_qty) || allocation.filled_qty < 0 || allocation.filled_qty > allocation.quantity;
            }) ||
            Math.abs(pending.allocations.reduce((sum, item) => sum + item.filled_qty, 0) - filledQty) > 1e-9 ||
            order.symbol !== first.symbol || order.side !== 'sell' ||
            typeof order.status !== 'string' || !order.status ||
            !Number.isFinite(previousQty) || previousQty < 0 ||
            !Number.isFinite(previousNotional) || previousNotional < 0 ||
            !Number.isFinite(pendingQty) || pendingQty <= 0 ||
            !Number.isFinite(filledQty) || filledQty < previousQty ||
            filledQty - previousQty > pendingQty + 1e-9 ||
            !Number.isFinite(notional) || notional < previousNotional ||
            (filledQty === previousQty && notional !== previousNotional) ||
            (order.status === 'filled' && Math.abs(filledQty - previousQty - pendingQty) > 1e-9) ||
            (filledQty > previousQty && notional <= previousNotional) ||
            pendingList.some((position) => position.symbol !== first.symbol ||
              position.accountNamespace !== first.accountNamespace || position.exitClientOrderId !== first.exitClientOrderId ||
              JSON.stringify(position.exitPlan) !== JSON.stringify(first.exitPlan) ||
              JSON.stringify(position.exitAllocations) !== JSON.stringify(first.exitAllocations) ||
              !Number.isFinite(Number(position.qty)) || Number(position.qty) <= 0 ||
              position.exitFilledQty !== first.exitFilledQty ||
              position.exitFilledNotional !== first.exitFilledNotional)) {
          throw new Error('invalid or regressed order fill receipt');
        }
        const filledToAllocate = filledQty - previousQty;
        const exitPrice = filledToAllocate > 0 ? (notional - previousNotional) / filledToAllocate : null;
        const terminal = ['filled', 'canceled', 'expired', 'rejected'].includes(order.status);
        if (pending.terminal !== terminal) throw new Error('Invalid terminal order watermark');
        const fills = new Map<string, number>();
        for (const allocation of pending.allocations) {
          let offset = 0;
          for (const item of first.exitPlan.filter((row) => row.strategyId === allocation.strategyId)) {
            fills.set(item.positionId, Math.max(0, Math.min(item.quantity, allocation.filled_qty - offset)));
            offset += item.quantity;
          }
          if (Math.abs(offset - allocation.quantity) > 1e-9) throw new Error('Invalid persisted position allocation plan');
        }
        let delta = 0;
        for (const position of pendingList) {
          const applied = Number(position.exitPositionFilledQty || 0);
          const fillVal = fills.get(position.positionId);
          if (fillVal === undefined) throw new Error('Invalid position fill watermark');
          const sold = fillVal - applied;
          if (!Number.isFinite(sold) || sold < 0 || sold > Number(position.qty)) throw new Error('Invalid position fill watermark');
          delta += sold;
        }
        if (Math.abs(delta - filledToAllocate) > 1e-9) throw new Error('Position allocation fill mismatch');
        for (const position of pendingList) {
          const fillVal = fills.get(position.positionId) ?? 0;
          const soldQty = fillVal - Number(position.exitPositionFilledQty || 0);
          let retained: AlpacaBotPosition | null = position;
          if (soldQty > 0) {
            const outcome = buildExitOutcome(
              position,
              position.exitReason || 'target',
              exitPrice,
              soldQty,
              result.cycleId,
              executionEnabled,
            );
            state.cycleHistory = [outcome.historyEntry, ...state.cycleHistory].slice(0, 50);
            result.sellsExecuted++;
            retained = outcome.remainingPosition;
          }
          if (retained) {
            remaining.push({
              ...retained,
              exit_pending: !terminal,
              exitOrderId: terminal ? null : first.exitOrderId,
              exitFilledQty: terminal ? 0 : filledQty,
              exitFilledNotional: terminal ? 0 : notional,
              exitPositionFilledQty: terminal ? 0 : fillVal,
            });
          }
        }
      } catch (error: unknown) {
        remaining.push(...pendingList);
        result.errors.push(`${first.symbol}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    for (const position of state.positions) {
      if (position.exit_pending) {
        continue;
      }
      if (executionEnabled && position.accountNamespace !== inventory.accountNamespace) {
        remaining.push(position);
        result.errors.push(`${position.symbol}: legacy or different-account position quarantined`);
        continue;
      }
      const brokerPos = brokerBySymbol.get(position.symbol);
      if (!brokerPos) {
        // Closed manually outside the bot -- drop tracking, not an error.
        continue;
      }

      const currentPrice = Number(brokerPos.quantity) > 0 ? Number(brokerPos.marketValue) / Number(brokerPos.quantity) : 0;
      const elapsedMs = Date.now() - new Date(position.entryTimestamp).getTime();
      const ageDays = elapsedMs / (24 * 60 * 60 * 1000);
      const tfMs = parseTimeframeMs(position.timeframe || '1d');
      const elapsedBars = tfMs && tfMs > 0 ? elapsedMs / tfMs : null;
      const exitReason = decideExit(position, currentPrice, ageDays, elapsedBars);

      if (!exitReason) {
        remaining.push(position);
        continue;
      }

      const key = `${position.accountNamespace || 'dry'}:${position.symbol}`;
      const list = exitingBySymbol.get(key) ?? [];
      list.push({ position, exitReason, currentPrice });
      exitingBySymbol.set(key, list);
    }

    for (const exitingItems of exitingBySymbol.values()) {
      const firstExit = exitingItems[0];
      if (!firstExit) continue;
      const symbol = firstExit.position.symbol;
      if (remaining.some((position) => position.symbol === symbol && position.exit_pending
        && position.accountNamespace === firstExit.position.accountNamespace)) {
        remaining.push(...exitingItems.map((item) => item.position));
        result.errors.push(`Pending exit for ${symbol} requires reconciliation; skipping duplicate exit.`);
        continue;
      }
      const available = availableBySymbol.get(symbol) || 0;
      const totalDesiredQty = exitingItems.reduce((sum, item) => sum + Number(item.position.qty || 0), 0);
      const aggregateSellQty = resolveExitQty(totalDesiredQty, available);

      const brokerPos = brokerBySymbol.get(symbol);
      const brokerGrossQty = Math.max(0, Number(brokerPos?.quantity || 0));

      if (aggregateSellQty <= 0) {
        if (brokerGrossQty > 0) {
          // Concurrency safety: retain position tracking and suppress duplicate exit orders when shares are committed to an open order
          for (const item of exitingItems) remaining.push(item.position);
          result.errors.push(`Shares for ${symbol} are held by an open order (available: ${available}, held: ${brokerGrossQty - available}); skipping duplicate exit.`);
          continue;
        }
        // Broker holds nothing left for this symbol (already exited / sold
        // manually) -- drop stale tracking instead of firing an oversell.
        result.errors.push(`No broker shares left to exit ${symbol}; dropping stale tracking.`);
        continue;
      }

      if (executionEnabled) {
        let pendingDispatchId: string | null = null;
        try {
          const tradeFn = options.commandTrade || (require('../../../frontend/cli/commands/trade/trade.ts') as {
            commandTrade: (args: string[], opts: { receipt: boolean }) => Promise<TradeFnReceipt>;
          }).commandTrade;
          const clientOrderId = `bot_exit_${result.cycleId}_${symbol}_${crypto.randomBytes(3).toString('hex')}`;
          pendingDispatchId = clientOrderId;
          const exitPlan: AlpacaExitPlanItem[] = [];
          const allocationByStrategy = new Map<string, number>();
          let remainingToPlan = aggregateSellQty;
          for (const item of exitingItems) {
            const allocatedQty = Math.min(Number(item.position.qty), remainingToPlan);
            if (allocatedQty <= 0) continue;
            remainingToPlan -= allocatedQty;
            const strategyId = item.position.strategyName || 'unknown';
            exitPlan.push({ positionId: item.position.positionId, strategyId, quantity: allocatedQty });
            allocationByStrategy.set(strategyId, (allocationByStrategy.get(strategyId) || 0) + allocatedQty);
          }
          const exitAllocations: AlpacaExitAllocation[] = [...allocationByStrategy].map(([strategyId, quantity]) => ({ strategyId, quantity }));
          const pendingExitPositions: AlpacaBotPosition[] = [];
          const pendingPositions = exitingItems.flatMap((item): AlpacaBotPosition[] => {
            const plan = exitPlan.find((row) => row.positionId === item.position.positionId);
            if (!plan) return [item.position];
            const pending: AlpacaBotPosition = {
              ...item.position,
              qty: plan.quantity,
              exit_pending: true,
              exitOrderId: null,
              exitClientOrderId: clientOrderId,
              exitPlan,
              exitAllocations,
              exitFilledQty: 0,
              exitFilledNotional: 0,
              exitPositionFilledQty: 0,
              exitPendingAt: new Date().toISOString(),
              exitReason: item.exitReason,
              exitPrice: item.currentPrice,
            };
            pendingExitPositions.push(pending);
            const remainder = Number(item.position.qty) - plan.quantity;
            return remainder > 0 ? [pending, { ...item.position, qty: remainder }] : [pending];
          });
          remaining.push(...pendingPositions);
          state.positions = remaining;
          // Persist the client ID and ordered plan before dispatch: replay can reconcile, not resubmit.
          stateStore.saveState(state);
          const sellArgs = [
            'sell',
            symbol,
            String(aggregateSellQty),
            'market',
            ...(providerPaper ? ['--paper-provider'] : ['--live']),
            '--strategy',
            firstExit.position.strategyName || 'alpaca_paper',
            '--client-order-id',
            clientOrderId,
            '--allocations',
            JSON.stringify(exitAllocations),
            '--source',
            'bot',
            '--json',
          ];
          if (process.env.SOVEREIGN_TRADE_PIN) sellArgs.push('--pin', process.env.SOVEREIGN_TRADE_PIN);
          const receipt = await tradeFn(sellArgs, { receipt: true });
          if (typeof receipt === 'number' || receipt?.ok !== true || typeof receipt.order?.orderId !== 'string' || !receipt.order.orderId) {
            result.errors.push(typeof receipt === 'number' && receipt !== 0
              ? `Exit sell failed for ${symbol}: non-zero exit ${receipt}`
              : `Exit sell for ${symbol}: ${(typeof receipt === 'object' ? receipt?.error : undefined) || 'order receipt unavailable'}; reconciliation required`);
            if (typeof receipt !== 'number' || receipt === 0) {
              for (const position of pendingExitPositions) position.exit_pending = true;
              continue;
            }
            continue;
          }
          if (receipt.order.accountNamespace !== inventory.accountNamespace
            || receipt.order.clientOrderId !== clientOrderId) {
            throw new Error('Exit receipt account or client identity mismatch');
          }
          availableBySymbol.set(symbol, available - aggregateSellQty);
          for (const position of pendingExitPositions) position.exitOrderId = receipt.order.orderId;
          result.sellsSubmitted = (result.sellsSubmitted || 0) + pendingExitPositions.length;
          continue;
        } catch (err: unknown) {
          result.errors.push(`Exit sell failed for ${symbol}: ${err instanceof Error ? err.message : String(err)}`);
          // Submission may have reached the broker before a transport/parser failure.
          if (!remaining.some((position) => position.exitClientOrderId === pendingDispatchId)) {
            for (const item of exitingItems) remaining.push({ ...item.position, exit_pending: true });
          }
          continue;
        }
      }

      // Dry-run mode: immediate simulated fill outcome
      let remainingSold = aggregateSellQty;
      for (const item of exitingItems) {
        const itemQty = Number(item.position.qty || 0);
        const allocatedQty = Math.min(itemQty, remainingSold);
        remainingSold -= allocatedQty;

        if (allocatedQty > 0) {
          const { historyEntry, remainingPosition } = buildExitOutcome(
            item.position,
            item.exitReason,
            item.currentPrice,
            allocatedQty,
            result.cycleId,
            false
          );
          state.cycleHistory = [historyEntry, ...state.cycleHistory].slice(0, 50);
          if (remainingPosition) remaining.push(remainingPosition);
          result.sellsExecuted++;
        } else {
          remaining.push(item.position);
        }
      }
    }

    state.positions = remaining;
    state.lastCycleAt = new Date().toISOString();
    stateStore.saveState(state);
    return result;
  } finally {
    release(stateStore.LOCK_PATH);
  }
}

export { decideExit, canOpenPosition, resolveEntryQty, resolveExitQty, buildExitOutcome, recordAlpacaEntry, runAlpacaExitCheck, fetchAlpacaPositions };
