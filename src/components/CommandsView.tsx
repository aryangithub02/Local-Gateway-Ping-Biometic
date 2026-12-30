import {useCallback, useEffect, useState} from 'react';
import {apiRequest, ApiError} from '../lib/api';
import {formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {
  CommandCapability,
  DeviceCommandCapabilities,
  DeviceCommandRecord,
  DeviceItem,
} from '../types/gateway';

interface CommandsViewProps {
  devices: DeviceItem[];
  liveVersion: number;
  onError: (msg: string | null) => void;
}

export function CommandsView({devices, liveVersion, onError}: CommandsViewProps) {
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [caps, setCaps] = useState<DeviceCommandCapabilities | null>(null);
  const [history, setHistory] = useState<DeviceCommandRecord[]>([]);
  const [selectedCommand, setSelectedCommand] = useState<CommandCapability | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{tone: 'amber' | 'red'; text: string} | null>(null);

  useEffect(() => {
    if (!selectedDeviceId && devices.length > 0) {
      setSelectedDeviceId(devices[0].deviceId);
    }
  }, [devices, selectedDeviceId]);

  const loadCapabilities = useCallback(async () => {
    if (!selectedDeviceId) {
      setCaps(null);
      return;
    }
    try {
      const data = await apiRequest<DeviceCommandCapabilities>(
        `/api/v1/devices/${encodeURIComponent(selectedDeviceId)}/commands/capabilities`,
      );
      setCaps(data);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load device capabilities.');
    }
  }, [selectedDeviceId, onError]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiRequest<{items: DeviceCommandRecord[]}>('/api/v1/commands?limit=50');
      setHistory(res.items);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load command history.');
    }
  }, [onError]);

  useEffect(() => {
    void loadCapabilities();
  }, [loadCapabilities]);

  useEffect(() => {
    void loadHistory();
  }, [liveVersion, loadHistory]);

  const handleSubmit = async () => {
    if (!selectedDeviceId || !selectedCommand) return;
    setSubmitting(true);
    setFeedback(null);
    onError(null);
    try {
      await apiRequest('/api/v1/commands', {
        method: 'POST',
        body: JSON.stringify({
          deviceId: selectedDeviceId,
          commandType: selectedCommand.commandType,
          confirmed,
        }),
      });
      await loadHistory();
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        setFeedback({
          tone: 'amber',
          text: 'Command recorded as UNSUPPORTED: physical device protocol support has not been verified yet.',
        });
        await loadHistory();
      } else {
        setFeedback({
          tone: 'red',
          text: error instanceof Error ? error.message : 'Command submission failed.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Command execution</h2>
            <p className="mt-1 text-xs text-zinc-400">
              Only commands verified against physical hardware protocols may be dispatched. Unverified eSSL commands are clearly marked as not verified.
            </p>
          </div>
          <select
            value={selectedDeviceId}
            onChange={(e) => {
              setSelectedDeviceId(e.target.value);
              setSelectedCommand(null);
              setConfirmed(false);
              setFeedback(null);
            }}
            aria-label="Select device"
            className="min-w-[220px] rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
          >
            {devices.length === 0 ? (
              <option value="">No registered devices</option>
            ) : (
              devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.displayName || d.deviceId} ({d.protocol.toUpperCase()})
                </option>
              ))
            )}
          </select>
        </div>

        {!caps ? (
          <div className="py-10 text-center text-xs text-zinc-500">
            Register a biometric device to inspect protocol command capabilities.
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-zinc-400">
              <span>Serial <span className="font-mono text-zinc-200">{caps.serialNumber || '—'}</span></span>
              <span>Model <span className="text-zinc-200">{caps.model || 'Unverified'}</span></span>
              <span>Protocol <span className="font-mono uppercase text-zinc-200">{caps.protocol}</span></span>
              <span>Verification <StatusText value={caps.verificationStatus} /></span>
            </div>

            {feedback && (
              <div
                role="status"
                className={`rounded border px-3 py-2 text-xs ${
                  feedback.tone === 'amber'
                    ? 'border-amber-900/60 bg-amber-950/30 text-amber-300'
                    : 'border-rose-900/60 bg-rose-950/30 text-rose-300'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="py-2.5 pr-4 font-medium">Command</th>
                    <th className="py-2.5 px-3 font-medium">Category</th>
                    <th className="py-2.5 px-3 font-medium">Support</th>
                    <th className="py-2.5 px-3 font-medium">Details</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Select</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {caps.commands.map((cmd) => {
                    const isSelected = selectedCommand?.commandType === cmd.commandType;
                    return (
                      <tr key={cmd.commandType} className={isSelected ? 'bg-zinc-800/50' : 'hover:bg-zinc-900/50'}>
                        <td className="py-2.5 pr-4 text-zinc-200 whitespace-nowrap">
                          {cmd.label}
                          {cmd.disruptive && (
                            <span className="ml-2 text-amber-400">· Requires confirmation</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-zinc-400 whitespace-nowrap">{cmd.category}</td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <StatusText value={cmd.supportStatus} />
                        </td>
                        <td className="py-2.5 px-3 text-zinc-400">{cmd.reason}</td>
                        <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCommand(cmd);
                              setConfirmed(false);
                              setFeedback(null);
                            }}
                            className="text-blue-400 hover:text-blue-300"
                          >
                            {isSelected ? 'Selected' : 'Select'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {selectedCommand && (
              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-800 pt-4">
                <div className="space-y-1 text-xs">
                  <div className="font-medium text-zinc-200">
                    Selected: {selectedCommand.label} ({selectedCommand.commandType})
                  </div>
                  {selectedCommand.disruptive && (
                    <label className="inline-flex items-center gap-2 text-amber-300">
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />
                      Confirm disruptive command request
                    </label>
                  )}
                </div>
                <button
                  type="button"
                  disabled={submitting || (selectedCommand.disruptive && !confirmed)}
                  onClick={() => void handleSubmit()}
                  className="rounded-md bg-zinc-700 px-4 py-2 text-xs font-semibold text-zinc-100 hover:bg-zinc-600 disabled:opacity-50"
                >
                  {submitting ? 'Validating...' : 'Validate & log request'}
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-zinc-800 bg-[#111113]">
        <div className="border-b border-zinc-800 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-zinc-200">Command history</h2>
        </div>
        {history.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-zinc-500">
            No device command requests have been recorded.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Requested</th>
                  <th className="px-3 py-2.5 font-medium">Device</th>
                  <th className="px-3 py-2.5 font-medium">Command</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 font-medium">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {history.map((cmd) => (
                  <tr key={cmd.id} className="hover:bg-zinc-900/60">
                    <td className="px-5 py-2.5 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {formatTimestamp(cmd.createdAt)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                      {cmd.deviceSerial || cmd.deviceId}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-300 whitespace-nowrap">
                      {cmd.commandType}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <StatusText value={cmd.status} />
                    </td>
                    <td className="px-5 py-2.5 text-zinc-400">
                      {cmd.errorMessage || cmd.verificationNote || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
