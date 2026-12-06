import React, { useEffect, useState } from 'react';
import {
  Columns2,
  Command,
  Lock,
  LogOut,
  Menu,
  RotateCcw,
  Square,
  Unlock,
  User,
  X,
} from 'lucide-react';
import type { Session } from '../../lib/supabase';
import type { TabId } from '../../types';
import { cn } from '../../lib/utils';
import { subscribeToOrders } from '../../lib/supabase';
import {
  TAB_REGISTRY,
  WORKSPACES,
  type WorkspaceId,
} from '../../lib/terminal_workspace';
import type { ExecutionMode } from '../../lib/use_runtime_safety';

interface TopBarProps {
  activeTab: TabId;
  activeWorkspace: WorkspaceId;
  executionMode: ExecutionMode;
  splitEnabled: boolean;
  onTabChange: (tab: TabId) => void;
  onWorkspaceChange: (workspace: WorkspaceId) => void;
  onToggleSplit: () => void;
  onResetLayout: () => void;
  onOpenCommandPalette: () => void;
  session: Session | null;
  onLogout: () => Promise<boolean>;
  sidebarOpen: boolean;
  onSidebarToggle: () => void;
}

// Fail-closed execution-mode badge driven by shared `useExecutionMode()` state.
// Displays LIVE (red), PAPER (amber), or MODE: UNKNOWN (muted amber) when `/api/client/status` is unreachable or lacks `runtime_policy.value.can_execute`.
// Without an explicit UNKNOWN state, fetch failures falsely reassure operators that PAPER mode is confirmed.
function ModeBadge({ mode }: { mode: ExecutionMode }) {
  const label = mode === 'live' ? 'LIVE' : mode === 'paper' ? 'PAPER' : 'MODE: UNKNOWN';
  const style = mode === 'live'
    ? 'border-[var(--color-brand-red)] text-[var(--color-brand-red)] bg-[var(--color-brand-red)]/10'
    : mode === 'paper'
      ? 'border-[var(--color-brand-amber)] text-[var(--color-brand-amber)] bg-[var(--color-brand-amber)]/10'
      : 'border-[var(--color-brand-amber)]/60 text-[var(--text-muted)] bg-[var(--bg-tertiary)]';
  return (
    <span
      data-mode-badge={mode.toUpperCase()}
      className={cn('font-mono text-[10px] font-bold tracking-widest px-1.5 py-0.5 border shrink-0', style)}
    >
      {label}
    </span>
  );
}

function RiskGuardBadge() {
  const [isBreached, setIsBreached] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribeToOrders((payload) => {
      if (payload.new?.status === 'risk_rejected') {
        setIsBreached(true);
      }
    });
    return () => unsubscribe();
  }, []);

  return (
    <div
      className={cn(
        'hidden xl:flex items-center gap-1.5 border rounded-none px-2 py-0.5 min-h-[28px] transition-colors shrink-0',
        isBreached
          ? 'bg-red-950/30 border-red-500/60 text-red-400'
          : 'bg-slate-800/50 border-slate-700 text-[var(--text-muted)]',
      )}
    >
      {isBreached ? <Lock className="w-3 h-3 animate-pulse" /> : <Unlock className="w-3 h-3" />}
      <span className="font-mono text-[9px] font-bold tracking-widest uppercase">
        {isBreached ? 'RISK REJECT' : 'RISK GUARD'}
      </span>
    </div>
  );
}

export function TopBar({
  activeTab,
  activeWorkspace,
  executionMode,
  splitEnabled,
  onTabChange,
  onWorkspaceChange,
  onToggleSplit,
  onResetLayout,
  onOpenCommandPalette,
  session,
  onLogout,
  sidebarOpen,
  onSidebarToggle,
}: TopBarProps) {
  const userEmail = session?.user?.email ?? null;
  const [logoutFailed, setLogoutFailed] = useState(false);

  async function handleLogout() {
    setLogoutFailed(!(await onLogout()));
  }

  return (
    <header className="dashboard-topbar bg-[var(--bg-secondary)] border-b border-[var(--border-subtle)] flex flex-col z-[1000] sticky top-0 shrink-0 w-full">
      {/* Row 1: Brand, Workspace Presets, Command/Layout Controls, Execution Mode & Auth */}
      <div className="dashboard-topbar-row1 min-h-[40px] px-2.5 py-1 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="dashboard-brand flex items-center gap-2 font-mono font-bold text-xs sm:text-sm uppercase tracking-wider text-[var(--text-main)] whitespace-nowrap shrink-0">
            <button
              type="button"
              className="dashboard-sidebar-toggle focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
              aria-controls="dashboard-sidebar"
              aria-expanded={sidebarOpen}
              aria-label={sidebarOpen ? 'Close research controls' : 'Open research controls'}
              onClick={onSidebarToggle}
            >
              {sidebarOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
            <h1 className="m-0 text-inherit font-inherit leading-none">
              Sovereign <em className="not-italic text-[var(--color-brand-cyan)] font-normal hidden sm:inline">Research OS</em>
            </h1>
          </div>

          {/* 4 TUI-aligned Workspace Preset Pills */}
          <div
            role="group"
            aria-label="Terminal workspaces"
            className="hidden lg:flex items-center gap-1 pl-2 border-l border-[var(--border-subtle)] shrink-0"
          >
            {WORKSPACES.map((ws) => {
              const selected = activeWorkspace === ws.id;
              return (
                <button
                  key={ws.id}
                  type="button"
                  aria-pressed={selected}
                  data-workspace-preset={ws.id}
                  onClick={() => onWorkspaceChange(ws.id)}
                  title={ws.description}
                  className={cn(
                    'min-h-[28px] px-2 font-mono text-[11px] uppercase tracking-wider border transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
                    selected
                      ? 'border-[var(--color-brand-cyan)] text-[var(--color-brand-cyan)] bg-[var(--color-brand-cyan)]/10 font-bold'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]',
                  )}
                >
                  <span className="text-[var(--text-faint)] mr-1">[{ws.code}]</span>
                  {ws.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Global Terminal Controls & Auth */}
        <div className="dashboard-actions flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            data-command-palette-trigger="true"
            aria-label="Open command palette"
            title="Command Palette (Ctrl+K / Cmd+K)"
            className="min-h-[28px] px-2 inline-flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-tertiary)] text-[11px] font-mono text-[var(--text-main)] hover:border-[var(--color-brand-cyan)] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
          >
            <Command className="w-3 h-3 text-[var(--color-brand-cyan)]" />
            <span>Ctrl K</span>
          </button>

          <button
            type="button"
            onClick={onToggleSplit}
            aria-pressed={splitEnabled}
            data-split-toggle="true"
            title={splitEnabled ? 'Switch to single-pane layout' : 'Split into 2 resizable panes'}
            className={cn(
              'hidden lg:inline-flex min-h-[28px] px-2 items-center gap-1 border text-[11px] font-mono uppercase tracking-wider transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
              splitEnabled
                ? 'border-[var(--color-brand-cyan)] text-[var(--color-brand-cyan)] bg-[var(--color-brand-cyan)]/10'
                : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]',
            )}
          >
            {splitEnabled ? <Columns2 className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
            <span>{splitEnabled ? 'Split' : 'Single'}</span>
          </button>

          <button
            type="button"
            onClick={onResetLayout}
            data-reset-layout="true"
            aria-label="Reset terminal layout"
            title="Reset workspace, split ratio, and docks to defaults"
            className="hidden lg:inline-flex min-h-[28px] px-2 items-center gap-1 border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
          >
            <RotateCcw className="w-3 h-3" />
            <span className="hidden 2xl:inline">Reset</span>
          </button>

          <RiskGuardBadge />
          <ModeBadge mode={executionMode} />

          <div className="flex items-center gap-1.5 pl-1.5 border-l border-[var(--border-subtle)] text-[var(--text-muted)]">
            <div className="hidden sm:flex w-7 h-7 rounded-none bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] items-center justify-center">
              <User className="w-3.5 h-3.5" />
            </div>
            {session?.user?.id === 'local-operator' ? (
              <span className="hidden 2xl:inline-flex items-center gap-1 px-1.5 py-0.5 border border-[var(--color-brand-cyan)]/40 bg-[var(--color-brand-cyan)]/10 text-[var(--color-brand-cyan)] text-[10px] font-mono font-bold tracking-wider uppercase">
                Local
              </span>
            ) : (
              <span className="text-xs font-mono hidden 2xl:inline max-w-[110px] truncate">
                {userEmail ?? 'Guest'}
              </span>
            )}
            {session && (
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Exit session"
                title={logoutFailed ? 'Sign out failed; session is still active' : 'Exit session'}
                className="min-h-[28px] min-w-[28px] flex items-center justify-center border border-transparent text-[var(--text-muted)] hover:text-red-400 hover:border-red-500/40 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: All 11 Dashboard View Tabs from single TAB_REGISTRY with 1px workspace separators */}
      <div className="px-2 bg-[var(--bg-primary)]/40 flex items-center min-w-0 w-full">
        <nav
          aria-label="Dashboard views"
          className="dashboard-tabs flex items-center min-w-0 overflow-x-auto w-full"
        >
          {TAB_REGISTRY.map((tab, idx) => {
            const isActive = activeTab === tab.id;
            const prev = idx > 0 ? TAB_REGISTRY[idx - 1] : null;
            const showSeparator = Boolean(prev && prev.workspace !== tab.workspace);
            return (
              <React.Fragment key={tab.id}>
                {showSeparator && (
                  <span
                    aria-hidden="true"
                    className="h-4 w-px bg-[var(--border-focus)] mx-1 shrink-0"
                  />
                )}
                <button
                  type="button"
                  onClick={() => onTabChange(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'dashboard-tab min-h-[32px] h-8 px-2.5 flex items-center gap-1.5 text-xs font-medium transition-colors border-b-2 shrink-0 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
                    isActive
                      ? 'border-[var(--color-brand-cyan)] text-[var(--color-brand-cyan)] bg-[var(--bg-tertiary)]/60'
                      : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]/40',
                  )}
                >
                  <span className="font-mono text-[11px] text-[var(--text-faint)]">[{tab.number}]</span>
                  <span>{tab.label}</span>
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
