import {useCallback, useEffect, useState} from 'react';
import {CommandsView} from './components/CommandsView';
import {InspectorView} from './components/InspectorView';
import {ProjectFilesView} from './components/ProjectFilesView';
import {SimulatorView} from './components/SimulatorView';
import type {AdmsLogEntry, ProjectFileItem, ServerInfo, WorkbenchTab} from './types/adms';

const NAV_ITEMS: Array<{id: WorkbenchTab; label: string}> = [
  {id: 'inspector', label: 'Inspector'},
  {id: 'simulator', label: 'Simulator'},
  {id: 'files', label: 'Project Files'},
  {id: 'commands', label: 'Commands'},
];

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('inspector');
  const [logs, setLogs] = useState<AdmsLogEntry[]>([]);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [projectFiles, setProjectFiles] = useState<ProjectFileItem[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [runningSuite, setRunningSuite] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchLogs = useCallback(async () => {
    setLoadingLogs(true);
    setErrorMessage(null);
    try {
      const response = await fetch('/api/logs');
      if (!response.ok) {
        throw new Error(`Unable to fetch logs (HTTP ${response.status}).`);
      }
      const data = (await response.json()) as {logs: AdmsLogEntry[]; server: ServerInfo};
      setLogs(data.logs);
      setServerInfo(data.server);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to reach diagnostic server.');
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  const fetchProjectFiles = useCallback(async () => {
    setLoadingFiles(true);
    try {
      const response = await fetch('/api/project-files');
      if (!response.ok) {
        throw new Error(`Unable to fetch project files (HTTP ${response.status}).`);
      }
      const data = (await response.json()) as {files: ProjectFileItem[]};
      setProjectFiles(data.files);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load project files.');
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  useEffect(() => {
    if (activeTab === 'files' && projectFiles.length === 0) {
      void fetchProjectFiles();
    }
  }, [activeTab, projectFiles.length, fetchProjectFiles]);

  const handleClearLogs = useCallback(async () => {
    try {
      const response = await fetch('/api/logs', {method: 'DELETE'});
      if (!response.ok) {
        throw new Error(`Unable to clear logs (HTTP ${response.status}).`);
      }
      setLogs([]);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Failed to clear logs.');
    }
  }, []);

  const handleRunTestSuite = useCallback(async () => {
    setRunningSuite(true);
    setErrorMessage(null);
    try {
      await fetch('/health');
      await fetch('/iclock/cdata?SN=SYZ8241100123&table=ATTLOG&Stamp=9999', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          Authorization: 'Bearer example-diagnostic-token',
        },
        body: '101\t2026-12-30 09:15:22\t0\t1\t0\t0\n102\t2026-12-30 09:16:04\t0\t15\t0\t0',
      });
      await fetch('/iclock/getrequest?SN=SYZ8241100123&INFO=Ver%206.60,120,0,480');
      await fetch('/iclock/devicecmd?SN=SYZ8241100123', {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: 'ID=42&Return=0&CMD=INFO',
      });
      await fetchLogs();
      setActiveTab('inspector');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Test suite request failed.');
    } finally {
      setRunningSuite(false);
    }
  }, [fetchLogs]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Strict 3-zone top bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-6">
          <a
            href="#inspector"
            onClick={(event) => {
              event.preventDefault();
              setActiveTab('inspector');
            }}
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            PushCommKey Research
          </a>

          <nav className="hidden items-center gap-6 md:flex" aria-label="Workbench navigation">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`border-b-2 py-5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'border-blue-700 text-slate-900'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleRunTestSuite}
            disabled={runningSuite}
            className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-blue-800 disabled:opacity-60"
          >
            {runningSuite ? 'Running...' : 'Send Test Suite'}
          </button>
        </div>

        {/* Mobile navigation row */}
        <nav
          className="flex items-center gap-5 overflow-x-auto border-t border-slate-100 px-6 md:hidden"
          aria-label="Mobile workbench navigation"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`border-b-2 py-3 text-xs font-medium whitespace-nowrap shrink-0 ${
                  active ? 'border-blue-700 text-slate-900' : 'border-transparent text-slate-600'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto max-w-[1280px] px-6 py-8">
        <div className="mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Phase 1 ADMS Diagnostic Server
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Receive, redact, and inspect simulated eSSL biometric device requests before enabling
            PushCommKey authentication
            {serverInfo ? (
              <span className="text-slate-500">
                {' '}
                · Standalone {serverInfo.standaloneHost}:{serverInfo.standalonePort} · Body limit{' '}
                {serverInfo.bodyLimit}
              </span>
            ) : null}
          </p>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {errorMessage}
          </div>
        )}

        {activeTab === 'inspector' && (
          <InspectorView
            logs={logs}
            loading={loadingLogs}
            runningSuite={runningSuite}
            onRefresh={fetchLogs}
            onClear={handleClearLogs}
            onRunSuite={handleRunTestSuite}
          />
        )}

        {activeTab === 'simulator' && <SimulatorView onRequestSent={fetchLogs} />}

        {activeTab === 'files' && (
          <ProjectFilesView files={projectFiles} loading={loadingFiles} />
        )}

        {activeTab === 'commands' && <CommandsView />}
      </main>
    </div>
  );
}
