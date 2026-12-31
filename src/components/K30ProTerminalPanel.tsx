import {useEffect, useState} from 'react';
import {Fingerprint, RefreshCw, Server, Wifi, WifiOff} from 'lucide-react';
import {formatJson, formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {
  VirtualAttendanceItem,
  VirtualCommLogItem,
  VirtualDeviceItem,
  VirtualTestEmployee,
} from '../types/gateway';

interface K30ProTerminalPanelProps {
  device: VirtualDeviceItem;
  employees: VirtualTestEmployee[];
  recentAttendance: VirtualAttendanceItem[];
  lastLog: VirtualCommLogItem | null;
  busy: boolean;
  onStart: () => Promise<void>;
  onScan: (payload: {
    employeeId: string;
    direction: 'IN' | 'OUT';
    timestamp?: string;
    deviceTimestamp?: string;
    scenario: string;
  }) => Promise<{attendance: VirtualAttendanceItem; log: VirtualCommLogItem} | null>;
}

function formatDeviceLocalTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const SCENARIO_OPTIONS = [
  {value: 'normal', label: 'Normal upload (Authenticated)'},
  {value: 'invalid_auth', label: 'Invalid authentication (401)'},
  {value: 'unknown_device', label: 'Unknown device serial'},
  {value: 'malformed_payload', label: 'Malformed payload (400)'},
  {value: 'duplicate_event', label: 'Duplicate attendance event'},
  {value: 'wifi_disconnected', label: 'Wi-Fi disconnected'},
  {value: 'gateway_unreachable', label: 'Gateway unavailable'},
  {value: 'timeout', label: 'Request timeout'},
];

export function K30ProTerminalPanel({
  device,
  employees,
  recentAttendance,
  lastLog,
  busy,
  onStart,
  onScan,
}: K30ProTerminalPanelProps) {
  const [employeeId, setEmployeeId] = useState(employees[0]?.id || '101');
  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  const [customTimestamp, setCustomTimestamp] = useState('');
  const [scenario, setScenario] = useState('normal');
  const [scanning, setScanning] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  const [screenFeedback, setScreenFeedback] = useState<{
    title: string;
    detail: string;
    tone: 'neutral' | 'ok' | 'warn' | 'err';
  }>({
    title: 'Ready for verification',
    detail: 'Select an employee and press Scan Fingerprint.',
    tone: 'neutral',
  });

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const selectedEmployee = employees.find((emp) => emp.id === employeeId) || employees[0];
  const wifiConnected =
    device.wifiState === 'CONNECTED' &&
    device.networkFault !== 'WIFI_DISCONNECTED' &&
    scenario !== 'wifi_disconnected';
  const gatewayConnected = device.connectionState === 'CONNECTED' && wifiConnected;
  const isRunning = device.lifecycleState === 'RUNNING';

  const handleScanClick = async () => {
    if (!isRunning || scanning || busy) return;
    setScanning(true);
    setScreenFeedback({
      title: 'Verifying fingerprint',
      detail: `Reading simulated template for ${selectedEmployee?.name || employeeId}...`,
      tone: 'neutral',
    });

    await new Promise((resolve) => window.setTimeout(resolve, 260));
    try {
      const scanDate = customTimestamp ? new Date(customTimestamp) : new Date();
      const deviceTimestamp = formatDeviceLocalTimestamp(scanDate);
      const result = await onScan({
        employeeId,
        direction,
        timestamp: scanDate.toISOString(),
        deviceTimestamp,
        scenario,
      });
      if (!result) {
        setScreenFeedback({
          title: 'Request failed',
          detail: 'Unable to complete simulated scan request.',
          tone: 'err',
        });
        return;
      }
      if (result.attendance.outcome === 'ACCEPTED') {
        setScreenFeedback({
          title: `Accepted · ${result.attendance.direction}`,
          detail: `${result.attendance.employeeName} (${result.attendance.employeeId}) · HTTP ${result.log.responseStatus}`,
          tone: 'ok',
        });
      } else if (result.attendance.outcome === 'DUPLICATE') {
        setScreenFeedback({
          title: 'Duplicate event detected',
          detail: `Gateway deduplicated Stamp ${result.attendance.stamp} · HTTP ${result.log.responseStatus}`,
          tone: 'warn',
        });
      } else {
        setScreenFeedback({
          title: result.log.responseStatus
            ? `Rejected · HTTP ${result.log.responseStatus}`
            : 'Transmission failed',
          detail: result.log.errorMessage || 'Gateway rejected the request.',
          tone: 'err',
        });
      }
    } finally {
      setScanning(false);
    }
  };

  const timeString = clock.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const dateString = clock.toLocaleDateString(undefined, {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  return (
    <div className="grid gap-6 lg:grid-cols-[380px_minmax(0,1fr)] items-start">
      {/* Realistic eSSL K30 Pro Hardware Terminal Casing */}
      <div className="rounded-xl border border-zinc-700/80 bg-[#121418] p-4">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-zinc-800/80">
          <div>
            <div className="text-sm font-semibold tracking-tight text-zinc-100">
              {device.manufacturer} {device.model}
            </div>
            <div className="font-mono text-[11px] text-zinc-400">
              {device.serialNumber} · Simulated
            </div>
          </div>
          <div className="flex items-center gap-3 text-[11px]">
            <span
              className={`inline-flex items-center gap-1 ${wifiConnected ? 'text-emerald-400' : 'text-rose-400'}`}
              title={wifiConnected ? `Simulated Wi-Fi: ${device.wifiNetworkName}` : 'Wi-Fi disconnected'}
            >
              {wifiConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{wifiConnected ? 'Wi-Fi' : 'No Wi-Fi'}</span>
            </span>
            <span
              className={`inline-flex items-center gap-1 ${
                gatewayConnected
                  ? 'text-emerald-400'
                  : device.connectionState === 'ERROR'
                    ? 'text-rose-400'
                    : 'text-zinc-500'
              }`}
            >
              <Server className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {gatewayConnected ? 'GW' : device.connectionState === 'ERROR' ? 'Err' : 'Off'}
              </span>
            </span>
          </div>
        </div>

        {/* Embedded TFT LCD Screen */}
        <div className="mt-4 rounded-lg border border-zinc-800 bg-[#080a0f] p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="font-mono text-2xl font-semibold tracking-tight text-zinc-100 tabular-nums">
                {timeString}
              </div>
              <div className="text-[11px] text-zinc-500">{dateString}</div>
            </div>
            <div className="text-right text-[11px]">
              <div className="text-zinc-400">{device.wifiNetworkName}</div>
              <div className="font-mono text-zinc-500 tabular-nums">{device.deviceIp}</div>
            </div>
          </div>

          <div className="mt-4 border-t border-zinc-800/80 pt-3">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-[11px] text-zinc-500">Employee ID</div>
                <div className="mt-0.5 font-mono font-medium text-zinc-100 tabular-nums">
                  {selectedEmployee?.id || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-zinc-500">Attendance Status</div>
                <div className="mt-0.5 font-semibold text-blue-400">{direction}</div>
              </div>
              <div className="col-span-2">
                <div className="text-[11px] text-zinc-500">Employee Name</div>
                <div className="mt-0.5 font-medium text-zinc-100 truncate">
                  {selectedEmployee?.name || '—'}
                </div>
              </div>
            </div>
          </div>

          <div
            className={`mt-4 rounded-md border px-3 py-2 text-xs ${
              screenFeedback.tone === 'ok'
                ? 'border-emerald-900/70 bg-emerald-950/30 text-emerald-300'
                : screenFeedback.tone === 'warn'
                  ? 'border-amber-900/70 bg-amber-950/30 text-amber-300'
                  : screenFeedback.tone === 'err'
                    ? 'border-rose-900/70 bg-rose-950/30 text-rose-300'
                    : 'border-zinc-800 bg-zinc-900/60 text-zinc-300'
            }`}
          >
            <div className="font-medium">{screenFeedback.title}</div>
            <div className="mt-0.5 text-[11px] opacity-90">{screenFeedback.detail}</div>
          </div>
        </div>

        {/* Interactive Optical Fingerprint Scanner Pad */}
        <div className="mt-5 flex flex-col items-center">
          <button
            type="button"
            disabled={!isRunning || scanning || busy}
            onClick={() => void handleScanClick()}
            className={`group relative flex h-32 w-28 flex-col items-center justify-center rounded-2xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              !isRunning
                ? 'cursor-not-allowed border-zinc-800 bg-zinc-900/60 text-zinc-600'
                : scanning
                  ? 'border-emerald-500/80 bg-emerald-950/40 text-emerald-300'
                  : 'border-zinc-700 bg-[#0b1017] text-blue-400 hover:border-blue-500/70 hover:bg-[#0d1420]'
            }`}
          >
            <Fingerprint
              className={`h-14 w-14 transition-transform ${scanning ? 'scale-95' : 'group-hover:scale-105'}`}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="mt-2 text-[11px] font-medium text-zinc-300">
              {scanning ? 'Scanning' : 'Scan'}
            </span>
          </button>

          {!isRunning ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onStart()}
              className="mt-4 w-full rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
            >
              Start Terminal to Scan
            </button>
          ) : (
            <button
              type="button"
              disabled={scanning || busy}
              onClick={() => void handleScanClick()}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
            >
              {scanning && <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Scan Fingerprint ({direction})
            </button>
          )}
        </div>

        <div className="mt-4 border-t border-zinc-800/80 pt-3 text-[11px] text-zinc-500">
          Protocol: Synthetic ADMS simulation · Real K30 Pro hardware protocol unverified
        </div>
      </div>

      {/* Controls, Actual Gateway Response & Recent Scans */}
      <div className="space-y-5 min-w-0">
        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
          <h3 className="text-sm font-semibold text-zinc-100">Scan Configuration</h3>
          <p className="mt-1 text-xs text-zinc-400">
            Every scan generates an outbound HTTP request to the gateway&apos;s{' '}
            <span className="font-mono text-zinc-300">/iclock/cdata</span> endpoint. No records are inserted directly from the browser.
          </p>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs text-zinc-400" htmlFor="sim-employee">
                Test Employee
              </label>
              <select
                id="sim-employee"
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
              >
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.id} – {emp.name} ({emp.department})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-xs text-zinc-400">Attendance Direction</span>
              <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-md border border-zinc-800 bg-[#09090b] p-1">
                {(['IN', 'OUT'] as const).map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() => setDirection(dir)}
                    className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                      direction === dir
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {dir}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs text-zinc-400" htmlFor="sim-timestamp">
                Custom Timestamp (optional)
              </label>
              <input
                id="sim-timestamp"
                type="datetime-local"
                value={customTimestamp}
                onChange={(e) => setCustomTimestamp(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs text-zinc-400" htmlFor="sim-scenario">
                Transmission Scenario
              </label>
              <select
                id="sim-scenario"
                value={scenario}
                onChange={(e) => setScenario(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
              >
                {SCENARIO_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {device.gatewayRegistrationDisabled && (
            <div className="mt-4 rounded-md border border-amber-900/60 bg-amber-950/25 px-3 py-2 text-xs text-amber-300">
              This virtual serial is currently disabled in the gateway device registry. Scans will be rejected with HTTP 403 until re-enabled in Connection Settings.
            </div>
          )}
          {device.networkFault !== 'NONE' && (
            <div className="mt-4 rounded-md border border-rose-900/60 bg-rose-950/25 px-3 py-2 text-xs text-rose-300">
              Active simulated network fault: <span className="font-mono">{device.networkFault}</span>. Restore connectivity in Connection Settings to resume delivery.
            </div>
          )}
        </section>

        {/* Latest Actual Gateway Response */}
        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-100">Last Gateway Response</h3>
            {lastLog && (
              <div className="flex items-center gap-2 text-xs text-zinc-400 tabular-nums">
                <span className="font-mono">{lastLog.method}</span>
                <span>·</span>
                <StatusText
                  value={lastLog.success ? 'OK' : 'FAILED'}
                  label={lastLog.responseStatus ? `HTTP ${lastLog.responseStatus}` : 'No response'}
                />
                <span>·</span>
                <span>{lastLog.durationMs ?? 0} ms</span>
              </div>
            )}
          </div>

          {!lastLog ? (
            <p className="mt-3 text-xs text-zinc-500">
              No requests sent yet. Connect the terminal or press Scan Fingerprint to inspect a live response.
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              <div className="font-mono text-[11px] text-zinc-400 break-all">
                {lastLog.endpoint}
              </div>
              {lastLog.errorMessage && (
                <div className="rounded border border-rose-900/60 bg-rose-950/25 px-3 py-2 text-xs text-rose-300">
                  {lastLog.errorMessage}
                </div>
              )}
              <pre className="max-h-56 overflow-auto rounded-md border border-zinc-800 bg-[#09090b] p-3 font-mono text-[11px] text-zinc-300">
                {formatJson(lastLog.responseBody ?? lastLog.errorMessage)}
              </pre>
            </div>
          )}
        </section>

        {/* Recent Terminal Attendance Records */}
        <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
          <div className="border-b border-zinc-800 px-5 py-3">
            <h3 className="text-sm font-semibold text-zinc-100">Recent Terminal Scans</h3>
          </div>
          {recentAttendance.length === 0 ? (
            <p className="px-5 py-6 text-xs text-zinc-500">
              No simulated scans recorded on this terminal yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Time</th>
                    <th className="px-4 py-2.5 font-medium">Employee</th>
                    <th className="px-4 py-2.5 font-medium">Direction</th>
                    <th className="px-4 py-2.5 font-medium">Origin</th>
                    <th className="px-4 py-2.5 font-medium">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/80">
                  {recentAttendance.slice(0, 6).map((row) => (
                    <tr key={row.id} className="hover:bg-zinc-900/50">
                      <td className="px-5 py-2.5 font-mono text-zinc-400 tabular-nums whitespace-nowrap">
                        {formatTimestamp(row.eventTimestamp)}
                      </td>
                      <td className="px-4 py-2.5 text-zinc-200 whitespace-nowrap">
                        {row.employeeId} – {row.employeeName}
                      </td>
                      <td className="px-4 py-2.5 text-zinc-300">{row.direction}</td>
                      <td className="px-4 py-2.5 font-mono text-amber-400">{row.source}</td>
                      <td className="px-4 py-2.5" title={row.errorMessage || undefined}>
                        <StatusText
                          value={
                            row.outcome === 'ACCEPTED'
                              ? 'OK'
                              : row.outcome === 'DUPLICATE'
                                ? 'DUPLICATE'
                                : 'FAILED'
                          }
                          label={row.outcome}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
