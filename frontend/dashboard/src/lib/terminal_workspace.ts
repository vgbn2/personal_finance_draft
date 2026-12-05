import type { TabId } from '../types';

export type WorkspaceId = 'desk' | 'bots' | 'quant' | 'ops';
export type MarketScope = 'ohlcv' | 'options' | 'polymarket';

export interface TerminalLayoutState {
  workspace: WorkspaceId;
  splitEnabled: boolean;
  splitRatio: number;
  secondaryTab: TabId;
  marketScope: MarketScope;
}

export interface WorkspacePreset {
  id: WorkspaceId;
  code: string;
  label: string;
  description: string;
  primaryTab: TabId;
  tabs: TabId[];
  defaultSecondaryTab: TabId;
}

export interface MarketScopeSpec {
  id: MarketScope;
  label: string;
  shortLabel: string;
  summary: string;
  primaryTab: TabId;
}

export type TerminalCommandAction =
  | { type: 'navigate'; tab: TabId; workspace?: WorkspaceId; marketScope?: MarketScope }
  | { type: 'workspace'; workspace: WorkspaceId }
  | { type: 'market_scope'; marketScope: MarketScope; tab?: TabId }
  | { type: 'toggle_split' }
  | { type: 'reset_layout' };

export interface TerminalCommand {
  id: string;
  title: string;
  category: string;
  domain: string;
  cliHint: string;
  keywords: string[];
  action: TerminalCommandAction;
}

export const TERMINAL_LAYOUT_STORAGE_KEY = 'sovereign_terminal_layout_v1';
export const MIN_SPLIT_RATIO = 0.35;
export const MAX_SPLIT_RATIO = 0.75;

export const DEFAULT_TERMINAL_LAYOUT: TerminalLayoutState = {
  workspace: 'desk',
  splitEnabled: false,
  splitRatio: 0.58,
  secondaryTab: 'signals',
  marketScope: 'ohlcv',
};

export const WORKSPACES: readonly WorkspacePreset[] = [
  {
    id: 'desk',
    code: 'W1',
    label: 'Desk',
    description: 'Multi-Market Desk (OHLCV, Options, Polymarket)',
    primaryTab: 'overview',
    tabs: ['overview', 'market_intel', 'sigma_band'],
    defaultSecondaryTab: 'signals',
  },
  {
    id: 'bots',
    code: 'W2',
    label: 'Bots',
    description: 'Edge Bot & Multi-Broker Execution',
    primaryTab: 'bot',
    tabs: ['bot'],
    defaultSecondaryTab: 'audit_log',
  },
  {
    id: 'quant',
    code: 'W3',
    label: 'Quant',
    description: 'Signals, Strategies, Backtest & AI/ML Research',
    primaryTab: 'signals',
    tabs: ['signals', 'backtest'],
    defaultSecondaryTab: 'sigma_band',
  },
  {
    id: 'ops',
    code: 'W4',
    label: 'Ops',
    description: 'Quote Health, Cluster Infra, Audit, Telemetry & Settings',
    primaryTab: 'quote_health',
    tabs: ['quote_health', 'audit_log', 'telemetry', 'infra', 'settings'],
    defaultSecondaryTab: 'infra',
  },
];

export const MARKET_SCOPES: readonly MarketScopeSpec[] = [
  {
    id: 'ohlcv',
    label: 'OHLCV',
    shortLabel: 'OHLCV',
    summary: 'Spot / Crypto / FX / Macro OHLCV + Sigma Bands + Multi-TF Bias',
    primaryTab: 'overview',
  },
  {
    id: 'options',
    label: 'Options',
    shortLabel: 'OPT',
    summary: 'Deribit Options Analytics, Vol Smile & Net Greek Exposure',
    primaryTab: 'market_intel',
  },
  {
    id: 'polymarket',
    label: 'Polymarket',
    shortLabel: 'POLY',
    summary: 'Polymarket Odds, Order-Book Depth & Checksummed Paper Ledger',
    primaryTab: 'bot',
  },
];

export const DOCKABLE_SECONDARY_TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'signals', label: '[02] Signals' },
  { id: 'bot', label: '[09] Edge Bot' },
  { id: 'sigma_band', label: '[08] Sigma Band' },
  { id: 'quote_health', label: '[05] Quote Health' },
  { id: 'audit_log', label: '[06] Audit Log' },
  { id: 'telemetry', label: '[07] Telemetry' },
  { id: 'infra', label: '[11] Infra' },
  { id: 'market_intel', label: '[03] Market Intel' },
  { id: 'backtest', label: '[04] Backtest Ledger' },
  { id: 'overview', label: '[01] Overview' },
];

const VALID_WORKSPACES = new Set<WorkspaceId>(['desk', 'bots', 'quant', 'ops']);
const VALID_SCOPES = new Set<MarketScope>(['ohlcv', 'options', 'polymarket']);
const VALID_TABS = new Set<TabId>([
  'overview',
  'signals',
  'market_intel',
  'backtest',
  'quote_health',
  'audit_log',
  'telemetry',
  'sigma_band',
  'settings',
  'bot',
  'infra',
]);

// TUI-aligned command catalog mirroring `frontend/tui/manifest.ts` categories.
// Maps CLI workflows (Multi-Market OHLCV/Options/Polymarket, Bots, Quant, Ops, Layout) to instant web workspace/panel actions.
// Without a centralized registry, the Ctrl+K palette and topbar workspace presets would drift from TUI command taxonomy.
export const TERMINAL_COMMANDS: readonly TerminalCommand[] = [
  // Multi-Market Desk (OHLCV | Options | Polymarket)
  {
    id: 'desk-overview',
    title: 'Multi-Market Desk Overview',
    category: 'Multi-Market Desk',
    domain: 'OHLCV',
    cliHint: 'sv cockpit',
    keywords: ['desk', 'overview', 'ohlcv', 'spot', 'crypto', 'fx', 'macro', 'cockpit'],
    action: { type: 'navigate', tab: 'overview', workspace: 'desk', marketScope: 'ohlcv' },
  },
  {
    id: 'desk-sigma-band',
    title: 'Sigma Band Live View & Mean Reversion',
    category: 'Multi-Market Desk',
    domain: 'OHLCV',
    cliHint: 'sv backend visualize',
    keywords: ['sigma', 'band', 'chart', 'ohlcv', 'visualize', 'rolling'],
    action: { type: 'navigate', tab: 'sigma_band', workspace: 'desk', marketScope: 'ohlcv' },
  },
  {
    id: 'desk-options-intel',
    title: 'Options / Deribit & Market Intelligence',
    category: 'Multi-Market Desk',
    domain: 'Options',
    cliHint: 'sv backend volatility-smile',
    keywords: ['options', 'deribit', 'greeks', 'smile', 'volatility', 'market', 'intel'],
    action: { type: 'navigate', tab: 'market_intel', workspace: 'desk', marketScope: 'options' },
  },
  {
    id: 'scope-ohlcv',
    title: 'Focus Market Scope: OHLCV (Spot / Crypto / FX / Macro)',
    category: 'Multi-Market Desk',
    domain: 'OHLCV',
    cliHint: 'sv watch',
    keywords: ['scope', 'ohlcv', 'spot', 'crypto', 'fx', 'macro', 'equities'],
    action: { type: 'market_scope', marketScope: 'ohlcv', tab: 'overview' },
  },
  {
    id: 'scope-options',
    title: 'Focus Market Scope: Options & Deribit Surface',
    category: 'Multi-Market Desk',
    domain: 'Options',
    cliHint: 'sv backend volatility-smile',
    keywords: ['scope', 'options', 'deribit', 'gamma', 'delta'],
    action: { type: 'market_scope', marketScope: 'options', tab: 'market_intel' },
  },
  {
    id: 'scope-polymarket',
    title: 'Focus Market Scope: Polymarket Odds & Paper Ledger',
    category: 'Multi-Market Desk',
    domain: 'Polymarket',
    cliHint: 'sv polymarket markets',
    keywords: ['scope', 'polymarket', 'prediction', 'odds', 'clob', 'paper', 'ledger'],
    action: { type: 'market_scope', marketScope: 'polymarket', tab: 'bot' },
  },

  // Bots & Multi-Broker Execution
  {
    id: 'bots-edge',
    title: 'Edge Bot Fleet, Positions & Paper Ledger',
    category: 'Bots & Execution',
    domain: 'Bots',
    cliHint: 'sv bot status',
    keywords: ['bot', 'edge', 'polymarket', 'alpaca', 'mt5', 'gate', 'positions', 'orders', 'execution'],
    action: { type: 'navigate', tab: 'bot', workspace: 'bots', marketScope: 'polymarket' },
  },
  {
    id: 'bots-workspace',
    title: 'Switch Workspace: [W2] Bots & Multi-Broker Execution',
    category: 'Bots & Execution',
    domain: 'Bots',
    cliHint: 'sv trade positions',
    keywords: ['workspace', 'w2', 'bots', 'broker', 'execution', 'kill', 'switch'],
    action: { type: 'workspace', workspace: 'bots' },
  },

  // Quant, Strategies & AI/ML Research
  {
    id: 'quant-signals',
    title: 'Quant Signals & Promotion Pipeline',
    category: 'Quant & Research',
    domain: 'Quant',
    cliHint: 'sv scorecard',
    keywords: ['quant', 'signals', 'strategy', 'promote', 'scorecard', 'bias', 'ml'],
    action: { type: 'navigate', tab: 'signals', workspace: 'quant' },
  },
  {
    id: 'quant-backtest',
    title: 'Backtest Ledger & Deterministic Replay',
    category: 'Quant & Research',
    domain: 'Quant',
    cliHint: 'sv bt',
    keywords: ['backtest', 'ledger', 'replay', 'sharpe', 'drawdown', 'polymarket', 'strategy'],
    action: { type: 'navigate', tab: 'backtest', workspace: 'quant' },
  },
  {
    id: 'quant-workspace',
    title: 'Switch Workspace: [W3] Quant & AI/ML Research Lab',
    category: 'Quant & Research',
    domain: 'Quant',
    cliHint: 'sv ml-predict',
    keywords: ['workspace', 'w3', 'quant', 'research', 'ai', 'ml', 'correlation'],
    action: { type: 'workspace', workspace: 'quant' },
  },

  // Data, Infra & Ops
  {
    id: 'ops-quote-health',
    title: 'Quote Health & Paginated Market Monitor',
    category: 'Data & Ops',
    domain: 'Ops',
    cliHint: 'sv market monitor',
    keywords: ['quote', 'health', 'monitor', 'freshness', 'data', 'feed', 'ingest'],
    action: { type: 'navigate', tab: 'quote_health', workspace: 'ops' },
  },
  {
    id: 'ops-infra',
    title: 'Cluster Infra, Containers & Service Health',
    category: 'Data & Ops',
    domain: 'Ops',
    cliHint: 'sv doctor cluster',
    keywords: ['infra', 'cluster', 'docker', 'services', 'health', 'doctor'],
    action: { type: 'navigate', tab: 'infra', workspace: 'ops' },
  },
  {
    id: 'ops-audit',
    title: 'Unified Audit Log & Promotion Chain',
    category: 'Data & Ops',
    domain: 'Ops',
    cliHint: 'sv doctor --deep',
    keywords: ['audit', 'log', 'chain', 'compliance', 'security'],
    action: { type: 'navigate', tab: 'audit_log', workspace: 'ops' },
  },
  {
    id: 'ops-telemetry',
    title: 'Live System Telemetry & Latency Stream',
    category: 'Data & Ops',
    domain: 'Ops',
    cliHint: 'sv status',
    keywords: ['telemetry', 'metrics', 'latency', 'stream', 'status'],
    action: { type: 'navigate', tab: 'telemetry', workspace: 'ops' },
  },
  {
    id: 'ops-settings',
    title: 'Operator Settings, Risk Limits & Feature Flags',
    category: 'Data & Ops',
    domain: 'Ops',
    cliHint: 'sv settings',
    keywords: ['settings', 'config', 'risk', 'flags', 'preferences'],
    action: { type: 'navigate', tab: 'settings', workspace: 'ops' },
  },

  // Layout Presets & Reset
  {
    id: 'layout-w1-desk',
    title: 'Switch Workspace: [W1] Multi-Market Desk',
    category: 'Layout & Workspaces',
    domain: 'Layout',
    cliHint: 'workspace:desk',
    keywords: ['workspace', 'w1', 'desk', 'preset'],
    action: { type: 'workspace', workspace: 'desk' },
  },
  {
    id: 'layout-w4-ops',
    title: 'Switch Workspace: [W4] Data, Infra & Ops',
    category: 'Layout & Workspaces',
    domain: 'Layout',
    cliHint: 'workspace:ops',
    keywords: ['workspace', 'w4', 'ops', 'preset'],
    action: { type: 'workspace', workspace: 'ops' },
  },
  {
    id: 'layout-toggle-split',
    title: 'Toggle Split / Single Terminal Canvas',
    category: 'Layout & Workspaces',
    domain: 'Layout',
    cliHint: 'layout:split',
    keywords: ['split', 'single', 'pane', 'dock', 'resize', 'layout'],
    action: { type: 'toggle_split' },
  },
  {
    id: 'layout-reset',
    title: 'Reset Terminal Layout to Defaults',
    category: 'Layout & Workspaces',
    domain: 'Layout',
    cliHint: 'layout:reset',
    keywords: ['reset', 'default', 'restore', 'clear', 'layout'],
    action: { type: 'reset_layout' },
  },
];

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_TERMINAL_LAYOUT.splitRatio;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, Number(ratio.toFixed(3))));
}

export function getWorkspacePreset(id: WorkspaceId): WorkspacePreset {
  return WORKSPACES.find((w) => w.id === id) ?? WORKSPACES[0];
}

export function workspaceForTab(tab: TabId): WorkspaceId {
  const match = WORKSPACES.find((w) => w.tabs.includes(tab));
  return match ? match.id : 'desk';
}

export function filterTerminalCommands(query: string): TerminalCommand[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...TERMINAL_COMMANDS];
  const tokens = normalized.split(/\s+/).filter(Boolean);
  return TERMINAL_COMMANDS.filter((cmd) => {
    const haystack = [
      cmd.title,
      cmd.category,
      cmd.domain,
      cmd.cliHint,
      ...cmd.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

// Persistent terminal layout loader with schema validation and ratio clamping.
// Reads `sovereign_terminal_layout_v1` from `localStorage` and falls back to `DEFAULT_TERMINAL_LAYOUT` when missing, malformed, or blocked.
// Without strict bounds validation, corrupted storage values could collapse split panes to 0px or mount unknown tab IDs.
export function loadTerminalLayout(): TerminalLayoutState {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_TERMINAL_LAYOUT };
    }
    const raw = window.localStorage.getItem(TERMINAL_LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TERMINAL_LAYOUT };
    const parsed = JSON.parse(raw) as Partial<TerminalLayoutState> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_TERMINAL_LAYOUT };
    }
    const workspace = VALID_WORKSPACES.has(parsed.workspace as WorkspaceId)
      ? (parsed.workspace as WorkspaceId)
      : DEFAULT_TERMINAL_LAYOUT.workspace;
    const secondaryTab = VALID_TABS.has(parsed.secondaryTab as TabId)
      ? (parsed.secondaryTab as TabId)
      : getWorkspacePreset(workspace).defaultSecondaryTab;
    const marketScope = VALID_SCOPES.has(parsed.marketScope as MarketScope)
      ? (parsed.marketScope as MarketScope)
      : DEFAULT_TERMINAL_LAYOUT.marketScope;
    return {
      workspace,
      splitEnabled: parsed.splitEnabled === true,
      splitRatio: clampSplitRatio(Number(parsed.splitRatio)),
      secondaryTab,
      marketScope,
    };
  } catch {
    return { ...DEFAULT_TERMINAL_LAYOUT };
  }
}

export function saveTerminalLayout(state: TerminalLayoutState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const sanitized: TerminalLayoutState = {
      workspace: VALID_WORKSPACES.has(state.workspace) ? state.workspace : DEFAULT_TERMINAL_LAYOUT.workspace,
      splitEnabled: Boolean(state.splitEnabled),
      splitRatio: clampSplitRatio(state.splitRatio),
      secondaryTab: VALID_TABS.has(state.secondaryTab) ? state.secondaryTab : DEFAULT_TERMINAL_LAYOUT.secondaryTab,
      marketScope: VALID_SCOPES.has(state.marketScope) ? state.marketScope : DEFAULT_TERMINAL_LAYOUT.marketScope,
    };
    window.localStorage.setItem(TERMINAL_LAYOUT_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota or sandbox restrictions gracefully.
  }
}

export function resetTerminalLayout(): TerminalLayoutState {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(TERMINAL_LAYOUT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction errors.
  }
  return { ...DEFAULT_TERMINAL_LAYOUT };
}
