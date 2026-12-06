import type { TabId } from '../types';

export type WorkspaceId = 'desk' | 'bots' | 'quant' | 'ops';
export type MarketScope = 'ohlcv' | 'options' | 'polymarket';

export interface TabRegistryEntry {
  id: TabId;
  label: string;
  number: string;
  workspace: WorkspaceId;
  dockable: boolean;
}

export interface TerminalLayoutState {
  workspace: WorkspaceId;
  splitEnabled: boolean;
  splitRatio: number;
  secondaryTab: TabId;
  secondaryByWorkspace: Record<WorkspaceId, TabId>;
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
  summary: string;
  primaryTab: TabId;
}

export type TerminalCommandAction =
  | { type: 'navigate'; tab: TabId; workspace?: WorkspaceId }
  | { type: 'workspace'; workspace: WorkspaceId }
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

export const TERMINAL_LAYOUT_STORAGE_KEY = 'sovereign_terminal_layout_v2';
export const LEGACY_TERMINAL_LAYOUT_STORAGE_KEY = 'sovereign_terminal_layout_v1';
export const DOCKVIEW_LAYOUT_STORAGE_KEY = 'sovereign_dockview_layout_v2';
export const MIN_SPLIT_RATIO = 0.35;
export const MAX_SPLIT_RATIO = 0.75;

// Single canonical tab-to-workspace registry consumed by TopBar, SplitWorkspace, and App.
// Centralizes tab order, numbers, labels, workspace ownership, and dockability in one array.
// Without a single registry, TopBar, SplitWorkspace dock dropdowns, and workspace validators duplicate tab metadata and drift out of order.
export const TAB_REGISTRY: readonly TabRegistryEntry[] = [
  // [W1] Desk
  { id: 'overview', label: 'Overview', number: '01', workspace: 'desk', dockable: true },
  { id: 'market_intel', label: 'Market Intel', number: '02', workspace: 'desk', dockable: true },
  { id: 'sigma_band', label: 'Sigma Band', number: '03', workspace: 'desk', dockable: true },
  // [W2] Bots
  { id: 'bot', label: 'Edge Bot', number: '04', workspace: 'bots', dockable: true },
  // [W3] Quant
  { id: 'signals', label: 'Signals', number: '05', workspace: 'quant', dockable: true },
  { id: 'backtest', label: 'Backtest Ledger', number: '06', workspace: 'quant', dockable: true },
  // [W4] Ops
  { id: 'quote_health', label: 'Quote Health', number: '07', workspace: 'ops', dockable: true },
  { id: 'audit_log', label: 'Audit Log', number: '08', workspace: 'ops', dockable: true },
  { id: 'telemetry', label: 'Telemetry', number: '09', workspace: 'ops', dockable: true },
  { id: 'infra', label: 'Infra', number: '10', workspace: 'ops', dockable: true },
  { id: 'settings', label: 'Settings', number: '11', workspace: 'ops', dockable: false },
];

export const DOCKABLE_SECONDARY_TABS: ReadonlyArray<{ id: TabId; label: string }> = TAB_REGISTRY
  .filter((t) => t.dockable)
  .map((t) => ({ id: t.id, label: `[${t.number}] ${t.label}` }));

const VALID_TABS = new Set<TabId>(TAB_REGISTRY.map((t) => t.id));
const VALID_WORKSPACES = new Set<WorkspaceId>(['desk', 'bots', 'quant', 'ops']);

const DEFAULT_SECONDARY_BY_WORKSPACE: Record<WorkspaceId, TabId> = {
  desk: 'signals',
  bots: 'audit_log',
  quant: 'sigma_band',
  ops: 'infra',
};

export const WORKSPACES: readonly WorkspacePreset[] = [
  {
    id: 'desk',
    code: 'W1',
    label: 'Desk',
    description: 'Multi-Market Desk (OHLCV, Options, Polymarket)',
    primaryTab: 'overview',
    tabs: TAB_REGISTRY.filter((t) => t.workspace === 'desk').map((t) => t.id),
    defaultSecondaryTab: DEFAULT_SECONDARY_BY_WORKSPACE.desk,
  },
  {
    id: 'bots',
    code: 'W2',
    label: 'Bots',
    description: 'Edge Bot & Multi-Broker Execution',
    primaryTab: 'bot',
    tabs: TAB_REGISTRY.filter((t) => t.workspace === 'bots').map((t) => t.id),
    defaultSecondaryTab: DEFAULT_SECONDARY_BY_WORKSPACE.bots,
  },
  {
    id: 'quant',
    code: 'W3',
    label: 'Quant',
    description: 'Signals, Strategies, Backtest & AI/ML Research',
    primaryTab: 'signals',
    tabs: TAB_REGISTRY.filter((t) => t.workspace === 'quant').map((t) => t.id),
    defaultSecondaryTab: DEFAULT_SECONDARY_BY_WORKSPACE.quant,
  },
  {
    id: 'ops',
    code: 'W4',
    label: 'Ops',
    description: 'Quote Health, Cluster Infra, Audit, Telemetry & Settings',
    primaryTab: 'quote_health',
    tabs: TAB_REGISTRY.filter((t) => t.workspace === 'ops').map((t) => t.id),
    defaultSecondaryTab: DEFAULT_SECONDARY_BY_WORKSPACE.ops,
  },
];

export const DEFAULT_TERMINAL_LAYOUT: TerminalLayoutState = {
  workspace: 'desk',
  splitEnabled: false,
  splitRatio: 0.58,
  secondaryTab: DEFAULT_SECONDARY_BY_WORKSPACE.desk,
  secondaryByWorkspace: { ...DEFAULT_SECONDARY_BY_WORKSPACE },
};

export const MARKET_SCOPES: readonly MarketScopeSpec[] = [
  {
    id: 'ohlcv',
    label: 'OHLCV',
    summary: 'Spot / Crypto / FX / Macro OHLCV + Sigma Bands + Multi-TF Bias',
    primaryTab: 'overview',
  },
  {
    id: 'options',
    label: 'Options',
    summary: 'Deribit Options Analytics, Vol Smile & Net Greek Exposure',
    primaryTab: 'market_intel',
  },
  {
    id: 'polymarket',
    label: 'Polymarket',
    summary: 'Polymarket Odds, Edge Bot & Checksummed Paper Ledger',
    primaryTab: 'bot',
  },
];

// Deterministic market-scope derivation from the active tab.
// Maps active panel tabs directly to `'ohlcv' | 'options' | 'polymarket'` instead of storing an independent scope field.
// Without deriving scope from the active view, switching tabs leaves stale scope labels (e.g., "DESK: OHLCV" shown on the Polymarket bot).
export function marketScopeForTab(tab: TabId): MarketScope {
  if (tab === 'market_intel') return 'options';
  if (tab === 'bot') return 'polymarket';
  return 'ohlcv';
}

// TUI-aligned command catalog mirroring `frontend/tui/manifest.ts` categories without duplicate entries.
// Maps CLI workflows (Multi-Market Desk, Bots, Quant, Ops, Workspaces & Layout) to instant web navigation and layout actions.
// Without a deduplicated catalog, operators see redundant options for the same panel when searching in Ctrl+K.
export const TERMINAL_COMMANDS: readonly TerminalCommand[] = [
  // Multi-Market Desk
  {
    id: 'desk-overview',
    title: 'Multi-Market Desk Overview (OHLCV / Spot / Crypto / FX / Macro)',
    category: 'Multi-Market Desk',
    domain: 'OHLCV',
    cliHint: 'sv cockpit',
    keywords: ['desk', 'overview', 'ohlcv', 'spot', 'crypto', 'fx', 'macro', 'watch'],
    action: { type: 'navigate', tab: 'overview', workspace: 'desk' },
  },
  {
    id: 'desk-options-intel',
    title: 'Options / Deribit Vol Surface & Market Intel',
    category: 'Multi-Market Desk',
    domain: 'Options',
    cliHint: 'sv backend volatility-smile',
    keywords: ['options', 'deribit', 'greeks', 'smile', 'volatility', 'market', 'intel'],
    action: { type: 'navigate', tab: 'market_intel', workspace: 'desk' },
  },
  {
    id: 'desk-sigma-band',
    title: 'Sigma Band Live View & Mean Reversion',
    category: 'Multi-Market Desk',
    domain: 'OHLCV',
    cliHint: 'sv backend visualize',
    keywords: ['sigma', 'band', 'chart', 'ohlcv', 'visualize', 'rolling'],
    action: { type: 'navigate', tab: 'sigma_band', workspace: 'desk' },
  },

  // Bots & Multi-Broker Execution
  {
    id: 'bots-edge',
    title: 'Edge Bot, Polymarket Paper Ledger & Broker Execution',
    category: 'Bots & Execution',
    domain: 'Polymarket',
    cliHint: 'sv bot status',
    keywords: ['bot', 'edge', 'polymarket', 'alpaca', 'mt5', 'positions', 'orders', 'execution', 'ledger'],
    action: { type: 'navigate', tab: 'bot', workspace: 'bots' },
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
    id: 'ops-infra',
    title: 'Cluster Infra, Containers & Service Health',
    category: 'Data & Ops',
    domain: 'Ops',
    cliHint: 'sv doctor cluster',
    keywords: ['infra', 'cluster', 'docker', 'services', 'health', 'doctor'],
    action: { type: 'navigate', tab: 'infra', workspace: 'ops' },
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

  // Workspaces & Layout Presets
  {
    id: 'layout-w1-desk',
    title: 'Workspace Preset: [W1] Multi-Market Desk',
    category: 'Workspaces & Layout',
    domain: 'Layout',
    cliHint: 'preset: W1',
    keywords: ['workspace', 'w1', 'desk', 'preset'],
    action: { type: 'workspace', workspace: 'desk' },
  },
  {
    id: 'layout-w2-bots',
    title: 'Workspace Preset: [W2] Bots & Execution',
    category: 'Workspaces & Layout',
    domain: 'Layout',
    cliHint: 'preset: W2',
    keywords: ['workspace', 'w2', 'bots', 'preset'],
    action: { type: 'workspace', workspace: 'bots' },
  },
  {
    id: 'layout-w3-quant',
    title: 'Workspace Preset: [W3] Quant & AI/ML Lab',
    category: 'Workspaces & Layout',
    domain: 'Layout',
    cliHint: 'preset: W3',
    keywords: ['workspace', 'w3', 'quant', 'preset'],
    action: { type: 'workspace', workspace: 'quant' },
  },
  {
    id: 'layout-w4-ops',
    title: 'Workspace Preset: [W4] Data, Infra & Ops',
    category: 'Workspaces & Layout',
    domain: 'Layout',
    cliHint: 'preset: W4',
    keywords: ['workspace', 'w4', 'ops', 'preset'],
    action: { type: 'workspace', workspace: 'ops' },
  },
  {
    id: 'layout-toggle-split',
    title: 'Toggle Split / Single Terminal Canvas',
    category: 'Workspaces & Layout',
    domain: 'Layout',
    cliHint: 'pane: split',
    keywords: ['split', 'single', 'pane', 'dock', 'resize', 'layout'],
    action: { type: 'toggle_split' },
  },
  {
    id: 'layout-reset',
    title: 'Reset Terminal Layout to Defaults',
    category: 'Workspaces & Layout',
    domain: 'Layout',
    cliHint: 'pane: reset',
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
  const entry = TAB_REGISTRY.find((t) => t.id === tab);
  return entry ? entry.workspace : 'desk';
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

// What: Persistent terminal layout loader with v1->v2 migration, schema validation, and ratio clamping.
// Does: Reads `sovereign_terminal_layout_v2` (migrating `sovereign_terminal_layout_v1` if present) and falls back to `DEFAULT_TERMINAL_LAYOUT` when invalid.
// Why: Preserves existing operator workspace preferences across the v1-to-v2 upgrade while preventing corrupted storage values from breaking pane sizes.
export function loadTerminalLayout(): TerminalLayoutState {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {
        ...DEFAULT_TERMINAL_LAYOUT,
        secondaryByWorkspace: { ...DEFAULT_SECONDARY_BY_WORKSPACE },
      };
    }
    let raw = window.localStorage.getItem(TERMINAL_LAYOUT_STORAGE_KEY);
    if (!raw) {
      const legacyRaw = window.localStorage.getItem(LEGACY_TERMINAL_LAYOUT_STORAGE_KEY);
      if (legacyRaw) {
        raw = legacyRaw;
        window.localStorage.setItem(TERMINAL_LAYOUT_STORAGE_KEY, legacyRaw);
      }
    }
    if (!raw) {
      return {
        ...DEFAULT_TERMINAL_LAYOUT,
        secondaryByWorkspace: { ...DEFAULT_SECONDARY_BY_WORKSPACE },
      };
    }
    const parsed = JSON.parse(raw) as Partial<TerminalLayoutState> | null;
    if (!parsed || typeof parsed !== 'object') {
      return {
        ...DEFAULT_TERMINAL_LAYOUT,
        secondaryByWorkspace: { ...DEFAULT_SECONDARY_BY_WORKSPACE },
      };
    }
    const workspace = VALID_WORKSPACES.has(parsed.workspace as WorkspaceId)
      ? (parsed.workspace as WorkspaceId)
      : DEFAULT_TERMINAL_LAYOUT.workspace;

    const secondaryByWorkspace: Record<WorkspaceId, TabId> = { ...DEFAULT_SECONDARY_BY_WORKSPACE };
    if (parsed.secondaryByWorkspace && typeof parsed.secondaryByWorkspace === 'object') {
      for (const wsId of VALID_WORKSPACES) {
        const candidate = parsed.secondaryByWorkspace[wsId];
        if (VALID_TABS.has(candidate as TabId)) {
          secondaryByWorkspace[wsId] = candidate as TabId;
        }
      }
    }

    const secondaryTab = VALID_TABS.has(parsed.secondaryTab as TabId)
      ? (parsed.secondaryTab as TabId)
      : secondaryByWorkspace[workspace];
    secondaryByWorkspace[workspace] = secondaryTab;

    return {
      workspace,
      splitEnabled: parsed.splitEnabled === true,
      splitRatio: clampSplitRatio(Number(parsed.splitRatio)),
      secondaryTab,
      secondaryByWorkspace,
    };
  } catch {
    return {
      ...DEFAULT_TERMINAL_LAYOUT,
      secondaryByWorkspace: { ...DEFAULT_SECONDARY_BY_WORKSPACE },
    };
  }
}

export function saveTerminalLayout(state: TerminalLayoutState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const workspace = VALID_WORKSPACES.has(state.workspace) ? state.workspace : DEFAULT_TERMINAL_LAYOUT.workspace;
    const secondaryTab = VALID_TABS.has(state.secondaryTab)
      ? state.secondaryTab
      : DEFAULT_SECONDARY_BY_WORKSPACE[workspace];
    const secondaryByWorkspace: Record<WorkspaceId, TabId> = {
      ...DEFAULT_SECONDARY_BY_WORKSPACE,
      ...(state.secondaryByWorkspace || {}),
      [workspace]: secondaryTab,
    };
    const sanitized: TerminalLayoutState = {
      workspace,
      splitEnabled: Boolean(state.splitEnabled),
      splitRatio: clampSplitRatio(state.splitRatio),
      secondaryTab,
      secondaryByWorkspace,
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
      window.localStorage.removeItem(LEGACY_TERMINAL_LAYOUT_STORAGE_KEY);
      window.localStorage.removeItem(DOCKVIEW_LAYOUT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction errors.
  }
  return {
    ...DEFAULT_TERMINAL_LAYOUT,
    secondaryByWorkspace: { ...DEFAULT_SECONDARY_BY_WORKSPACE },
  };
}
