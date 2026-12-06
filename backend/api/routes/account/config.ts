import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import type { IncomingMessage } from 'node:http';

const {
  getAuthStatus,
  createSovereignSupabaseClient,
  getUserConfig,
  setUserConfig,
} = require('../../services/supabase_client.ts') as {
  getAuthStatus: (req: IncomingMessage) => Promise<{ authenticated: boolean; user?: { id: string } }>;
  createSovereignSupabaseClient: (req: IncomingMessage) => unknown;
  getUserConfig: (supabase: unknown, userId: string) => Promise<Record<string, unknown>>;
  setUserConfig: (supabase: unknown, userId: string, key: string, value: unknown) => Promise<void>;
};

export interface ConfigDefaults {
  timezone: string;
  risk_thresholds: { max_position_pct: number; max_drawdown_pct: number };
  broker_preference: { default: string };
  dashboard_layout: {
    default_tab: string;
    pinned_panels: string[];
    sidebar_collapsed: boolean;
    panel_order: string[];
    density: string;
    preset: string;
  };
  alert_preferences: { email: boolean; push: boolean };
  default_params: {
    position_size_usdc: number;
    stop_loss_pct: number;
    take_profit_pct: number;
    min_edge_threshold: number;
    max_positions: number;
    order_timeout_seconds: number;
    polling_interval_seconds: number;
  };
  feature_flags: {
    bot_autopilot: boolean;
    polymarket: boolean;
    onchain_data: boolean;
    multi_agent_research: boolean;
    auto_rebalance: boolean;
  };
}

const CONFIG_DEFAULTS: ConfigDefaults = {
  timezone: 'UTC',
  risk_thresholds: { max_position_pct: 0.15, max_drawdown_pct: 0.30 },
  broker_preference: { default: 'alpaca' },
  dashboard_layout: {
    default_tab: 'overview',
    pinned_panels: [],
    sidebar_collapsed: false,
    panel_order: ['overview', 'signals', 'market_intel', 'backtest', 'bot'],
    density: 'comfortable',
    preset: 'default',
  },
  alert_preferences: { email: true, push: false },
  default_params: {
    position_size_usdc: 100,
    stop_loss_pct: 0.05,
    take_profit_pct: 0.10,
    min_edge_threshold: 0.05,
    max_positions: 10,
    order_timeout_seconds: 30,
    polling_interval_seconds: 60,
  },
  feature_flags: {
    bot_autopilot: true,
    polymarket: true,
    onchain_data: true,
    multi_agent_research: true,
    auto_rebalance: true,
  },
};

const CONFIG_KEYS = new Set<string>(Object.keys(CONFIG_DEFAULTS));

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function matchesConfigShape(value: unknown, template: unknown): boolean {
  if (Array.isArray(template)) {
    return Array.isArray(value) && value.every((entry): entry is string => typeof entry === 'string' && entry.length > 0);
  }
  if (isPlainObject(template)) {
    if (!isPlainObject(value)) return false;
    const keys = Object.keys(template);
    return Object.keys(value).length === keys.length
      && keys.every((key) => Object.hasOwn(value, key) && matchesConfigShape(value[key], template[key]));
  }
  if (typeof template === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === typeof template;
}

function isValidConfigValue(key: string, value: unknown): boolean {
  if (!CONFIG_KEYS.has(key)) return false;
  const template = (CONFIG_DEFAULTS as unknown as Record<string, unknown>)[key];
  if (!matchesConfigShape(value, template)) return false;
  if (key === 'timezone') {
    if (typeof value !== 'string' || !value || value.length > 64) return false;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
    } catch {
      return false;
    }
  }
  return true;
}

interface ConfigPayload {
  ok?: boolean;
  error?: string;
  config?: Record<string, unknown>;
}

const __routeExport = {
  path: '/api/config',
  status: (payload: ConfigPayload): number => {
    if (payload.ok) return 200;
    if (payload.error === 'auth_required') return 401;
    if (payload.error === 'invalid_json' || payload.error === 'key_required' || payload.error === 'invalid_config') return 400;
    return 500;
  },
  handle: async (query: Record<string, unknown>, { req }: { req: IncomingMessage }): Promise<ConfigPayload> => {
    const auth = await getAuthStatus(req);
    if (!auth.authenticated || !auth.user) {
      return { ok: false, error: 'auth_required' };
    }

    const supabase = createSovereignSupabaseClient(req);

    if (req.method === 'POST') {
      const { key, value } = query;
      if (!key || typeof key !== 'string' || key.length > 64 || !/^[a-z_]+$/.test(key) || !CONFIG_KEYS.has(key)) {
        return { ok: false, error: 'key_required' };
      }
      if (!isValidConfigValue(key, value)) return { ok: false, error: 'invalid_config' };
      await setUserConfig(supabase, auth.user.id, key, value);
      return { ok: true };
    }

    const stored = await getUserConfig(supabase, auth.user.id);
    const config = { ...CONFIG_DEFAULTS, ...stored };
    return { ok: true, config };
  },
};


const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export { CONFIG_DEFAULTS, isValidConfigValue };
export default __routeExport;
