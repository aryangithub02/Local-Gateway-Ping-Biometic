import {useCallback, useEffect, useState} from 'react';
import {Download, RefreshCw, X} from 'lucide-react';
import {apiRequest, downloadCsv} from '../lib/api';
import {formatBytes, formatJson, formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {AttendanceEventDetail, AttendanceEventListItem} from '../types/gateway';

interface AttendanceEventsViewProps {
  liveVersion: number;
  onError: (msg: string | null) => void;
}

export function AttendanceEventsView({liveVersion, onError}: AttendanceEventsViewProps) {
  const [items, setItems] = useState<AttendanceEventListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<AttendanceEventDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);

  const [device, setDevice] = useState('');
  const [employee, setEmployee] = useState('');
  const [status, setStatus] = useState('');
  const [deliveryStatus, setDeliveryStatus] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [origin, setOrigin] = useState('');

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams({limit: '75'});
    if (device.trim()) params.set('device', device.trim());
    if (employee.trim()) params.set('employee', employee.trim());
    if (status) params.set('status', status);
    if (deliveryStatus) params.set('deliveryStatus', deliveryStatus);
    if (origin) params.set('origin', origin);
    if (fromDate) params.set('from', `${fromDate}T00:00:00.000Z`);
    if (toDate) params.set('to', `${toDate}T23:59:59.999Z`);
    return params.toString();
  }, [device, employee, status, deliveryStatus, origin, fromDate, toDate]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{items: AttendanceEventListItem[]; total: number}>(
        `/api/v1/events?${buildQuery()}`,
      );
      setItems(res.items);
      setTotal(res.total);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load attendance events.');
    } finally {
      setLoading(false);
    }
  }, [buildQuery, onError]);

  useEffect(() => {
    void load();
  }, [liveVersion, device, employee, status, deliveryStatus, origin, fromDate, toDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const inspectEvent = async (eventId: string) => {
    setLoadingDetail(true);
    onError(null);
    try {
      const res = await apiRequest<{event: AttendanceEventDetail}>(
        `/api/v1/events/${encodeURIComponent(eventId)}`,
      );
      setSelected(res.event);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load event details.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleRetryProcessing = async (eventId: string) => {
    setActingId(eventId);
    onError(null);
    try {
      await apiRequest(`/api/v1/events/${encodeURIComponent(eventId)}/retry-processing`, {
        method: 'POST',
      });
      await load();
      if (selected?.id === eventId) {
        await inspectEvent(eventId);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to retry event processing.');
    } finally {
      setActingId(null);
    }
  };

  const handleRetryDelivery = async (eventId: string) => {
    setActingId(eventId);
    onError(null);
    try {
      await apiRequest(`/api/v1/events/${encodeURIComponent(eventId)}/retry-delivery`, {
        method: 'POST',
      });
      await load();
      if (selected?.id === eventId) {
        await inspectEvent(eventId);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to retry cloud delivery.');
    } finally {
      setActingId(null);
    }
  };

  const handleExport = async () => {
    onError(null);
    try {
      await downloadCsv(`/api/v1/events/export?${buildQuery()}`, 'attendance-events.csv');
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to export events.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-[#111113] p-3">
        <input
          type="text"
          value={device}
          onChange={(e) => setDevice(e.target.value)}
          placeholder="Device serial"
          className="w-40 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
        />
        <input
          type="text"
          value={employee}
          onChange={(e) => setEmployee(e.target.value)}
          placeholder="Employee ID"
          className="w-36 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
        />
        <input
          type="date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          aria-label="From date"
          className="rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
        />
        <input
          type="date"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          aria-label="To date"
          className="rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
        />
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Processing status"
          className="rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
        >
          <option value="">All processing</option>
          <option value="PENDING_PROCESSING">Pending</option>
          <option value="PROCESSING">Processing</option>
          <option value="PROCESSED">Processed</option>
          <option value="PROCESSING_FAILED">Failed</option>
        </select>
        <select
          value={deliveryStatus}
          onChange={(e) => setDeliveryStatus(e.target.value)}
          aria-label="Delivery status"
          className="rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
        >
          <option value="">All delivery</option>
          <option value="PENDING_DELIVERY">Pending delivery</option>
          <option value="DELIVERING">Delivering</option>
          <option value="DELIVERED">Delivered</option>
          <option value="DELIVERY_FAILED">Delivery failed</option>
        </select>
        <select
          value={origin}
          onChange={(e) => setOrigin(e.target.value)}
          aria-label="Record origin"
          className="rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
        >
          <option value="">All origins</option>
          <option value="physical">Physical only</option>
          <option value="simulated">Simulated only</option>
        </select>

        <div className="ml-auto flex items-center gap-3">
          <span className="font-mono text-xs tabular-nums text-zinc-500">{total} events</span>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export CSV
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-zinc-800 bg-[#111113]">
        {loading && items.length === 0 ? (
          <div className="p-5 space-y-2">
            {Array.from({length: 4}).map((_, i) => (
              <div key={i} className="h-10 animate-pulse rounded bg-zinc-900" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-zinc-200">No attendance events found</p>
            <p className="mt-1 text-xs text-zinc-500">
              Events appear once biometric devices upload attendance records or filters are cleared.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Event ID</th>
                  <th className="px-3 py-2.5 font-medium">Origin</th>
                  <th className="px-3 py-2.5 font-medium">Device</th>
                  <th className="px-3 py-2.5 font-medium">Employee</th>
                  <th className="px-3 py-2.5 font-medium">Punch time</th>
                  <th className="px-3 py-2.5 font-medium">Verify / Status</th>
                  <th className="px-3 py-2.5 font-medium">Processing</th>
                  <th className="px-3 py-2.5 font-medium">Delivery</th>
                  <th className="px-3 py-2.5 font-medium text-right">Retries</th>
                  <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {items.map((evt) => (
                  <tr key={evt.id} className="hover:bg-zinc-900/60">
                    <td className="px-4 py-2.5 font-mono text-zinc-300 whitespace-nowrap">
                      {evt.id.slice(0, 8)}
                    </td>
                    <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                      <span
                        className={
                          evt.eventOrigin === 'simulated' ? 'text-amber-400' : 'text-zinc-400'
                        }
                      >
                        {evt.eventOrigin === 'simulated' ? 'SIMULATED' : 'PHYSICAL'}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                      {evt.deviceSerial || '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                      {evt.employeeUserId || '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {evt.attendanceTimestamp ? formatTimestamp(evt.attendanceTimestamp) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-zinc-400 whitespace-nowrap">
                      {evt.verificationMethod || '—'}
                      {evt.attendanceStatus ? ` · ${evt.attendanceStatus}` : ''}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <StatusText value={evt.status} />
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <StatusText value={evt.deliveryStatus} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {evt.retryCount}/{evt.maxRetries}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-3">
                      <button
                        type="button"
                        onClick={() => void inspectEvent(evt.id)}
                        className="text-blue-400 hover:text-blue-300"
                      >
                        Inspect
                      </button>
                      {evt.status === 'PROCESSING_FAILED' && evt.retryCount < evt.maxRetries && (
                        <button
                          type="button"
                          disabled={actingId === evt.id}
                          onClick={() => void handleRetryProcessing(evt.id)}
                          className="text-amber-400 hover:text-amber-300 disabled:opacity-50"
                        >
                          Retry processing
                        </button>
                      )}
                      {evt.deliveryStatus === 'DELIVERY_FAILED' &&
                        evt.deliveryAttempts < evt.deliveryMaxAttempts && (
                          <button
                            type="button"
                            disabled={actingId === evt.id}
                            onClick={() => void handleRetryDelivery(evt.id)}
                            className="text-amber-400 hover:text-amber-300 disabled:opacity-50"
                          >
                            Retry sync
                          </button>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(selected || loadingDetail) && (
        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
          {loadingDetail && !selected ? (
            <div className="h-24 animate-pulse rounded bg-zinc-900" />
          ) : selected ? (
            <div className="space-y-4 text-xs">
              <div className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-3">
                <div>
                  <h3 className="font-mono text-sm font-semibold text-zinc-100">{selected.id}</h3>
                  <p className="mt-0.5 text-zinc-400">
                    Received {formatTimestamp(selected.receivedAt)} · Parser {selected.parserName || 'none'} · {formatBytes(selected.payloadBytes)} ({selected.payloadEncoding})
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {selected.status === 'PROCESSING_FAILED' && (
                    <button
                      type="button"
                      disabled={actingId === selected.id}
                      onClick={() => void handleRetryProcessing(selected.id)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Retry processing
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    aria-label="Close event details"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div>
                  <div className="text-zinc-500">Processing status</div>
                  <div className="mt-1"><StatusText value={selected.status} /></div>
                </div>
                <div>
                  <div className="text-zinc-500">Delivery status</div>
                  <div className="mt-1"><StatusText value={selected.deliveryStatus} /></div>
                </div>
                <div>
                  <div className="text-zinc-500">Processing attempts</div>
                  <div className="mt-1 font-mono tabular-nums text-zinc-200">
                    {selected.retryCount} / {selected.maxRetries}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-500">Delivery attempts</div>
                  <div className="mt-1 font-mono tabular-nums text-zinc-200">
                    {selected.deliveryAttempts} / {selected.deliveryMaxAttempts}
                  </div>
                </div>
              </div>

              {(selected.lastError || selected.deliveryLastError) && (
                <div className="rounded border border-rose-900/60 bg-rose-950/30 p-3 font-mono text-rose-300">
                  {selected.lastError && <div>Processing error: {selected.lastError}</div>}
                  {selected.deliveryLastError && <div>Delivery error: {selected.deliveryLastError}</div>}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div>
                  <div className="mb-1 text-zinc-400">Normalized records</div>
                  <pre className="max-h-56 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-3 font-mono text-[11px] text-zinc-300">
                    {formatJson(selected.normalizedEvents)}
                  </pre>
                </div>
                <div>
                  <div className="mb-1 text-zinc-400">Original raw payload (redacted)</div>
                  <pre className="max-h-56 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-3 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap">
                    {formatJson(selected.rawPayload)}
                  </pre>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
