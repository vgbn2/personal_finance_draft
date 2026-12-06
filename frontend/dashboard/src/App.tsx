/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useCallback } from 'react';
import type { Session } from './lib/supabase';
import { supabase } from './lib/supabase';
import { canUseMockSession, clearLocalSession, restoreVerifiedSession, verifySession } from './lib/session';
import { TopBar } from './components/layout/TopBar';
import { SafetyBanner } from './components/layout/SafetyBanner';
import { Sidebar } from './components/layout/Sidebar';
import { CommandPalette } from './components/layout/CommandPalette';
import { SplitWorkspace } from './components/layout/SplitWorkspace';
import { StatusFooter } from './components/layout/StatusFooter';
import { OverviewPanel } from './components/panels/OverviewPanel';
import { SignalPanel } from './components/panels/SignalPanel';
import TelemetryPanel from './components/panels/TelemetryPanel';
import { MarketIntelPanel } from './components/panels/MarketIntelPanel';
import { BacktestPanel } from './components/panels/BacktestPanel';
import { QuoteHealthPanel } from './components/panels/QuoteHealthPanel';
import { AuditLogPanel } from './components/panels/AuditLogPanel';
import { SigmaBandPanel } from './components/panels/SigmaBandPanel';
import { BotPanel } from './components/panels/BotPanel';
import SettingsPage from './pages/SettingsPage';
import { InfraPanel } from './components/panels/InfraPanel';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import LoginPage from './pages/LoginPage';
import type { TabId } from './types';
import {
  getWorkspacePreset,
  loadTerminalLayout,
  MARKET_SCOPES,
  marketScopeForTab,
  resetTerminalLayout,
  saveTerminalLayout,
  workspaceForTab,
  type MarketScope,
  type TerminalCommand,
  type TerminalLayoutState,
  type WorkspaceId,
} from './lib/terminal_workspace';
import { useExecutionMode, useFooterTelemetry } from './lib/use_runtime_safety';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [layout, setLayout] = useState<TerminalLayoutState>(() => loadTerminalLayout());
  // Initial activeTab derived from persisted workspace preset so workspace pill and active panel never disagree after reload.
  // Synchronizes startup panel selection with `sovereign_terminal_layout_v1.workspace` on mount.
  // Without deriving from `layout.workspace`, reloading with `{ workspace: 'ops' }` highlights [W4] Ops while rendering Overview.
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const initial = loadTerminalLayout();
    return getWorkspacePreset(initial.workspace).primaryTab;
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );

  const executionMode = useExecutionMode();
  const footerTelemetry = useFooterTelemetry();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    // Gate mock-session bypass behind loopback + dev/WebDriver boundary so production non-loopback browsers never honor test flags.
    // Prevents localStorage/DOM mock-session flags from bypassing Supabase/operator auth in deployed production bundles.
    // Without this guard, an attacker or misconfigured browser on a non-loopback host could inject a mock session.
    const allowMockSession = typeof window !== 'undefined' && canUseMockSession(
      window.location.hostname,
      Boolean(import.meta.env.DEV),
      typeof navigator !== 'undefined' && navigator.webdriver === true,
    );
    const isMock = allowMockSession && (
      window.localStorage.getItem('sovereign_test_mock_session') === 'true'
      || (window as any).__SOVEREIGN_MOCK_SESSION__ === true
      || document.documentElement.hasAttribute('data-test-mock-session')
    );
    if (isMock) {
      setSession({
        access_token: 'mock-test-token',
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: 'mock-refresh-token',
        user: {
          id: 'mock-test-user-id',
          app_metadata: {},
          user_metadata: {},
          aud: 'authenticated',
          created_at: new Date().toISOString(),
          email: 'tester@sovereign.local',
        },
      } as Session);
      setLoading(false);
      return;
    }

    // Auto-authenticate loopback interface as operator for local development without external auth provider
    const isLocalMode = typeof window !== 'undefined' && (
      window.location.hostname === 'localhost'
      || window.location.hostname === '127.0.0.1'
      || window.location.hostname === '[::1]'
      || window.localStorage.getItem('sovereign_auth_mode') === 'local'
      || !supabase
    );
    if (isLocalMode && (typeof window === 'undefined' || window.localStorage.getItem('sovereign_explicit_logout') !== 'true')) {
      setSession({
        access_token: 'local-operator-token',
        token_type: 'bearer',
        expires_in: 86400 * 365,
        refresh_token: 'local-operator-refresh-token',
        user: {
          id: 'local-operator',
          app_metadata: { sovereign_role: 'operator' },
          user_metadata: { full_name: 'Local Operator' },
          aud: 'authenticated',
          created_at: new Date().toISOString(),
          email: 'operator@local',
        },
      } as Session);
      setLoading(false);
      return;
    }

    if (!supabase) {
      setLoading(false);
      return;
    }
    const client = supabase;
    let active = true;
    let revision = 0;

    const applyVerifiedSession = async (candidate: Session | null) => {
      const currentRevision = ++revision;
      const result = await verifySession(client.auth, candidate);
      if (active && currentRevision === revision) {
        setSession(result.session);
        setLoading(false);
      }
    };

    const { data: { subscription } } = client.auth.onAuthStateChange((_e: unknown, nextSession: Session | null) => {
      void applyVerifiedSession(nextSession);
    });
    const restoreRevision = ++revision;
    void restoreVerifiedSession(client.auth).then((result) => {
      if (active && restoreRevision === revision) {
        setSession(result.session);
        setLoading(false);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  // Global keyboard shortcut listener for the `Ctrl+K` / `Cmd+K` command palette.
  // Intercepts `mod+k` at window level to toggle the modal palette cleanly from any panel or focus target.
  // Without this top-level listener, browser focus inside panels or tables would trigger browser address-bar search instead of terminal navigation.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const updateLayout = useCallback((updater: (prev: TerminalLayoutState) => TerminalLayoutState) => {
    setLayout((prev) => {
      const next = updater(prev);
      saveTerminalLayout(next);
      return next;
    });
  }, []);

  async function handleLogout() {
    if (typeof window !== 'undefined' && (window as any).__SOVEREIGN_MOCK_SESSION__) {
      (window as any).__SOVEREIGN_MOCK_SESSION__ = false;
      window.localStorage.removeItem('sovereign_test_mock_session');
      document.documentElement.removeAttribute('data-test-mock-session');
      setSession(null);
      return true;
    }
    if (typeof window !== 'undefined' && session?.user?.id === 'local-operator') {
      window.localStorage.removeItem('sovereign_auth_mode');
      window.localStorage.setItem('sovereign_explicit_logout', 'true');
      setSession(null);
      return true;
    }
    if (!supabase) {
      setSession(null);
      return true;
    }
    const cleared = await clearLocalSession(supabase.auth);
    if (cleared) setSession(null);
    return cleared;
  }

  function handleEnterLocalMode() {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('sovereign_auth_mode', 'local');
      window.localStorage.removeItem('sovereign_explicit_logout');
    }
    setSession({
      access_token: 'local-operator-token',
      token_type: 'bearer',
      expires_in: 86400 * 365,
      refresh_token: 'local-operator-refresh-token',
      user: {
        id: 'local-operator',
        app_metadata: { sovereign_role: 'operator' },
        user_metadata: { full_name: 'Local Operator' },
        aud: 'authenticated',
        created_at: new Date().toISOString(),
        email: 'operator@local',
      },
    } as Session);
    setLoading(false);
  }

  // In-session tab navigation synchronized with workspace pill and per-workspace dock without clobbering startup workspace presets on casual tab sweeps.
  // Updates activeTab, highlighted workspace pill, and active workspace dock in state; explicit workspace presets and Ctrl+K navigation persist startup workspace to localStorage.
  // Without separating transient tab peeks from explicit workspace preset persistence, sweeping all 11 tabs would hijack subsequent reloads onto Ops/Quote Health.
  const handleTabChange = useCallback((tab: TabId) => {
    setActiveTab(tab);
    setSidebarOpen(false);
    const nextWs = workspaceForTab(tab);
    setLayout((prev) => {
      if (prev.workspace === nextWs) return prev;
      return {
        ...prev,
        workspace: nextWs,
        secondaryTab: prev.secondaryByWorkspace[nextWs] ?? getWorkspacePreset(nextWs).defaultSecondaryTab,
      };
    });
  }, []);

  const handleWorkspaceChange = useCallback((workspace: WorkspaceId) => {
    const preset = getWorkspacePreset(workspace);
    setActiveTab(preset.primaryTab);
    setSidebarOpen(false);
    updateLayout((prev) => ({
      ...prev,
      workspace,
      secondaryTab: prev.secondaryByWorkspace[workspace] ?? preset.defaultSecondaryTab,
    }));
  }, [updateLayout]);

  const handleMarketScopeChange = useCallback((marketScope: MarketScope) => {
    const spec = MARKET_SCOPES.find((s) => s.id === marketScope);
    if (!spec) return;
    setActiveTab(spec.primaryTab);
    setSidebarOpen(false);
    const nextWs = workspaceForTab(spec.primaryTab);
    updateLayout((prev) => ({
      ...prev,
      workspace: nextWs,
      secondaryTab: prev.secondaryByWorkspace[nextWs] ?? getWorkspacePreset(nextWs).defaultSecondaryTab,
    }));
  }, [updateLayout]);

  const handleSecondaryTabChange = useCallback((secondaryTab: TabId) => {
    updateLayout((prev) => ({
      ...prev,
      secondaryTab,
      secondaryByWorkspace: {
        ...prev.secondaryByWorkspace,
        [prev.workspace]: secondaryTab,
      },
    }));
  }, [updateLayout]);

  const handleToggleSplit = useCallback(() => {
    updateLayout((prev) => ({ ...prev, splitEnabled: !prev.splitEnabled }));
  }, [updateLayout]);

  const handleResetLayout = useCallback(() => {
    const defaults = resetTerminalLayout();
    setLayout(defaults);
    setActiveTab(getWorkspacePreset(defaults.workspace).primaryTab);
    setSidebarOpen(false);
  }, []);

  const handleCommandSelect = useCallback((command: TerminalCommand) => {
    const { action } = command;
    if (action.type === 'navigate') {
      setActiveTab(action.tab);
      setSidebarOpen(false);
      const nextWs = action.workspace ?? workspaceForTab(action.tab);
      updateLayout((prev) => ({
        ...prev,
        workspace: nextWs,
        secondaryTab: prev.secondaryByWorkspace[nextWs] ?? getWorkspacePreset(nextWs).defaultSecondaryTab,
      }));
      return;
    }
    if (action.type === 'workspace') {
      handleWorkspaceChange(action.workspace);
      return;
    }
    if (action.type === 'toggle_split') {
      handleToggleSplit();
      return;
    }
    if (action.type === 'reset_layout') {
      handleResetLayout();
    }
  }, [handleResetLayout, handleToggleSplit, handleWorkspaceChange, updateLayout]);

  const renderPanel = useCallback((tab: TabId) => {
    // Eagerly mounted panel switcher.
    // Renders directly imported local panel components without React.lazy/Suspense boundaries.
    // Without eager imports, rapid tab switching at narrow viewports hits the 1-div Suspense fallback and collapses <main> to 1-2 DOM nodes with 0 controls.
    switch (tab) {
      case 'overview':
        return <OverviewPanel />;
      case 'signals':
        return <SignalPanel />;
      case 'market_intel':
        return <MarketIntelPanel />;
      case 'backtest':
        return <BacktestPanel />;
      case 'quote_health':
        return <QuoteHealthPanel />;
      case 'audit_log':
        return <AuditLogPanel />;
      case 'sigma_band':
        return <SigmaBandPanel />;
      case 'bot':
        return <BotPanel />;
      case 'infra':
        return <InfraPanel onNavigateToBot={() => handleTabChange('bot')} />;
      case 'settings':
        return <SettingsPage session={session!} />;
      case 'telemetry':
        return (
          <div className="flex-1 p-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <TelemetryPanel />
          </div>
        );
      default:
        return <OverviewPanel />;
    }
  }, [handleTabChange, session]);

  if (loading) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-[var(--bg-primary)]">
        <div className="text-[var(--text-muted)] font-mono text-sm animate-pulse">Initializing...</div>
      </div>
    );
  }

  if (!session) {
    return <LoginPage onEnterLocalMode={handleEnterLocalMode} />;
  }

  const showSplit = layout.splitEnabled && isDesktop;
  const activeMarketScope = marketScopeForTab(activeTab);

  return (
    <div className="dashboard-shell h-screen w-full flex flex-col overflow-hidden bg-[var(--bg-primary)]">
      <TopBar
        activeTab={activeTab}
        activeWorkspace={layout.workspace}
        executionMode={executionMode}
        splitEnabled={layout.splitEnabled}
        onTabChange={handleTabChange}
        onWorkspaceChange={handleWorkspaceChange}
        onToggleSplit={handleToggleSplit}
        onResetLayout={handleResetLayout}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        session={session}
        onLogout={handleLogout}
        sidebarOpen={sidebarOpen}
        onSidebarToggle={() => setSidebarOpen((open) => !open)}
      />

      <SafetyBanner
        executionMode={executionMode}
        killSwitch={footerTelemetry.killSwitch}
        onJumpToSafety={() => handleTabChange(activeTab === 'bot' ? 'infra' : 'bot')}
      />

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <Sidebar
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          activeWorkspace={layout.workspace}
          onWorkspaceChange={handleWorkspaceChange}
          onOpenSettings={() => handleTabChange('settings')}
        />
        {sidebarOpen && (
          <button
            type="button"
            className="dashboard-sidebar-overlay"
            aria-label="Close research controls"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <main className="dashboard-main flex-1 relative overflow-hidden flex flex-col bg-[var(--bg-primary)]">
          <ErrorBoundary>
            <SplitWorkspace
              activeTab={activeTab}
              activeWorkspace={layout.workspace}
              showSplit={showSplit}
              splitRatio={layout.splitRatio}
              secondaryTab={layout.secondaryTab}
              marketScope={activeMarketScope}
              onMarketScopeChange={handleMarketScopeChange}
              onSplitRatioCommit={(splitRatio) => updateLayout((prev) => ({ ...prev, splitRatio }))}
              onSecondaryTabChange={handleSecondaryTabChange}
              onCloseSplit={() => updateLayout((prev) => ({ ...prev, splitEnabled: false }))}
              renderPanel={renderPanel}
            />
          </ErrorBoundary>
        </main>
      </div>

      <StatusFooter
        workspace={layout.workspace}
        showSplit={showSplit}
        marketScope={activeMarketScope}
        onJumpToSafety={() => handleTabChange(activeTab === 'bot' ? 'infra' : 'bot')}
        telemetry={footerTelemetry}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onSelect={handleCommandSelect}
      />
    </div>
  );
}
