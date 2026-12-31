import {useState} from 'react';
import type {FormEvent} from 'react';
import {Plus, X} from 'lucide-react';
import {apiRequest} from '../lib/api';
import {formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {DeviceItem} from '../types/gateway';

interface DevicesViewProps {
  devices: DeviceItem[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onError: (msg: string | null) => void;
}

interface DeviceFormState {
  displayName: string;
  serialNumber: string;
  manufacturer: string;
  model: string;
  firmwareVersion: string;
  protocol: 'unknown' | 'adms' | 'tcp';
  host: string;
  port: string;
  connectionTimeoutMs: string;
  authConfigRef: string;
}

const EMPTY_FORM: DeviceFormState = {
  displayName: '',
  serialNumber: '',
  manufacturer: 'eSSL',
  model: '',
  firmwareVersion: '',
  protocol: 'unknown',
  host: '',
  port: '',
  connectionTimeoutMs: '5000',
  authConfigRef: '',
};

export function DevicesView({devices, loading, onRefresh, onError}: DevicesViewProps) {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedDevice, setSelectedDevice] = useState<DeviceItem | null>(null);
  const [form, setForm] = useState<DeviceFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [originFilter, setOriginFilter] = useState<'all' | 'physical' | 'virtual'>('all');

  const filteredDevices = devices.filter((device) => {
    const origin = device.deviceOrigin === 'virtual' ? 'virtual' : 'physical';
    if (originFilter === 'all') return true;
    return origin === originFilter;
  });

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setShowForm(true);
  };

  const openEdit = (device: DeviceItem) => {
    setEditingId(device.deviceId);
    setForm({
      displayName: device.displayName || '',
      serialNumber: device.serialNumber || device.deviceId,
      manufacturer: device.manufacturer || '',
      model: device.model || '',
      firmwareVersion: device.firmwareVersion || '',
      protocol: device.protocol || 'unknown',
      host: device.networkConfig.host || '',
      port: device.networkConfig.port ? String(device.networkConfig.port) : '',
      connectionTimeoutMs: device.networkConfig.connectionTimeoutMs
        ? String(device.networkConfig.connectionTimeoutMs)
        : '5000',
      authConfigRef: '',
    });
    setFormError(null);
    setShowForm(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const payload: Record<string, unknown> = {
        displayName: form.displayName || null,
        manufacturer: form.manufacturer || null,
        model: form.model || null,
        firmwareVersion: form.firmwareVersion || null,
        protocol: form.protocol,
        networkConfig: {
          host: form.host.trim() || null,
          port: form.port.trim() ? Number.parseInt(form.port.trim(), 10) : null,
          connectionTimeoutMs: form.connectionTimeoutMs.trim()
            ? Number.parseInt(form.connectionTimeoutMs.trim(), 10)
            : null,
        },
      };
      if (form.authConfigRef.trim()) {
        payload.authConfigRef = form.authConfigRef.trim();
      }

      if (editingId) {
        await apiRequest(`/api/v1/devices/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest('/api/v1/devices', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            serialNumber: form.serialNumber.trim(),
          }),
        });
      }

      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      await onRefresh();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to save device.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (device: DeviceItem) => {
    setTogglingId(device.deviceId);
    onError(null);
    try {
      const nextStatus = device.registrationStatus === 'ENABLED' ? 'DISABLED' : 'ENABLED';
      await apiRequest(`/api/v1/devices/${encodeURIComponent(device.deviceId)}`, {
        method: 'PATCH',
        body: JSON.stringify({registrationStatus: nextStatus}),
      });
      await onRefresh();
      if (selectedDevice && selectedDevice.deviceId === device.deviceId) {
        setSelectedDevice({...selectedDevice, registrationStatus: nextStatus});
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to update device status.');
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-zinc-400">
            Physical and virtual devices registered with the gateway. Virtual terminals are automatically synced from Virtual Devices and labelled <span className="font-mono text-amber-400">VIRTUAL</span>.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <select
            aria-label="Filter devices by origin"
            value={originFilter}
            onChange={(e) => setOriginFilter(e.target.value as 'all' | 'physical' | 'virtual')}
            className="rounded-md border border-zinc-800 bg-[#111113] px-3 py-2 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All origins ({devices.length})</option>
            <option value="physical">
              Physical ({devices.filter((d) => d.deviceOrigin !== 'virtual').length})
            </option>
            <option value="virtual">
              Virtual ({devices.filter((d) => d.deviceOrigin === 'virtual').length})
            </option>
          </select>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Register device
          </button>
        </div>
      </div>

      {showForm && (
        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
          <div className="mb-4 flex items-center justify-between border-b border-zinc-800 pb-3">
            <h2 className="text-sm font-semibold text-zinc-100">
              {editingId ? `Edit device · ${editingId}` : 'Register biometric device'}
            </h2>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {formError && (
            <div role="alert" className="mb-4 rounded border border-rose-900/70 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
              {formError}
            </div>
          )}

          <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block text-xs">
              <span className="text-zinc-400">Device name</span>
              <input
                type="text"
                value={form.displayName}
                onChange={(e) => setForm({...form, displayName: e.target.value})}
                placeholder="Main Entrance Terminal"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">Serial number *</span>
              <input
                type="text"
                required
                disabled={Boolean(editingId)}
                value={form.serialNumber}
                onChange={(e) => setForm({...form, serialNumber: e.target.value})}
                placeholder="WL20-SN-001"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 disabled:opacity-60 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">Manufacturer</span>
              <input
                type="text"
                value={form.manufacturer}
                onChange={(e) => setForm({...form, manufacturer: e.target.value})}
                placeholder="eSSL"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">Model</span>
              <input
                type="text"
                value={form.model}
                onChange={(e) => setForm({...form, model: e.target.value})}
                placeholder="WL20 WiFi or K30 Pro"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">Firmware version</span>
              <input
                type="text"
                value={form.firmwareVersion}
                onChange={(e) => setForm({...form, firmwareVersion: e.target.value})}
                placeholder="Verify on physical device"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">Communication protocol</span>
              <select
                value={form.protocol}
                onChange={(e) =>
                  setForm({...form, protocol: e.target.value as 'unknown' | 'adms' | 'tcp'})
                }
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="unknown">Unknown (unverified)</option>
                <option value="adms">ADMS HTTP push</option>
                <option value="tcp">Direct TCP/IP</option>
              </select>
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">
                Host / IP address {form.protocol === 'tcp' ? '*' : '(optional)'}
              </span>
              <input
                type="text"
                required={form.protocol === 'tcp'}
                value={form.host}
                onChange={(e) => setForm({...form, host: e.target.value})}
                placeholder="192.168.1.50"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">
                TCP port {form.protocol === 'tcp' ? '*' : '(optional)'}
              </span>
              <input
                type="number"
                min={1}
                max={65535}
                required={form.protocol === 'tcp'}
                value={form.port}
                onChange={(e) => setForm({...form, port: e.target.value})}
                placeholder="Explicit port (no default)"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block text-xs">
              <span className="text-zinc-400">Auth key reference (non-secret)</span>
              <input
                type="text"
                value={form.authConfigRef}
                onChange={(e) => setForm({...form, authConfigRef: e.target.value})}
                placeholder="key-store:device-id"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <div className="sm:col-span-2 lg:col-span-3 flex items-center justify-end gap-3 border-t border-zinc-800 pt-4">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-md border border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
              >
                {saving ? 'Saving...' : editingId ? 'Save changes' : 'Register device'}
              </button>
            </div>
          </form>
        </section>
      )}

      <div className="rounded-lg border border-zinc-800 bg-[#111113]">
        {loading && devices.length === 0 ? (
          <div className="p-6 space-y-3">
            {Array.from({length: 3}).map((_, idx) => (
              <div key={idx} className="h-10 animate-pulse rounded bg-zinc-900" />
            ))}
          </div>
        ) : filteredDevices.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-zinc-200">
              {devices.length === 0
                ? 'No biometric devices registered'
                : `No ${originFilter} devices registered`}
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              {devices.length === 0
                ? 'Register a physical terminal serial number or create a virtual K30 Pro terminal under Virtual Devices.'
                : 'Switch the origin filter to view all registered devices.'}
            </p>
            {devices.length === 0 && (
              <button
                type="button"
                onClick={openCreate}
                className="mt-4 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Register first device
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Device</th>
                  <th className="px-3 py-3 font-medium">Origin</th>
                  <th className="px-3 py-3 font-medium">Serial number</th>
                  <th className="px-3 py-3 font-medium">Model / Firmware</th>
                  <th className="px-3 py-3 font-medium">Protocol</th>
                  <th className="px-3 py-3 font-medium">Network</th>
                  <th className="px-3 py-3 font-medium">Registration</th>
                  <th className="px-3 py-3 font-medium">Connectivity</th>
                  <th className="px-3 py-3 font-medium">Last communication</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {filteredDevices.map((device) => (
                  <tr key={device.deviceId} className="hover:bg-zinc-900/60">
                    <td className="px-4 py-3 text-zinc-100 whitespace-nowrap">
                      {device.displayName || device.deviceId}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={
                          device.deviceOrigin === 'virtual'
                            ? 'font-mono text-[10px] font-semibold tracking-wider text-amber-400'
                            : 'font-mono text-[10px] font-semibold tracking-wider text-zinc-400'
                        }
                      >
                        {device.deviceOrigin === 'virtual' ? 'VIRTUAL' : 'PHYSICAL'}
                      </span>
                    </td>
                    <td className="px-3 py-3 font-mono text-zinc-300 whitespace-nowrap">
                      {device.serialNumber || '—'}
                    </td>
                    <td className="px-3 py-3 text-zinc-300 whitespace-nowrap">
                      <span>{device.model || 'Unverified model'}</span>
                      <span className="mx-1.5 text-zinc-600">·</span>
                      <span className="font-mono text-zinc-500">{device.firmwareVersion || 'FW unknown'}</span>
                    </td>
                    <td className="px-3 py-3 font-mono uppercase text-zinc-300 whitespace-nowrap">
                      {device.protocol}
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {device.networkConfig.host
                        ? `${device.networkConfig.host}${device.networkConfig.port ? `:${device.networkConfig.port}` : ''}`
                        : 'DHCP / Push'}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <StatusText value={device.registrationStatus} />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <StatusText value={device.connectivityStatus} />
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {formatTimestamp(device.lastCommunicationAt)}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-3">
                      <button
                        type="button"
                        onClick={() => setSelectedDevice(device)}
                        className="text-zinc-300 hover:text-white"
                      >
                        Details
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(device)}
                        className="text-blue-400 hover:text-blue-300"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={togglingId === device.deviceId}
                        onClick={() => void handleToggleStatus(device)}
                        className={
                          device.registrationStatus === 'ENABLED'
                            ? 'text-amber-400 hover:text-amber-300 disabled:opacity-50'
                            : 'text-emerald-400 hover:text-emerald-300 disabled:opacity-50'
                        }
                      >
                        {device.registrationStatus === 'ENABLED' ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedDevice && (
        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
          <div className="mb-4 flex items-center justify-between border-b border-zinc-800 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                {selectedDevice.displayName || selectedDevice.deviceId}
              </h3>
              <p className="mt-0.5 font-mono text-xs text-zinc-500">
                Serial {selectedDevice.serialNumber || '—'} · Protocol {selectedDevice.protocol} · Adapter verification {selectedDevice.adapterVerificationStatus}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDevice(null)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close device details"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <dl className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-zinc-500">Origin</dt>
              <dd className="mt-1 font-mono text-xs font-semibold">
                <span
                  className={
                    selectedDevice.deviceOrigin === 'virtual' ? 'text-amber-400' : 'text-zinc-300'
                  }
                >
                  {selectedDevice.deviceOrigin === 'virtual' ? 'VIRTUAL (SIMULATED)' : 'PHYSICAL'}
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500">Manufacturer</dt>
              <dd className="mt-1 text-zinc-200">{selectedDevice.manufacturer || '—'}</dd>
            </div>
            <div>
              <dt className="text-zinc-500">Reachability</dt>
              <dd className="mt-1">
                <StatusText value={selectedDevice.reachability} />
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500">Auth key reference</dt>
              <dd className="mt-1 text-zinc-200">
                {selectedDevice.hasAuthConfigRef ? 'Configured (hidden)' : 'Not configured'}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500">Last upload</dt>
              <dd className="mt-1 font-mono tabular-nums text-zinc-200">
                {formatTimestamp(selectedDevice.lastSuccessfulUploadAt)}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500">Last event ID</dt>
              <dd className="mt-1 font-mono text-zinc-300 truncate">
                {selectedDevice.lastReceivedEventId || '—'}
              </dd>
            </div>
            <div className="sm:col-span-3">
              <dt className="text-zinc-500">Last communication error</dt>
              <dd className="mt-1 font-mono text-rose-400">
                {selectedDevice.lastCommunicationError || 'None recorded'}
              </dd>
            </div>
          </dl>
        </section>
      )}
    </div>
  );
}
