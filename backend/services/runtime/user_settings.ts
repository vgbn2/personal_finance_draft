'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const { DEFAULT_USER_SETTINGS } = require('./paths.ts') as { DEFAULT_USER_SETTINGS: string };
const { writeJson } = require('../../research/contracts/analysis/validation.ts') as { writeJson: (target: string, data: unknown) => void };

export interface UserSettings {
  timezone: string;
  layout: string;
  favorite_symbols: string[];
  trading: {
    position_size: number;
    max_drawdown: number;
    stop_loss: number;
    take_profit: number;
    min_edge: number;
    max_positions: number;
    polling_interval: number;
    bot_interval_min: number;
    backfill_interval_min: number;
    [key: string]: unknown;
  };
  feature_flags: Record<string, boolean>;
  alerts: {
    email: boolean;
    push: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

const VALID_TIMEZONES = new Set([
  'UTC', 'America/New_York', 'America/Chicago', 'America/Los_Angeles',
  'Europe/London', 'Europe/Berlin', 'Asia/Tokyo', 'Asia/Singapore',
  'Asia/Ho_Chi_Minh', 'Australia/Sydney',
]);

// 'legacy' boots the dashboard into the pre-chat grid-only manifest TUI (no
// chat bar, Tab is a no-op) instead of the chat-first default -- a layout
// choice, same as 'compact'/'research', not a separate on/off flag.
const VALID_LAYOUTS = new Set(['default', 'compact', 'research', 'legacy']);

const VALID_FLAGS = new Set([
  'bot_autopilot', 'polymarket', 'onchain_data', 'multi_agent_research', 'auto_rebalance',
  'ai_agent_trading', 'auto_backfill',
]);

const DEFAULTS: UserSettings = {
  timezone: 'UTC',
  layout: 'default',
  favorite_symbols: ['AAPL', 'MSFT', 'SPY', 'BTCUSDT', 'ETHUSDT'],
  trading: {
    position_size: 100,
    max_drawdown: 0.30,
    stop_loss: 0.05,
    take_profit: 0.10,
    min_edge: 0.05,
    max_positions: 10,
    polling_interval: 60,
    bot_interval_min: 1,
    backfill_interval_min: 1440,
  },
  feature_flags: {
    bot_autopilot: true,
    polymarket: true,
    onchain_data: true,
    multi_agent_research: true,
    auto_rebalance: true,
    ai_agent_trading: true,
    auto_backfill: true,
  },
  alerts: { email: true, push: false },
};

function cloneDefaultSettings(): UserSettings {
  return {
    ...DEFAULTS,
    favorite_symbols: [...DEFAULTS.favorite_symbols],
    trading: { ...DEFAULTS.trading },
    feature_flags: { ...DEFAULTS.feature_flags },
    alerts: { ...DEFAULTS.alerts },
  };
}

function resolveSettingsPath(override?: string | null): string {
  return override || process.env.SOVEREIGN_USER_SETTINGS_PATH || DEFAULT_USER_SETTINGS;
}

function safeReadJson(filePath: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function normalizeFavoriteSymbols(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : String(value || '')
      .split(',')
      .map((entry) => entry.trim());

  const seen = new Set<string>();
  return values
    .map((entry) => String(entry || '').trim().toUpperCase())
    .filter((entry) => {
      if (!entry || seen.has(entry)) return false;
      seen.add(entry);
      return true;
    });
}

function loadSettings(settingsPath?: string | null): UserSettings {
  const stored = safeReadJson(resolveSettingsPath(settingsPath));
  if (!stored || typeof stored !== 'object') return cloneDefaultSettings();
  return {
    timezone: (typeof stored.timezone === 'string' && stored.timezone) ? stored.timezone : DEFAULTS.timezone,
    layout: (typeof stored.layout === 'string' && stored.layout) ? stored.layout : DEFAULTS.layout,
    favorite_symbols: normalizeFavoriteSymbols(stored.favorite_symbols ?? DEFAULTS.favorite_symbols),
    trading: { ...DEFAULTS.trading, ...((stored.trading as Record<string, unknown>) || {}) },
    feature_flags: { ...DEFAULTS.feature_flags, ...((stored.feature_flags as Record<string, boolean>) || {}) },
    alerts: { ...DEFAULTS.alerts, ...((stored.alerts as Record<string, unknown>) || {}) },
  };
}

function persistSettings(settings: UserSettings, settingsPath?: string | null): void {
  const target = resolveSettingsPath(settingsPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeJson(target, settings);
}

export { DEFAULTS, DEFAULT_USER_SETTINGS, VALID_FLAGS, VALID_LAYOUTS, VALID_TIMEZONES, cloneDefaultSettings, loadSettings, persistSettings, resolveSettingsPath, normalizeFavoriteSymbols };
