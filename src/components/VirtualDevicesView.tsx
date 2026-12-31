import {useCallback, useEffect, useState} from 'react';
import type {FormEvent} from 'react';
import {
  ChevronDown,
  ChevronRight,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {apiRequest} from '../lib/api';
import {formatJson, formatTimestamp} from '../lib/format';
import {K30ProTerminalPanel} from './K30ProTerminalPanel';
import {StatusText} from './StatusText';
import type {
  MockPingDeliveryItem,
  MockPingState,
  VirtualAttendanceItem,
  VirtualCommLogItem,
  VirtualCommandItem,
  VirtualDeviceDetailResponse,
  VirtualDeviceItem,
  VirtualPipelineEventItem,
  VirtualTestEmployee,
} from '../types/gateway';

interface VirtualDevicesViewProps {
  liveVersion: number;
  onError: (msg: string | null) => void;
}

type DetailTab =
  | 'overview'
  | 'terminal'
  | 'attendance'
  | 'comms'
  | 'commands'
  | 'settings';

interface VirtualFormState {
  displayName: string;
  serialNumber: string;
  firmwareVersion: string;
  deviceIp: string;
  wifiNetworkName: string;
  gatewayHost: string;
  gatewayPort: string;
  authConfigRef: string;
}

const DEFAULT_FORM: VirtualFormState = {
  displayName: 'Main Entrance Terminal',
  serialNumber: 'SIM-K30PRO-001',
  firmwareVersion: 'Unverified',
  deviceIp: '192.168.1.120',
  wifiNetworkName: 'Office-WiFi-SIM',
  gatewayHost: '127.0.0.1',
  gatewayPort: '3000',
  authConfigRef: 'MAIN-ENTRANCE-KEY-01',
};

const DETAIL_TABS: Array<{id: DetailTab; label: string}> = [
  {id: 'overview', label: 'Device Overview'},
  {id: 'terminal', label: 'Terminal Simulator'},
  {id: 'attendance', label: 'Attendance Activity'},
  {id: 'comms', label: 'Communication Monitor'},
  {id: 'commands', label: 'Command Monitor'},
  {id: 'settings', label: 'Connection Settings'},
];

export function VirtualDevicesView({liveVersion, onError}: VirtualDevicesViewProps) {
  const [devices, setDevices] = useState<VirtualDeviceItem[]>([]);
  const [employees, setEmployees] = useState<VirtualTestEmployee[]>([
    {id: '101', name: 'Rahul Sharma', department: 'Operations'},
    {id: '102', name: 'Priya Patil', department: 'Engineering'},
    {id: '103', name: 'Amit Verma', department: 'Administration'},
  ]);
  const [mockPing, setMockPing] = useState<MockPingState>({
    enabled: false,
    mode: 'unconfigured',
    available: false,
    baseUrl: null,
    requestCount: 0,
  });
  const [mockDeliveries, setMockDeliveries] = useState<MockPingDeliveryItem[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<VirtualDeviceDetailResponse | null>(null);
  const [tab, setTab] = useState<DetailTab>('terminal');
  const [busy, setBusy] = useState(false);

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<VirtualFormState>(DEFAULT_FORM);
  const [editForm, setEditForm] = useState<VirtualFormState>(DEFAULT_FORM);
  const [expandedCommId, setExpandedCommId] = useState<string | null>(null);
  const [simulatorDisabled, setSimulatorDisabled] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const [metaRes, listRes, pingRes] = await Promise.all([
        apiRequest<{
          defaults: {gatewayHost?: string; gatewayPort?: number};
          employees: VirtualTestEmployee[];
          mockPing: MockPingState;
        }>('/api/v1/virtual/meta'),
        apiRequest<{items: VirtualDeviceItem[]; mockPing: MockPingState}>('/api/v1/virtual/devices'),
        apiRequest<{items: MockPingDeliveryItem[]; mockPing: MockPingState}>(
          '/api/v1/virtual/mock-ping/deliveries?limit=30',
        ),
      ]);
      setSimulatorDisabled(false);
      if (metaRes.employees?.length) setEmployees(metaRes.employees);
      setDevices(listRes.items);
      setMockPing(pingRes.mockPing || metaRes.mockPing);
      setMockDeliveries(pingRes.items);
      setForm((prev) => ({
        ...prev,
        gatewayHost: metaRes.defaults?.gatewayHost || prev.gatewayHost,
        gatewayPort: metaRes.defaults?.gatewayPort
          ? String(metaRes.defaults.gatewayPort)
          : prev.gatewayPort,
      }));
      setSelectedId((current) => {
        if (current && listRes.items.some((d) => d.id === current)) return current;
        return listRes.items[0]?.id || null;
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unable to load virtual devices.';
      if (msg.toLowerCase().includes('disabled in production')) {
        setSimulatorDisabled(true);
      } else {
        onError(msg);
      }
    } finally {
      setLoadingList(false);
    }
  }, [onError]);

  const loadDetail = useCallback(
    async (id: string | null) => {
      if (!id) {
        setDetail(null);
        return;
      }
      try {
        const res = await apiRequest<VirtualDeviceDetailResponse>(
          `/api/v1/virtual/devices/${encodeURIComponent(id)}`,
        );
        setDetail(res);
        setMockPing(res.mockPing);
        setEditForm({
          displayName: res.device.displayName,
          serialNumber: res.device.serialNumber,
          firmwareVersion: res.device.firmwareVersion,
          deviceIp: res.device.deviceIp,
          wifiNetworkName: res.device.wifiNetworkName,
          gatewayHost: res.device.gatewayHost,
          gatewayPort: String(res.device.gatewayPort),
          authConfigRef: res.device.authConfigRef,
        });
      } catch (error) {
        onError(error instanceof Error ? error.message : 'Unable to load virtual device details.');
      }
    },
    [onError],
  );

  useEffect(() => {
    void loadList();
  }, [loadList, liveVersion]);

  useEffect(() => {
    void loadDetail(selectedId);
  }, [selectedId, liveVersion, loadDetail]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    onError(null);
    try {
      const res = await apiRequest<{device: VirtualDeviceItem}>('/api/v1/virtual/devices', {
        method: 'POST',
        body: JSON.stringify({
          displayName: form.displayName.trim(),
          serialNumber: form.serialNumber.trim(),
          firmwareVersion: form.firmwareVersion.trim() || 'Unverified',
          deviceIp: form.deviceIp.trim(),
          wifiNetworkName: form.wifiNetworkName.trim(),
          gatewayHost: form.gatewayHost.trim(),
          gatewayPort: Number.parseInt(form.gatewayPort.trim(), 10),
          authConfigRef: form.authConfigRef.trim(),
        }),
      });
      setShowCreate(false);
      await loadList();
      setSelectedId(res.device.id);
      setTab('terminal');
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to create virtual device.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    setBusy(true);
    onError(null);
    try {
      await apiRequest(`/api/v1/virtual/devices/${encodeURIComponent(selectedId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: editForm.displayName.trim(),
          firmwareVersion: editForm.firmwareVersion.trim(),
          deviceIp: editForm.deviceIp.trim(),
          wifiNetworkName: editForm.wifiNetworkName.trim(),
          gatewayHost: editForm.gatewayHost.trim(),
          gatewayPort: Number.parseInt(editForm.gatewayPort.trim(), 10),
          authConfigRef: editForm.authConfigRef.trim(),
        }),
      });
      await Promise.all([loadList(), loadDetail(selectedId)]);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to save device configuration.');
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (path: string, method = 'POST', body?: unknown) => {
    setBusy(true);
    onError(null);
    try {
      const res = await apiRequest<Record<string, unknown>>(path, {
        method,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      await Promise.all([loadList(), loadDetail(selectedId)]);
      return res;
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Action failed.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    onError(null);
    try {
      await apiRequest(`/api/v1/virtual/devices/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (selectedId === id) {
        setSelectedId(null);
        setDetail(null);
      }
      await loadList();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to delete virtual device.');
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async (payload: {
    employeeId: string;
    direction: 'IN' | 'OUT';
    timestamp?: string;
    deviceTimestamp?: string;
    scenario: string;
  }) => {
    if (!selectedId) return null;
    const res = await runAction(
      `/api/v1/virtual/devices/${encodeURIComponent(selectedId)}/scan`,
      'POST',
      payload,
    );
    if (!res) return null;
    return {
      attendance: res.attendance as VirtualAttendanceItem,
      log: res.log as VirtualCommLogItem,
    };
  };

  if (simulatorDisabled) {
    return (
      <section className="rounded-lg border border-zinc-800 bg-[#111113] p-6 text-xs text-zinc-400">
        Virtual device simulation is disabled in production environments.
      </section>
    );
  }

  const activeDevice = detail?.device || null;
  const communications = detail?.communications || [];
  const attendance = detail?.attendance || [];
  const commands = detail?.commands || [];
  const pipeline = detail?.pipeline || [];

  return (
    <div className="space-y-6">
      {/* Virtual Device List Header */}
      <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Virtual eSSL K30 Pro Terminals</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Isolated simulation instances using synthetic ADMS requests. Real K30 Pro protocol compatibility remains Unknown – Unverified.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New Virtual K30 Pro
          </button>
        </div>

        {loadingList ? (
          <div className="px-5 py-6 text-xs text-zinc-500">Loading virtual terminals...</div>
        ) : devices.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <p className="text-xs text-zinc-400">
              No virtual eSSL K30 Pro terminals configured yet.
            </p>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="mt-3 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-800"
            >
              Create Main Entrance Terminal
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Terminal</th>
                  <th className="px-4 py-2.5 font-medium">Model</th>
                  <th className="px-4 py-2.5 font-medium">Serial (Simulated)</th>
                  <th className="px-4 py-2.5 font-medium">Wi-Fi</th>
                  <th className="px-4 py-2.5 font-medium">Lifecycle</th>
                  <th className="px-4 py-2.5 font-medium">Gateway Link</th>
                  <th className="px-5 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {devices.map((item) => {
                  const selected = item.id === selectedId;
                  return (
                    <tr
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      className={`cursor-pointer transition-colors ${
                        selected ? 'bg-zinc-800/50' : 'hover:bg-zinc-900/50'
                      }`}
                    >
                      <td className="px-5 py-3 text-zinc-100 font-medium whitespace-nowrap">
                        {item.displayName}
                      </td>
                      <td className="px-4 py-3 text-zinc-300 whitespace-nowrap">
                        {item.manufacturer} {item.model}
                      </td>
                      <td className="px-4 py-3 font-mono text-amber-400 whitespace-nowrap">
                        {item.serialNumber}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusText
                          value={item.wifiState === 'CONNECTED' ? 'CONNECTED' : 'OFFLINE'}
                          label={item.wifiState === 'CONNECTED' ? item.wifiNetworkName : 'Disconnected'}
                        />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusText
                          value={item.lifecycleState === 'RUNNING' ? 'RUNNING' : 'UNKNOWN'}
                          label={item.lifecycleState === 'RUNNING' ? 'Running' : 'Stopped'}
                        />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusText
                          value={
                            item.connectionState === 'CONNECTED'
                              ? 'CONNECTED'
                              : item.connectionState === 'ERROR'
                                ? 'ERROR'
                                : 'UNKNOWN'
                          }
                          label={
                            item.connectionState === 'CONNECTED'
                              ? 'Connected'
                              : item.connectionState === 'ERROR'
                                ? 'Error'
                                : 'Disconnected'
                          }
                        />
                      </td>
                      <td
                        className="px-5 py-3 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-2">
                          {item.lifecycleState === 'STOPPED' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void runAction(`/api/v1/virtual/devices/${item.id}/start`)
                              }
                              className="text-blue-400 hover:text-blue-300"
                            >
                              Start
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void runAction(`/api/v1/virtual/devices/${item.id}/stop`)
                              }
                              className="text-zinc-300 hover:text-zinc-100"
                            >
                              Stop
                            </button>
                          )}
                          <span className="text-zinc-700" aria-hidden="true">·</span>
                          {item.connectionState !== 'CONNECTED' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void runAction(`/api/v1/virtual/devices/${item.id}/connect`)
                              }
                              className="text-emerald-400 hover:text-emerald-300"
                            >
                              Connect
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void runAction(`/api/v1/virtual/devices/${item.id}/disconnect`)
                              }
                              className="text-amber-400 hover:text-amber-300"
                            >
                              Disconnect
                            </button>
                          )}
                          <span className="text-zinc-700" aria-hidden="true">·</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDelete(item.id)}
                            className="text-rose-400 hover:text-rose-300"
                            aria-label={`Delete ${item.displayName}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Active Virtual Device Workspace */}
      {activeDevice && (
        <div className="space-y-5">
          {/* Segmented Tab Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
            <div className="flex flex-wrap items-center gap-1 rounded-md border border-zinc-800 bg-[#0d0d0f] p-1">
              {DETAIL_TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`rounded px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    tab === item.id
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void loadDetail(activeDevice.id)}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#111113] px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh State
            </button>
          </div>

          {tab === 'terminal' && (
            <K30ProTerminalPanel
              device={activeDevice}
              employees={employees}
              recentAttendance={attendance}
              lastLog={communications[0] || null}
              busy={busy}
              onStart={async () => {
                await runAction(`/api/v1/virtual/devices/${activeDevice.id}/start`);
              }}
              onScan={handleScan}
            />
          )}

          {tab === 'overview' && (
            <div className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
                  <div className="text-xs text-zinc-400">Simulated Serial</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-amber-400">
                    {activeDevice.serialNumber}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-500">
                    {activeDevice.manufacturer} {activeDevice.model} · {activeDevice.connectivity}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
                  <div className="text-xs text-zinc-400">Wi-Fi Simulation</div>
                  <div className="mt-1 text-sm font-semibold">
                    <StatusText
                      value={activeDevice.wifiState === 'CONNECTED' ? 'CONNECTED' : 'OFFLINE'}
                      label={
                        activeDevice.wifiState === 'CONNECTED'
                          ? `${activeDevice.wifiNetworkName} (Simulated)`
                          : 'Wi-Fi Disconnected'
                      }
                    />
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-zinc-500 tabular-nums">
                    Device {activeDevice.deviceIp} → {activeDevice.gatewayHost}:{activeDevice.gatewayPort}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
                  <div className="text-xs text-zinc-400">Communication Failures</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-zinc-100 tabular-nums">
                    {activeDevice.failureCount}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-500 truncate">
                    {activeDevice.lastError || 'No active errors'}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
                  <div className="text-xs text-zinc-400">Last Successful Exchange</div>
                  <div className="mt-1 font-mono text-xs text-zinc-200 tabular-nums">
                    {formatTimestamp(activeDevice.lastSuccessfulCommunicationAt)}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-500">
                    Hardware protocol: {activeDevice.hardwareProtocolStatus}
                  </div>
                </div>
              </div>

              {/* End-to-End Pipeline Lifecycle */}
              <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-5 py-3">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-100">
                      End-to-End Gateway Pipeline (Simulated Events)
                    </h3>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      SQLite ingestion → Async event processing → Outbound Ping mock delivery.
                    </p>
                  </div>
                  <div className="text-xs text-zinc-400">
                    Mock Ping:{' '}
                    <StatusText
                      value={mockPing.enabled ? (mockPing.available ? 'OK' : 'FAILED') : 'UNKNOWN'}
                      label={
                        mockPing.enabled
                          ? mockPing.available
                            ? 'Available'
                            : `Fault: ${mockPing.mode}`
                          : 'External / Inactive'
                      }
                    />
                  </div>
                </div>
                {pipeline.length === 0 ? (
                  <p className="px-5 py-6 text-xs text-zinc-500">
                    No persisted gateway events for {activeDevice.serialNumber} yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-800 text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5 font-medium">Received</th>
                          <th className="px-4 py-2.5 font-medium">Origin</th>
                          <th className="px-4 py-2.5 font-medium">Event ID</th>
                          <th className="px-4 py-2.5 font-medium">Processing</th>
                          <th className="px-4 py-2.5 font-medium">Ping Delivery</th>
                          <th className="px-5 py-2.5 font-medium">Ping Reference</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/80">
                        {pipeline.map((evt: VirtualPipelineEventItem) => (
                          <tr key={evt.id} className="hover:bg-zinc-900/50">
                            <td className="px-5 py-2.5 font-mono text-zinc-400 tabular-nums whitespace-nowrap">
                              {formatTimestamp(evt.receivedAt)}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-amber-400 uppercase">
                              {evt.eventOrigin}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-zinc-300">
                              {evt.id.slice(0, 12)}…
                            </td>
                            <td className="px-4 py-2.5">
                              <StatusText value={evt.status} />
                            </td>
                            <td className="px-4 py-2.5">
                              <StatusText value={evt.deliveryStatus} />
                            </td>
                            <td className="px-5 py-2.5 font-mono text-zinc-400">
                              {evt.pingResponseReference || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Mock Ping Delivery Ledger */}
              <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
                <div className="border-b border-zinc-800 px-5 py-3">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Mock Ping Server Deliveries
                  </h3>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Development-only mock receiver verifying outbound delivery and idempotency keys.
                  </p>
                </div>
                {mockDeliveries.length === 0 ? (
                  <p className="px-5 py-6 text-xs text-zinc-500">
                    No outbound deliveries have reached the mock Ping server yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-800 text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5 font-medium">Received</th>
                          <th className="px-4 py-2.5 font-medium">Source</th>
                          <th className="px-4 py-2.5 font-medium">Device Serial</th>
                          <th className="px-4 py-2.5 font-medium">Employee</th>
                          <th className="px-4 py-2.5 font-medium">Idempotency Key</th>
                          <th className="px-5 py-2.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/80">
                        {mockDeliveries.slice(0, 15).map((del) => (
                          <tr key={del.id} className="hover:bg-zinc-900/50">
                            <td className="px-5 py-2.5 font-mono text-zinc-400 tabular-nums whitespace-nowrap">
                              {formatTimestamp(del.receivedAt)}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-amber-400">{del.source}</td>
                            <td className="px-4 py-2.5 font-mono text-zinc-300">
                              {del.deviceSerial || '—'}
                            </td>
                            <td className="px-4 py-2.5 text-zinc-200 tabular-nums">
                              {String(del.payload?.employeeIdentifier || '—')}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-zinc-400">
                              {del.idempotencyKey ? `${del.idempotencyKey.slice(0, 18)}…` : '—'}
                            </td>
                            <td className="px-5 py-2.5">
                              <StatusText
                                value={del.duplicate ? 'DUPLICATE' : 'DELIVERED'}
                                label={del.duplicate ? `Duplicate (${del.httpStatus})` : `Accepted (${del.httpStatus})`}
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
          )}

          {tab === 'attendance' && (
            <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
              <div className="border-b border-zinc-800 px-5 py-3">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Simulated Attendance Activity
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  All records below are explicitly labelled SIMULATED and isolated from real employee attendance.
                </p>
              </div>
              {attendance.length === 0 ? (
                <p className="px-5 py-6 text-xs text-zinc-500">
                  No simulated attendance events recorded for this terminal yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-800 text-zinc-400">
                      <tr>
                        <th className="px-5 py-2.5 font-medium">Event Time</th>
                        <th className="px-4 py-2.5 font-medium">Employee</th>
                        <th className="px-4 py-2.5 font-medium">Direction</th>
                        <th className="px-4 py-2.5 font-medium">Stamp</th>
                        <th className="px-4 py-2.5 font-medium">Origin</th>
                        <th className="px-4 py-2.5 font-medium">HTTP</th>
                        <th className="px-4 py-2.5 font-medium">Outcome</th>
                        <th className="px-5 py-2.5 font-medium">Gateway Event</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/80">
                      {attendance.map((row) => (
                        <tr key={row.id} className="hover:bg-zinc-900/50">
                          <td className="px-5 py-2.5 font-mono text-zinc-400 tabular-nums whitespace-nowrap">
                            {formatTimestamp(row.eventTimestamp)}
                          </td>
                          <td className="px-4 py-2.5 text-zinc-200 whitespace-nowrap">
                            {row.employeeId} – {row.employeeName}
                          </td>
                          <td className="px-4 py-2.5 text-zinc-300">{row.direction}</td>
                          <td className="px-4 py-2.5 font-mono text-zinc-400 tabular-nums">
                            {row.stamp || '—'}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-amber-400">{row.source}</td>
                          <td className="px-4 py-2.5 font-mono text-zinc-300 tabular-nums">
                            {row.httpStatus ?? '—'}
                          </td>
                          <td className="px-4 py-2.5">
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
                          <td className="px-5 py-2.5 font-mono text-zinc-400">
                            {row.gatewayEventId ? `${row.gatewayEventId.slice(0, 12)}…` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {tab === 'comms' && (
            <section className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
              <div className="border-b border-zinc-800 px-5 py-3">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Live Communication Console
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Actual outbound requests transmitted by {activeDevice.serialNumber} and actual responses returned by the gateway. Sensitive headers are redacted.
                </p>
              </div>
              {communications.length === 0 ? (
                <p className="px-5 py-6 text-xs text-zinc-500">
                  No requests recorded yet. Connect the terminal or scan a fingerprint to inspect live HTTP traffic.
                </p>
              ) : (
                <div className="divide-y divide-zinc-800/80">
                  {communications.map((log) => {
                    const expanded = expandedCommId === log.id;
                    return (
                      <div key={log.id}>
                        <button
                          type="button"
                          onClick={() => setExpandedCommId(expanded ? null : log.id)}
                          className="flex w-full items-center gap-3 px-5 py-3 text-left text-xs hover:bg-zinc-900/60"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                          )}
                          <span className="font-mono text-zinc-400 tabular-nums shrink-0">
                            {formatTimestamp(log.timestamp)}
                          </span>
                          <span className="font-mono font-semibold text-blue-400 shrink-0">
                            {log.method}
                          </span>
                          <span className="font-mono text-zinc-200 truncate flex-1">
                            {log.endpoint}
                          </span>
                          <span className="hidden sm:inline text-zinc-500 shrink-0">
                            {log.scenario}
                          </span>
                          <span className="font-mono text-zinc-400 tabular-nums shrink-0">
                            {log.durationMs ?? 0} ms
                          </span>
                          <StatusText
                            value={log.success ? 'OK' : 'FAILED'}
                            label={log.responseStatus ? `HTTP ${log.responseStatus}` : 'Error'}
                          />
                        </button>

                        {expanded && (
                          <div className="grid gap-4 border-t border-zinc-800/60 bg-[#0b0b0e] px-5 py-4 text-xs lg:grid-cols-2">
                            <div className="space-y-3">
                              <div className="grid grid-cols-2 gap-2 text-[11px]">
                                <div>
                                  <span className="text-zinc-500">Source: </span>
                                  <span className="font-mono text-zinc-300">{log.source}</span>
                                </div>
                                <div>
                                  <span className="text-zinc-500">Destination: </span>
                                  <span className="font-mono text-zinc-300">{log.destination}</span>
                                </div>
                                <div>
                                  <span className="text-zinc-500">Serial: </span>
                                  <span className="font-mono text-amber-400">{log.deviceSerial}</span>
                                </div>
                                <div>
                                  <span className="text-zinc-500">Operation: </span>
                                  <span className="font-mono text-zinc-300">{log.operation}</span>
                                </div>
                              </div>

                              <div>
                                <div className="mb-1 text-[11px] font-medium text-zinc-400">
                                  Request Headers (Redacted)
                                </div>
                                <pre className="max-h-40 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-zinc-300">
                                  {formatJson(log.requestHeaders)}
                                </pre>
                              </div>

                              <div>
                                <div className="mb-1 text-[11px] font-medium text-zinc-400">
                                  Request Payload
                                </div>
                                <pre className="max-h-40 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-zinc-300">
                                  {log.requestPayload || '— (empty body)'}
                                </pre>
                              </div>
                            </div>

                            <div className="space-y-3">
                              <div>
                                <div className="mb-1 text-[11px] font-medium text-zinc-400">
                                  Gateway Response Body
                                </div>
                                <pre className="max-h-56 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-zinc-300">
                                  {formatJson(log.responseBody ?? log.errorMessage)}
                                </pre>
                              </div>
                              {log.errorMessage && (
                                <div className="rounded border border-rose-900/60 bg-rose-950/25 px-3 py-2 text-[11px] text-rose-300">
                                  {log.errorMessage}
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {tab === 'commands' && (
            <section className="space-y-5">
              <div className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
                <h3 className="text-sm font-semibold text-zinc-100">Command Polling & Callback</h3>
                <p className="mt-1 text-xs text-zinc-400">
                  Real eSSL K30 Pro command formats and binary packets have not been verified. Controls below execute only the synthetic ADMS{' '}
                  <span className="font-mono text-zinc-300">/iclock/getrequest</span> and{' '}
                  <span className="font-mono text-zinc-300">/iclock/devicecmd</span> endpoints without fabricating command execution.
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(`/api/v1/virtual/devices/${activeDevice.id}/poll-commands`)
                    }
                    className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
                  >
                    Poll Commands (/iclock/getrequest)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(`/api/v1/virtual/devices/${activeDevice.id}/command-callback`, 'POST', {
                        commandType: 'DIAGNOSTIC_ACK',
                      })
                    }
                    className="rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
                  >
                    Send Diagnostic Callback (/iclock/devicecmd)
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
                <div className="border-b border-zinc-800 px-5 py-3">
                  <h3 className="text-sm font-semibold text-zinc-100">Command Monitor History</h3>
                </div>
                {commands.length === 0 ? (
                  <p className="px-5 py-6 text-xs text-zinc-500">
                    No command callbacks recorded yet. Gateway currently queues 0 verified K30 Pro commands.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-800 text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5 font-medium">Timestamp</th>
                          <th className="px-4 py-2.5 font-medium">Command</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                          <th className="px-5 py-2.5 font-medium">Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/80">
                        {commands.map((cmd: VirtualCommandItem) => (
                          <tr key={cmd.id} className="hover:bg-zinc-900/50">
                            <td className="px-5 py-2.5 font-mono text-zinc-400 tabular-nums whitespace-nowrap">
                              {formatTimestamp(cmd.createdAt)}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-zinc-200">
                              {cmd.commandType}
                            </td>
                            <td className="px-4 py-2.5">
                              <StatusText value={cmd.status} />
                            </td>
                            <td className="px-5 py-2.5 text-zinc-400">{cmd.note || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}

          {tab === 'settings' && (
            <div className="grid gap-5 lg:grid-cols-2 items-start">
              {/* Configuration Form */}
              <form
                onSubmit={(e) => void handleSaveSettings(e)}
                className="rounded-lg border border-zinc-800 bg-[#111113] p-5 space-y-4"
              >
                <h3 className="text-sm font-semibold text-zinc-100">Connection & Identity Settings</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="block text-xs text-zinc-400">Device Name</label>
                    <input
                      required
                      value={editForm.displayName}
                      onChange={(e) => setEditForm((p) => ({...p, displayName: e.target.value}))}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400">Serial Number (Read-only)</label>
                    <input
                      readOnly
                      value={editForm.serialNumber}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-zinc-900/60 px-3 py-2 font-mono text-xs text-amber-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400">Firmware Version</label>
                    <input
                      value={editForm.firmwareVersion}
                      onChange={(e) => setEditForm((p) => ({...p, firmwareVersion: e.target.value}))}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400">Simulated Wi-Fi Network</label>
                    <input
                      value={editForm.wifiNetworkName}
                      onChange={(e) => setEditForm((p) => ({...p, wifiNetworkName: e.target.value}))}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400">Device IP Address</label>
                    <input
                      required
                      value={editForm.deviceIp}
                      onChange={(e) => setEditForm((p) => ({...p, deviceIp: e.target.value}))}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400">Gateway Host</label>
                    <input
                      required
                      value={editForm.gatewayHost}
                      onChange={(e) => setEditForm((p) => ({...p, gatewayHost: e.target.value}))}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400">Gateway Port</label>
                    <input
                      required
                      type="number"
                      min={1}
                      max={65535}
                      value={editForm.gatewayPort}
                      onChange={(e) => setEditForm((p) => ({...p, gatewayPort: e.target.value}))}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs text-zinc-400">Authentication Reference</label>
                    <input
                      value={editForm.authConfigRef}
                      onChange={(e) => setEditForm((p) => ({...p, authConfigRef: e.target.value}))}
                      className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
                  >
                    Save Configuration
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(`/api/v1/virtual/devices/${activeDevice.id}/rotate-key`)
                    }
                    className="rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
                  >
                    Rotate Simulation Key
                  </button>
                </div>
              </form>

              {/* Fault Injection Controls */}
              <div className="space-y-5">
                <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Wi-Fi & Network Fault Simulation
                  </h3>
                  <p className="text-xs text-zinc-400">
                    Active state: <span className="font-mono text-zinc-200">{activeDevice.networkFault}</span>. No actual physical Wi-Fi interface is modified.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      {fault: 'NONE', label: 'Restore Connection'},
                      {fault: 'WIFI_DISCONNECTED', label: 'Wi-Fi Disconnected'},
                      {fault: 'GATEWAY_UNREACHABLE', label: 'Gateway Unreachable'},
                      {fault: 'TIMEOUT', label: 'Request Timeout'},
                    ].map((opt) => (
                      <button
                        key={opt.fault}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            `/api/v1/virtual/devices/${activeDevice.id}/fault`,
                            'POST',
                            {fault: opt.fault},
                          )
                        }
                        className={`rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
                          activeDevice.networkFault === opt.fault
                            ? 'border-blue-500/70 bg-blue-950/30 text-blue-300'
                            : 'border-zinc-800 bg-[#09090b] text-zinc-300 hover:bg-zinc-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Gateway & Ping Failure Scenarios
                  </h3>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3 text-xs">
                    <div>
                      <div className="text-zinc-200 font-medium">Gateway Device Status</div>
                      <div className="text-zinc-500">
                        {activeDevice.gatewayRegistrationDisabled
                          ? 'Disabled — gateway rejects scans with HTTP 403.'
                          : 'Enabled — gateway accepts authenticated scans.'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          `/api/v1/virtual/devices/${activeDevice.id}/gateway-disabled`,
                          'POST',
                          {disabled: !activeDevice.gatewayRegistrationDisabled},
                        )
                      }
                      className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                    >
                      {activeDevice.gatewayRegistrationDisabled ? 'Enable Device' : 'Disable Device'}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="text-zinc-200 font-medium">Mock Ping Server</div>
                      <div className="text-zinc-500">
                        {!mockPing.enabled
                          ? 'Mock server is not active in this environment.'
                          : mockPing.available
                            ? 'Accepting outbound attendance deliveries (HTTP 202).'
                            : `Simulating outage (${mockPing.mode}). Events queue for retry.`}
                      </div>
                    </div>
                    {mockPing.enabled && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction('/api/v1/virtual/mock-ping/state', 'POST', {
                            mode: mockPing.available ? 'server_error' : 'accept',
                          })
                        }
                        className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                      >
                        {mockPing.available ? 'Simulate Ping Outage' : 'Restore Ping Server'}
                      </button>
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create Virtual Device Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-lg border border-zinc-800 bg-[#111113] p-6">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-sm font-semibold text-zinc-100">
                Create Virtual eSSL K30 Pro
              </h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                aria-label="Close dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreate(e)} className="mt-4 space-y-3 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-zinc-400">Device Name</label>
                  <input
                    required
                    value={form.displayName}
                    onChange={(e) => setForm((p) => ({...p, displayName: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Manufacturer / Model</label>
                  <input
                    readOnly
                    value="eSSL K30 Pro"
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-zinc-400"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Connectivity</label>
                  <input
                    readOnly
                    value="Built-in Wi-Fi"
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-zinc-400"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Serial Number (Simulated)</label>
                  <input
                    required
                    value={form.serialNumber}
                    onChange={(e) => setForm((p) => ({...p, serialNumber: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-amber-400 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Firmware Version</label>
                  <input
                    value={form.firmwareVersion}
                    onChange={(e) => setForm((p) => ({...p, firmwareVersion: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Device IP Address</label>
                  <input
                    required
                    value={form.deviceIp}
                    onChange={(e) => setForm((p) => ({...p, deviceIp: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Simulated Wi-Fi Name</label>
                  <input
                    value={form.wifiNetworkName}
                    onChange={(e) => setForm((p) => ({...p, wifiNetworkName: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Gateway Host</label>
                  <input
                    required
                    value={form.gatewayHost}
                    onChange={(e) => setForm((p) => ({...p, gatewayHost: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400">Gateway Port</label>
                  <input
                    required
                    type="number"
                    min={1}
                    max={65535}
                    value={form.gatewayPort}
                    onChange={(e) => setForm((p) => ({...p, gatewayPort: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-zinc-400">Authentication Reference</label>
                  <input
                    value={form.authConfigRef}
                    onChange={(e) => setForm((p) => ({...p, authConfigRef: e.target.value}))}
                    className="mt-1 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded border border-zinc-800 bg-[#09090b] px-3 py-2 text-[11px] text-zinc-400">
                Communication protocol: <span className="text-zinc-200">Unknown – Unverified</span> (uses Synthetic ADMS simulation adapter). Stored strictly separate from physical devices.
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-md border border-zinc-700 px-4 py-2 text-xs text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
                >
                  Create Virtual Device
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
