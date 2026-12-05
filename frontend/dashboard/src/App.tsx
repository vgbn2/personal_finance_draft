/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect } from 'react';
import type { Session } from './lib/supabase';
import { supabase } from './lib/supabase';
import { clearLocalSession, restoreVerifiedSession, verifySession } from './lib/session';
import { TopBar } from './components/layout/TopBar';
import { Sidebar } from './components/layout/Sidebar';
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
import { TabId } from './types';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    // Mock session bypass for headless viewport verification
    const isMock = typeof window !== 'undefined' && (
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

  function handleTabChange(tab: TabId) {
    setActiveTab(tab);
    setSidebarOpen(false);
  }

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

  return (
    <div className="dashboard-shell h-screen w-full flex flex-col overflow-hidden bg-[var(--bg-primary)]">
      <TopBar
        activeTab={activeTab}
        onTabChange={handleTabChange}
        session={session}
        onLogout={handleLogout}
        sidebarOpen={sidebarOpen}
        onSidebarToggle={() => setSidebarOpen((open) => !open)}
      />

      <div className="flex-1 flex overflow-hidden">
        <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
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
            {/* Eagerly mounted panel switcher.
                Renders directly imported local panel components without React.lazy/Suspense boundaries.
                Without eager imports, rapid tab switching at narrow viewports hits the 1-div Suspense fallback and collapses <main> to 1-2 DOM nodes with 0 controls. */}
            {activeTab === 'overview' && <OverviewPanel />}
            {activeTab === 'signals' && <SignalPanel />}
            {activeTab === 'market_intel' && <MarketIntelPanel />}
            {activeTab === 'backtest' && <BacktestPanel />}
            {activeTab === 'quote_health' && <QuoteHealthPanel />}
            {activeTab === 'audit_log' && <AuditLogPanel />}
            {activeTab === 'sigma_band' && <SigmaBandPanel />}
            {activeTab === 'bot' && <BotPanel />}
            {activeTab === 'infra' && <InfraPanel onNavigateToBot={() => handleTabChange('bot')} />}
            {activeTab === 'settings' && <SettingsPage session={session} />}
            {activeTab === 'telemetry' && (
              <div className="flex-1 p-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                <TelemetryPanel />
              </div>
            )}
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
