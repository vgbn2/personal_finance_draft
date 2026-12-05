'use strict';

import type { UserSettings } from './user_settings.ts';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const { loadSettings } = require('./user_settings.ts') as {
  loadSettings: (settingsPath?: string | null) => UserSettings;
};

export interface FeatureGateOptions {
  settings?: UserSettings;
  settingsPath?: string | null;
  surface?: string;
}

export type FeatureGateResult =
  | { ok: true; settings: UserSettings; enabled: true }
  | {
    ok: false;
    enabled: false;
    settings: UserSettings;
    flag: string;
    reason: string;
    message: string;
    hint: string;
  };

export interface LayoutConfigResult {
  name: string;
  selectPageSize: number;
  multiSelectPageSize: number;
}

const FEATURE_LABELS: Record<string, string> = {
  bot_autopilot: 'Bot autopilot',
  polymarket: 'Polymarket',
  onchain_data: 'On-chain data',
  multi_agent_research: 'Multi-agent research',
  auto_rebalance: 'Auto rebalance',
  ai_agent_trading: 'AI agent trading',
  auto_backfill: 'Auto backfill',
};

function loadRuntimeSettings(settingsPath?: string | null): UserSettings {
  return loadSettings(settingsPath);
}

function isFeatureEnabled(flagName: string, settings: UserSettings = loadRuntimeSettings()): boolean {
  return settings?.feature_flags?.[flagName] === true;
}

function featureGate(flagName: string, options: FeatureGateOptions = {}): FeatureGateResult {
  const settings = options.settings || loadRuntimeSettings(options.settingsPath);
  const enabled = isFeatureEnabled(flagName, settings);
  if (enabled) {
    return { ok: true, settings, enabled: true };
  }
  const label = FEATURE_LABELS[flagName] || flagName;
  const surface = options.surface || label;
  const reason = `${label} is disabled in user settings`;
  const hint = `Enable it with: sovereign settings flags --flag ${flagName} --value true`;
  return {
    ok: false,
    enabled: false,
    settings,
    flag: flagName,
    reason,
    message: `${surface} is unavailable because ${reason.toLowerCase()}.`,
    hint,
  };
}

// layoutConfig page-size semantics (W4):
// selectPageSize / multiSelectPageSize are now treated as *caps* (maximums).
// The engine derives the effective page size from process.stdout.rows at
// prompt-invocation time: clamp(rows - chromeLines, 5, presetCap).
// On non-TTY (CI, pipe) rows is undefined and the preset value is used as-is.
// Default values are unchanged from before W4.
function layoutConfig(settings: UserSettings = loadRuntimeSettings()): LayoutConfigResult {
  const layout = settings?.layout || 'default';
  if (layout === 'compact') {
    return { name: layout, selectPageSize: 8, multiSelectPageSize: 10 };
  }
  if (layout === 'research') {
    return { name: layout, selectPageSize: 14, multiSelectPageSize: 16 };
  }
  return { name: 'default', selectPageSize: 10, multiSelectPageSize: 12 };
}

function formatTimeForSettings(date: Date | number | string = new Date(), settings: UserSettings = loadRuntimeSettings()): string {
  const timeZone = settings?.timezone || 'UTC';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone,
    }).format(new Date(date));
  } catch {
    return new Date(date).toLocaleTimeString();
  }
}

export { FEATURE_LABELS, featureGate, formatTimeForSettings, isFeatureEnabled, layoutConfig, loadRuntimeSettings };
