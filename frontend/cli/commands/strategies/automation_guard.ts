const { runAlpacaExitCheck, canOpenPosition } = require('../../../../backend/execution/brokers/alpaca_bot_cycle.ts') as {
  runAlpacaExitCheck: (args: string[]) => Promise<AutomationExitResult>;
  canOpenPosition: (...args: unknown[]) => boolean;
};
const { loadState: loadAlpacaBotState } = require('../../../../backend/execution/brokers/alpaca_bot_state.ts') as {
  loadState: () => { positions: unknown[]; config: { maxPositions: number } };
};
const { optionValue } = require('../../lib/utils.ts') as {
  optionValue: (args: string[], flag: string, fallback: string | null) => string | null;
};
const { runGatewayCommand } = require('../../../../backend/services/runtime/backend_bridge.ts') as {
  runGatewayCommand: (args: string[]) => { ok?: boolean; error?: string; positions?: unknown[] } | null;
};

interface AutomationExitResult {
  sellsExecuted?: number;
  errors?: string[];
  blocked?: boolean;
  [key: string]: unknown;
}

interface AutomationInventoryDependencies {
  runExitCheck?: (args: string[]) => Promise<AutomationExitResult>;
  loadState?: () => { positions: unknown[]; config: { maxPositions: number } };
}

interface AutomationInventoryResult {
  ok: boolean;
  blocked: boolean;
  reason?: string;
  exitResult: AutomationExitResult;
  openPositionCount?: number;
  maxOpenPositions?: number;
}

/**
 * Establish broker-backed position truth before an automation pass may inspect
 * entry signals. A blocked exit reconciliation must never fall through to the
 * local state read or entry scan.
 */
async function reconcileAutomationInventory(
  args: string[],
  dependencies: AutomationInventoryDependencies = {},
): Promise<AutomationInventoryResult> {
  const broker = optionValue(args, '--broker', null);
  if (broker === 'mt5') {
    try {
      const isLive = args.includes('--live');
      const payload = runGatewayCommand(['positions', ...(isLive ? ['--live'] : []), '--broker', 'mt5', '--json']);
      if (!payload || !payload.ok) {
        return {
          ok: false,
          blocked: true,
          reason: 'mt5_inventory_unavailable',
          exitResult: { sellsExecuted: 0, errors: [payload?.error || 'MT5 gateway unreachable'] },
          openPositionCount: 0,
          maxOpenPositions: 20,
        };
      }
      const positions = Array.isArray(payload.positions) ? payload.positions : [];
      return {
        ok: true,
        blocked: false,
        exitResult: { sellsExecuted: 0, errors: [] },
        openPositionCount: positions.length,
        maxOpenPositions: 20,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err || 'MT5 gateway unreachable');
      return {
        ok: false,
        blocked: true,
        reason: 'mt5_inventory_unavailable',
        exitResult: { sellsExecuted: 0, errors: [message] },
        openPositionCount: 0,
        maxOpenPositions: 20,
      };
    }
  }

  const runExitCheck = dependencies.runExitCheck || runAlpacaExitCheck;
  const loadState = dependencies.loadState || loadAlpacaBotState;

  const exitResult = await runExitCheck(args).catch((error: unknown): AutomationExitResult => ({
    errors: [error instanceof Error ? error.message : String(error)],
    blocked: true,
  }));

  if (exitResult.blocked) {
    return {
      ok: false,
      blocked: true,
      reason: 'alpaca_inventory_unavailable',
      exitResult,
    };
  }

  const snapshot = loadState();
  return {
    ok: true,
    blocked: false,
    exitResult,
    openPositionCount: snapshot.positions.length,
    maxOpenPositions: snapshot.config.maxPositions,
  };
}

module.exports = {
  canOpenPosition,
  reconcileAutomationInventory,
};
