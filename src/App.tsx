import {useCallback, useEffect, useRef, useState} from 'react';
import type {ComponentType} from 'react';
import {
  Activity,
  CloudUpload,
  Cpu,
  Database,
  LayoutDashboard,
  ListOrdered,
  Menu,
  Radio,
  RefreshCw,
  ScrollText,
  Server,
  Settings,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';
import {AttendanceEventsView} from './components/AttendanceEventsView';
import {CloudSyncView} from './components/CloudSyncView';
import {CommandsView} from './components/CommandsView';
import {CommunicationLogsView} from './components/CommunicationLogsView';
import {DataExplorerView} from './components/DataExplorerView';
import {DevicesView} from './components/DevicesView';
import {LiveMonitorView} from './components/LiveMonitorView';
import {OverviewView} from './components/OverviewView';
import {ServiceStatusView} from './components/ServiceStatusView';
import {SettingsView} from './components/SettingsView';
import {VirtualDevicesView} from './components/VirtualDevicesView';
import {apiRequest, ApiError, getAdminToken, setAdminToken} from './lib/api';
import type {DeviceItem, NavSection, OverviewResponse} from './types/gateway';

interface NavDefinition {
  id: NavSection;
  label: string;
  description: string;
  icon: ComponentType<{className?: string}>;
}

const NAV_ITEMS: NavDefinition[] = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Operational health, device counts, and event pipeline status',
    icon: LayoutDashboard,
  },
  {
    id: 'devices',
    label: 'Devices',
    description: 'Registered biometric terminals, protocols, and status controls',
    icon: Cpu,
  },
  {
    id: 'virtual',
    label: 'Virtual Devices',
    description: 'Simulated eSSL K30 Pro terminal testing end-to-end gateway and Ping flows',
    icon: Smartphone,
  },
  {
    id: 'live',
    label: 'Live Monitor',
    description: 'Real-time incoming device requests and redacted payload inspection',
    icon: Radio,
  },
  {
    id: 'events',
    label: 'Attendance Events',
    description: 'Persisted attendance records, parsing status, and delivery retries',
    icon: ListOrdered,
  },
  {
    id: 'logs',
    label: 'Communication Logs',
    description: 'Searchable protocol logs, response codes, and error categories',
    icon: ScrollText,
  },
  {
    id: 'commands',
    label: 'Commands',
    description: 'Hardware-verified device capabilities and command audit trail',
    icon: Terminal,
  },
  {
    id: 'sync',
    label: 'Cloud Synchronization',
    description: 'Ping API readiness, delivery queue, and retry management',
    icon: CloudUpload,
  },
  {
    id: 'data',
    label: 'Data Explorer',
    description: 'View, edit, delete, and export stored SQLite records safely',
    icon: Database,
  },
  {
    id: 'service',
    label: 'Service Status',
    description: 'Windows background service health, diagnostics, logs, and local network status',
    icon: Server,
  },
  {
    id: 'settings',
    label: 'Gateway Settings',
    description: 'Identity, retention, runtime snapshot, and database backups',
    icon: Settings,
  },
];

type StreamState = 'connected' | 'connecting' | 'disconnected';

export default function App() {
  const [section, setSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [promptToken, setPromptToken] = useState('');
  const [streamState, setStreamState] = useState<StreamState>('connecting');
  const [liveVersion, setLiveVersion] = useState(0);
  const [tokenEpoch, setTokenEpoch] = useState(0);
  const reconnectTimerRef = useRef<number | null>(null);

  const activeNav = NAV_ITEMS.find((item) => item.id === section) || NAV_ITEMS[0];

  const loadCoreData = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const [ov, devRes] = await Promise.all([
        apiRequest<OverviewResponse>('/api/v1/overview'),
        apiRequest<{items: DeviceItem[]}>('/api/v1/devices'),
      ]);
      setOverview(ov);
      setDevices(devRes.items);
      setAuthRequired(false);
      setErrorMessage(null);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setAuthRequired(true);
        setErrorMessage(error.message);
      } else {
        setErrorMessage(
          error instanceof Error ? error.message : 'Unable to reach gateway backend.',
        );
      }
    } finally {
      setLoadingOverview(false);
      setLoadingDevices(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadCoreData();
  }, [loadCoreData, tokenEpoch]);

  // Real-time Server-Sent Events using fetch streaming so Bearer tokens stay in headers (never query params).
  useEffect(() => {
    if (authRequired) {
      setStreamState('disconnected');
      return undefined;
    }

    let cancelled = false;
    let controller: AbortController | null = null;
    let attempt = 0;

    const connect = async () => {
      if (cancelled) return;
      controller = new AbortController();
      setStreamState('connecting');

      try {
        const headers: Record<string, string> = {Accept: 'text/event-stream'};
        const token = getAdminToken();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }

        const response = await fetch('/api/v1/stream', {
          headers,
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          if (response.status === 401 || response.status === 403) {
            setAuthRequired(true);
            setStreamState('disconnected');
            return;
          }
          throw new Error(`SSE stream returned HTTP ${response.status}`);
        }

        attempt = 0;
        setStreamState('connected');

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const {value, done} = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, {stream: true});

          let boundaryIndex = buffer.indexOf('\n\n');
          while (boundaryIndex !== -1) {
            const rawChunk = buffer.slice(0, boundaryIndex);
            buffer = buffer.slice(boundaryIndex + 2);
            if (rawChunk.includes('event: ') && !rawChunk.includes('event: connected')) {
              setLiveVersion((v) => v + 1);
              void loadCoreData();
            }
            boundaryIndex = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Ignore aborts; schedule reconnect otherwise.
      }

      if (!cancelled) {
        setStreamState('disconnected');
        attempt += 1;
        const delayMs = Math.min(15000, 1000 * 2 ** Math.min(attempt, 4));
        reconnectTimerRef.current = window.setTimeout(() => {
          void connect();
        }, delayMs);
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (controller) controller.abort();
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
    };
  }, [authRequired, tokenEpoch, loadCoreData]);

  // Low-frequency fallback refresh so background worker state stays current even when idle.
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!authRequired) {
        void loadCoreData();
      }
    }, 15000);
    return () => window.clearInterval(interval);
  }, [authRequired, loadCoreData]);

  const handleNavigate = (next: NavSection) => {
    setSection(next);
    setMobileMenuOpen(false);
    setErrorMessage(null);
  };

  const handleManualRefresh = () => {
    setLiveVersion((v) => v + 1);
    void loadCoreData(true);
  };

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    setAdminToken(promptToken);
    setPromptToken('');
    setTokenEpoch((n) => n + 1);
  };

  return (
    <div className="flex min-h-screen bg-[#09090b] text-[#f4f4f5]">
      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Persistent Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-zinc-800 bg-[#0d0d0f] transition-transform lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-zinc-800 px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Activity className="h-4 w-4 text-blue-500 shrink-0" aria-hidden="true" />
            <span className="truncate text-sm font-semibold tracking-tight text-zinc-100">
              Biometric Gateway
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-4" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-zinc-800/90 text-zinc-100'
                    : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-blue-400' : 'text-zinc-500'}`}
                  aria-hidden="true"
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-800 px-4 py-3 text-xs text-zinc-500">
          <div className="truncate text-zinc-300">
            {overview?.system.environment === 'production' ? 'Production gateway' : 'Local gateway'}
          </div>
          <div className="mt-0.5 truncate">
            {devices.length} {devices.length === 1 ? 'device' : 'devices'} registered
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-zinc-800 bg-[#09090b]/95 px-4 backdrop-blur lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-zinc-100">{activeNav.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            {/* Real live SSE stream telemetry indicator (strictly tied to EventSource/stream state) */}
            <div className="hidden items-center gap-2 text-xs text-zinc-400 sm:flex whitespace-nowrap">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  streamState === 'connected'
                    ? 'bg-emerald-400'
                    : streamState === 'connecting'
                      ? 'bg-amber-400'
                      : 'bg-zinc-500'
                }`}
                aria-hidden="true"
              />
              <span>
                {streamState === 'connected'
                  ? 'Live stream'
                  : streamState === 'connecting'
                    ? 'Connecting'
                    : 'Reconnecting'}
              </span>
            </div>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#111113] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Refresh
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 lg:px-8">
          <p className="mb-5 text-xs text-zinc-400">{activeNav.description}</p>

          {authRequired ? (
            <section className="mx-auto max-w-md rounded-lg border border-zinc-800 bg-[#111113] p-6">
              <h2 className="text-sm font-semibold text-zinc-100">Administrator authorization required</h2>
              <p className="mt-1.5 text-xs text-zinc-400">
                Enter your gateway Bearer token to access operational dashboards. The token is kept strictly in memory for this session.
              </p>
              {errorMessage && (
                <div role="alert" className="mt-3 rounded border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                  {errorMessage}
                </div>
              )}
              <form onSubmit={handleUnlock} className="mt-4 flex gap-2">
                <input
                  type="password"
                  required
                  value={promptToken}
                  onChange={(e) => setPromptToken(e.target.value)}
                  placeholder="DIAGNOSTICS_API_TOKEN"
                  className="flex-1 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 whitespace-nowrap"
                >
                  Sign in
                </button>
              </form>
            </section>
          ) : (
            <>
              {errorMessage && (
                <div
                  role="alert"
                  className="mb-5 flex items-center justify-between gap-4 rounded-lg border border-rose-900/70 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-300"
                >
                  <span>{errorMessage}</span>
                  <button
                    type="button"
                    onClick={() => setErrorMessage(null)}
                    className="text-rose-200 hover:text-white whitespace-nowrap"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {section === 'overview' && (
                <OverviewView
                  data={overview}
                  loading={loadingOverview}
                  onNavigate={handleNavigate}
                />
              )}

              {section === 'devices' && (
                <DevicesView
                  devices={devices}
                  loading={loadingDevices}
                  onRefresh={loadCoreData}
                  onError={setErrorMessage}
                />
              )}

              {section === 'virtual' && (
                <VirtualDevicesView liveVersion={liveVersion} onError={setErrorMessage} />
              )}

              {section === 'live' && (
                <LiveMonitorView liveVersion={liveVersion} onError={setErrorMessage} />
              )}

              {section === 'events' && (
                <AttendanceEventsView liveVersion={liveVersion} onError={setErrorMessage} />
              )}

              {section === 'logs' && (
                <CommunicationLogsView liveVersion={liveVersion} onError={setErrorMessage} />
              )}

              {section === 'commands' && (
                <CommandsView
                  devices={devices}
                  liveVersion={liveVersion}
                  onError={setErrorMessage}
                />
              )}

              {section === 'sync' && (
                <CloudSyncView
                  overview={overview}
                  liveVersion={liveVersion}
                  onError={setErrorMessage}
                />
              )}

              {section === 'data' && (
                <DataExplorerView liveVersion={liveVersion} onError={setErrorMessage} />
              )}

              {section === 'service' && (
                <ServiceStatusView liveVersion={liveVersion} onError={setErrorMessage} />
              )}

              {section === 'settings' && (
                <SettingsView
                  onError={setErrorMessage}
                  onTokenChanged={() => setTokenEpoch((n) => n + 1)}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
