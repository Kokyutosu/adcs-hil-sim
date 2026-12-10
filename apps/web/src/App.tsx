import { useEffect, useState } from 'react';
import { apiGet } from './api';
import MonitoringPage from './pages/MonitoringPage';
import OrchestratorPage from './pages/OrchestratorPage';

/** Identifiers of the two sections in the top navigation. */
type TabId = 'stand-control' | 'monitoring';

/** Result of the periodic backend health check. */
type BackendStatus = 'checking' | 'online' | 'offline';

/** Response body of GET /api/health. */
interface HealthResponse {
  status: string;
  time: string;
}

/** Interval between backend health checks in milliseconds. */
const HEALTH_CHECK_INTERVAL_MS = 5000;

const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'stand-control', label: 'Stand Control' },
  { id: 'monitoring', label: 'Monitoring' },
];

/** Text and color of the backend status indicator for every state. */
const BACKEND_STATUS: Record<BackendStatus, { dotClass: string; textClass: string; label: string }> = {
  checking: { dotClass: 'bg-slate-500', textClass: 'text-slate-400', label: 'Checking backend' },
  online: { dotClass: 'bg-emerald-500', textClass: 'text-emerald-400', label: 'Backend online' },
  offline: { dotClass: 'bg-red-500', textClass: 'text-red-400', label: 'Backend offline' },
};

/**
 * Root component of the web interface: top navigation with two sections,
 * a backend status indicator and the active page.
 */
export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('stand-control');
  const [backendStatus, setBackendStatus] = useState<BackendStatus>('checking');

  useEffect(() => {
    let cancelled = false;

    const checkBackend = async (): Promise<void> => {
      try {
        await apiGet<HealthResponse>('/api/health');
        if (!cancelled) {
          setBackendStatus('online');
        }
      } catch {
        if (!cancelled) {
          setBackendStatus('offline');
        }
      }
    };

    void checkBackend();
    const timer = window.setInterval(() => {
      void checkBackend();
    }, HEALTH_CHECK_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const status = BACKEND_STATUS[backendStatus];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200">
      <header className="border-b border-slate-800 bg-slate-900">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-6 px-6">
          <div className="flex h-full items-center gap-8">
            <span className="text-sm font-semibold tracking-wide text-slate-100">ADCS HIL Simulation</span>
            <nav aria-label="Sections" className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 p-1">
              {TABS.map((tab) => {
                const isActive = tab.id === activeTab;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={[
                      'rounded px-3 py-1.5 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-slate-800 text-cyan-300'
                        : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200',
                    ].join(' ')}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex items-center gap-2" role="status" aria-live="polite">
            <span className={`h-2 w-2 rounded-full ${status.dotClass}`} />
            <span className={`text-xs ${status.textClass}`}>{status.label}</span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        {/* Both pages stay mounted so the live chart history of the Monitoring page survives tab switches. */}
        <div className={activeTab === 'stand-control' ? undefined : 'hidden'}>
          <OrchestratorPage />
        </div>
        <div className={activeTab === 'monitoring' ? undefined : 'hidden'}>
          <MonitoringPage />
        </div>
      </main>
    </div>
  );
}
