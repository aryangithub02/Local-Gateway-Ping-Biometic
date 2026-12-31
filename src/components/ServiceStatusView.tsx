import {useCallback, useEffect, useState} from 'react';
import {Play, RotateCw, ShieldAlert, Square, Stethoscope} from 'lucide-react';
import {apiRequest} from '../lib/api';
import {formatBytes, formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {
  ServiceDiagnosticsResponse,
  ServiceLogsResponse,
  ServiceStatusResponse,
} from '../types/gateway';

interface ServiceStatusViewProps {
  liveVersion: number;
  onError: (msg: string | null) => void;
}

function formatUptime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function ServiceStatusView({liveVersion, onError}: ServiceStatusViewProps) {
  const [status, setStatus] = useState<ServiceStatusResponse | null>(null);
  const [logs, setLogs] = useState<ServiceLogsResponse | null>(null);
  const [diagnostics, setDiagnostics] = useState<ServiceDiagnosticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningDiagnostics, setRunningDiagnostics] = useState(false);
  const [controlling, setControlling] = useState<string | null>(null);
  const [logLevel, setLogLevel] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const loadStatusAndLogs = useCallback(async () => {
    try {
      const qs = new URLSearchParams({limit: '50'});
      if (logLevel) qs.set('level', logLevel);
      const [statusRes, logsRes] = await Promise.all([
        apiRequest<ServiceStatusResponse>('/api/v1/service/status'),
        apiRequest<ServiceLogsResponse>(`/api/v1/service/logs?${qs.toString()}`),
      ]);
      setStatus(statusRes);
      setLogs(logsRes);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load service status.');
    } finally {
      setLoading(false);
    }
  }, [logLevel, onError]);

  useEffect(() => {
    void loadStatusAndLogs();
  }, [loadStatusAndLogs, liveVersion]);

  const handleControl = async (action: 'start' | 'stop' | 'restart') => {
    setControlling(action);
    setNotice(null);
    onError(null);
    try {
      await apiRequest('/api/v1/service/control', {
        method: 'POST',
        body: JSON.stringify({action}),
      });
      setNotice(`Service action "${action}" completed.`);
      await loadStatusAndLogs();
    } catch (error) {
      onError(error instanceof Error ? error.message : `Failed to ${action} service.`);
    } finally {
      setControlling(null);
    }
  };

  const handleRunDiagnostics = async () => {
    setRunningDiagnostics(true);
    setNotice(null);
    onError(null);
    try {
      const result = await apiRequest<ServiceDiagnosticsResponse>('/api/v1/service/diagnostics', {
        method: 'POST',
      });
      setDiagnostics(result);
      setNotice(`Diagnostics finished (${result.overall}).`);
      await loadStatusAndLogs();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Diagnostics failed.');
    } finally {
      setRunningDiagnostics(false);
    }
  };

  if (loading && !status) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({length: 4}).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border border-zinc-800 bg-zinc-900/50" />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-lg border border-zinc-800 bg-zinc-900/50" />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-[#111113] p-8 text-center">
        <p className="text-sm text-zinc-300">Gateway service status is unavailable.</p>
      </div>
    );
  }

  const {service, health, ping, logging} = status;
  const disk = health.resources.disk;

  return (
    <div className="space-y-6">
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-900/60 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-300"
        >
          {notice}
        </div>
      )}

      {health.warnings.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-amber-900/60 bg-amber-950/20 px-4 py-3 text-xs text-amber-300"
        >
          <div className="flex items-center gap-2 font-medium">
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Active service warnings</span>
          </div>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-6 text-amber-200/90">
            {health.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Primary Service Identity & Controls */}
      <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-sm font-semibold text-zinc-100">{service.displayName}</h2>
              <StatusText value={service.state} />
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Service ID <span className="font-mono text-zinc-300">{service.serviceName}</span> · Startup:{' '}
              <span className="text-zinc-300">{service.startupType}</span> · Uptime:{' '}
              <span className="font-mono tabular-nums text-zinc-300">
                {formatUptime(health.uptimeSeconds)}
              </span>
            </p>
            {service.reason && (
              <p className="mt-2 text-xs text-zinc-500">{service.reason}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleControl('start')}
              disabled={!service.controlAvailable || controlling !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Start
            </button>
            <button
              type="button"
              onClick={() => void handleControl('stop')}
              disabled={!service.controlAvailable || controlling !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              Stop
            </button>
            <button
              type="button"
              onClick={() => void handleControl('restart')}
              disabled={!service.controlAvailable || controlling !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RotateCw className={`h-3.5 w-3.5 ${controlling === 'restart' ? 'animate-spin' : ''}`} aria-hidden="true" />
              Restart
            </button>
            <button
              type="button"
              onClick={() => void handleRunDiagnostics()}
              disabled={runningDiagnostics}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
            >
              <Stethoscope className="h-3.5 w-3.5" aria-hidden="true" />
              {runningDiagnostics ? 'Running...' : 'Run Diagnostics'}
            </button>
          </div>
        </div>
      </section>

      {/* Subsystem Health Grid */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
          <div className="text-xs text-zinc-400">HTTP server</div>
          <div className="mt-1.5 text-sm">
            <StatusText
              value={health.httpServer.listening ? 'RUNNING' : 'STOPPED'}
              label={health.httpServer.listening ? 'Listening' : 'Stopped'}
            />
          </div>
          <div className="mt-1 font-mono text-xs text-zinc-500">
            Port {health.httpServer.port ?? '—'} ·{' '}
            {health.httpServer.localIps.length > 0
              ? health.httpServer.localIps[0].address
              : 'No LAN IP'}
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
          <div className="text-xs text-zinc-400">Database health</div>
          <div className="mt-1.5 text-sm">
            <StatusText value={health.database.status} />
          </div>
          <div className="mt-1 text-xs text-zinc-500">
            SQLite · {health.database.walMode ? 'WAL mode' : 'Standard'}
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
          <div className="text-xs text-zinc-400">Event worker</div>
          <div className="mt-1.5 text-sm">
            <StatusText
              value={health.workers.eventWorker.running ? 'RUNNING' : health.workers.eventWorker.enabled ? 'WARNING' : 'DISABLED'}
            />
          </div>
          <div className="mt-1 font-mono text-xs tabular-nums text-zinc-500">
            {health.workers.eventWorker.activeCount} active · {health.workers.eventWorker.restartsInWindow ?? 0} watchdog restarts
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
          <div className="text-xs text-zinc-400">Delivery worker</div>
          <div className="mt-1.5 text-sm">
            <StatusText
              value={health.workers.deliveryWorker.running ? 'RUNNING' : health.workers.deliveryWorker.enabled ? 'WARNING' : 'DISABLED'}
            />
          </div>
          <div className="mt-1 font-mono text-xs tabular-nums text-zinc-500">
            {ping.enabled ? ping.mode.toUpperCase() : 'Not configured'} · {health.queue.pendingDelivery ?? 0} pending
          </div>
        </div>
      </section>

      {/* Queue, Connectivity & System Resources */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Synchronization &amp; Device Summary
          </h3>
          <dl className="mt-3 divide-y divide-zinc-800/80 text-xs">
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Local IPv4 addresses</dt>
              <dd className="font-mono text-zinc-200 text-right">
                {health.httpServer.localIps.length > 0
                  ? health.httpServer.localIps.map((i) => `${i.address} (${i.interface})`).join(', ')
                  : 'None detected'}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Devices (seen / total)</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {health.devices.seenPreviously} / {health.devices.total}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Pending local processing</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {health.queue.pendingProcessing ?? 0}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Pending Ping delivery</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {health.queue.pendingDelivery ?? 0}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Failed deliveries</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {health.queue.deliveryFailed ?? 0}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Last successful sync</dt>
              <dd className="font-mono text-zinc-200">
                {health.queue.lastSuccessfulSyncAt
                  ? formatTimestamp(health.queue.lastSuccessfulSyncAt)
                  : 'Never'}
              </dd>
            </div>
          </dl>
        </section>

        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Host Resources &amp; Logging
          </h3>
          <dl className="mt-3 divide-y divide-zinc-800/80 text-xs">
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Memory (RSS / Heap)</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {formatBytes(health.resources.memoryRssBytes)} / {formatBytes(health.resources.memoryHeapUsedBytes)}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">CPU usage</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {health.resources.cpuPercent !== null ? `${health.resources.cpuPercent}%` : '—'}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Disk space available</dt>
              <dd className="font-mono tabular-nums text-zinc-200">
                {disk.supported && disk.availableBytes !== null
                  ? `${formatBytes(disk.availableBytes)} (${disk.usedPercent}% used)`
                  : 'Unavailable'}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Last service restart</dt>
              <dd className="font-mono text-zinc-200">
                {health.startedAt ? formatTimestamp(health.startedAt) : '—'}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Rotating log retention</dt>
              <dd className="font-mono text-zinc-200">
                {logging.retentionDays} days · max {logging.maxFiles} files
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-zinc-400">Host runtime</dt>
              <dd className="font-mono text-zinc-200">
                {service.platform} · {service.mode}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Diagnostics Results */}
      {diagnostics && (
        <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
          <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-300">
              Diagnostics Report
            </h3>
            <span className="font-mono text-xs text-zinc-400">
              Overall: {diagnostics.overall} · {formatTimestamp(diagnostics.checkedAt)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 bg-zinc-950/60 text-zinc-400">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Check</th>
                  <th className="px-5 py-2.5 font-medium">Result</th>
                  <th className="px-5 py-2.5 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {diagnostics.checks.map((c) => (
                  <tr key={c.name}>
                    <td className="px-5 py-2.5 font-medium text-zinc-200 whitespace-nowrap">{c.name}</td>
                    <td className="px-5 py-2.5 whitespace-nowrap">
                      <StatusText
                        value={c.status === 'PASS' ? 'HEALTHY' : c.status === 'WARN' ? 'WARNING' : 'FAILED'}
                        label={c.status}
                      />
                    </td>
                    <td className="px-5 py-2.5 text-zinc-400">{c.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Persistent Structured Service Logs */}
      <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-300">
              Recent Service Logs
            </h3>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              Structured, secret-redacted logs from the rotating gateway log file.
            </p>
          </div>
          <select
            aria-label="Filter log level"
            value={logLevel}
            onChange={(e) => setLogLevel(e.target.value)}
            className="rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="">All levels</option>
            <option value="info">Info</option>
            <option value="warn">Warn</option>
            <option value="error">Error</option>
          </select>
        </div>

        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          {!logs || logs.items.length === 0 ? (
            <div className="p-6 text-center text-xs text-zinc-500">
              No persistent service log entries yet.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-zinc-800 bg-zinc-950 text-zinc-400">
                <tr>
                  <th className="px-4 py-2 font-medium">Time</th>
                  <th className="px-4 py-2 font-medium">Level</th>
                  <th className="px-4 py-2 font-medium">Component</th>
                  <th className="px-4 py-2 font-medium">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60 font-mono">
                {logs.items.map((entry, idx) => (
                  <tr key={`${entry.timestamp}-${idx}`}>
                    <td className="px-4 py-2 text-zinc-400 whitespace-nowrap">
                      {formatTimestamp(entry.timestamp)}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      <span
                        className={
                          entry.level === 'error'
                            ? 'text-rose-400'
                            : entry.level === 'warn'
                              ? 'text-amber-400'
                              : 'text-zinc-300'
                        }
                      >
                        {entry.level.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-zinc-400 whitespace-nowrap">{entry.component}</td>
                    <td className="px-4 py-2 text-zinc-200">{entry.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
