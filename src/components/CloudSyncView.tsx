import {useCallback, useEffect, useState} from 'react';
import {apiRequest} from '../lib/api';
import {formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {AttendanceEventListItem, OverviewResponse} from '../types/gateway';

interface CloudSyncViewProps {
  overview: OverviewResponse | null;
  liveVersion: number;
  onError: (msg: string | null) => void;
}

export function CloudSyncView({overview, liveVersion, onError}: CloudSyncViewProps) {
  const [filter, setFilter] = useState<'DELIVERY_FAILED' | 'PENDING_DELIVERY' | 'DELIVERED'>('DELIVERY_FAILED');
  const [items, setItems] = useState<AttendanceEventListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{items: AttendanceEventListItem[]}>(
        `/api/v1/events?deliveryStatus=${encodeURIComponent(filter)}&limit=75`,
      );
      setItems(res.items);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load synchronization queue.');
    } finally {
      setLoading(false);
    }
  }, [filter, onError]);

  useEffect(() => {
    void load();
  }, [filter, liveVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRetry = async (eventId: string) => {
    setRetryingId(eventId);
    onError(null);
    try {
      await apiRequest(`/api/v1/events/${encodeURIComponent(eventId)}/retry-delivery`, {
        method: 'POST',
      });
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to requeue delivery.');
    } finally {
      setRetryingId(null);
    }
  };

  const ping = overview?.system.ping;
  const counts = overview?.events;

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Ping cloud synchronization</h2>
            <p className="mt-1 text-xs text-zinc-400">
              {ping?.productionReady
                ? 'Production HTTPS synchronization is configured. Events are marked delivered only after Ping confirms persistence.'
                : 'Production Ping API contract and HTTPS credentials are not configured yet. Local events remain safely persisted in SQLite.'}
            </p>
          </div>
          <div className="text-xs">
            <StatusText
              value={ping?.productionReady ? 'CONNECTED' : ping?.enabled ? 'MOCK' : 'NOT_CONFIGURED'}
              label={
                ping?.productionReady
                  ? 'Production HTTPS ready'
                  : ping?.enabled
                    ? `${ping.mode.toUpperCase()} mode`
                    : 'Not configured'
              }
            />
          </div>
        </div>

        <dl className="mt-5 grid grid-cols-3 gap-4 border-t border-zinc-800 pt-4">
          <div>
            <dt className="text-xs text-zinc-400">Pending delivery</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-400">
              {counts?.pendingDelivery ?? 0}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-zinc-400">Delivered</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-400">
              {counts?.delivered ?? 0}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-zinc-400">Delivery failures</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-rose-400">
              {counts?.deliveryFailed ?? 0}
            </dd>
          </div>
        </dl>
      </section>

      <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-[#111113] p-1 w-fit">
        {(
          [
            ['DELIVERY_FAILED', 'Failed deliveries'],
            ['PENDING_DELIVERY', 'Pending queue'],
            ['DELIVERED', 'Delivered'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              filter === key
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-[#111113]">
        {loading && items.length === 0 ? (
          <div className="p-5 space-y-2">
            {Array.from({length: 3}).map((_, i) => (
              <div key={i} className="h-9 animate-pulse rounded bg-zinc-900" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-zinc-500">
            No events in this synchronization queue.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Event ID</th>
                  <th className="px-3 py-2.5 font-medium">Device</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 font-medium text-right">Attempts</th>
                  <th className="px-3 py-2.5 font-medium">Reference / Error</th>
                  <th className="px-3 py-2.5 font-medium">Timestamp</th>
                  <th className="px-4 py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {items.map((evt) => (
                  <tr key={evt.id} className="hover:bg-zinc-900/60">
                    <td className="px-4 py-2.5 font-mono text-zinc-300 whitespace-nowrap">
                      {evt.id.slice(0, 8)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                      {evt.deviceSerial || '—'}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <StatusText value={evt.deliveryStatus} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {evt.deliveryAttempts}/{evt.deliveryMaxAttempts}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-400 max-w-xs truncate">
                      {evt.deliveryLastError || evt.pingResponseReference || '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {formatTimestamp(evt.deliveredAt || evt.processedAt || evt.receivedAt)}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {evt.deliveryStatus === 'DELIVERY_FAILED' &&
                        evt.deliveryAttempts < evt.deliveryMaxAttempts && (
                          <button
                            type="button"
                            disabled={retryingId === evt.id}
                            onClick={() => void handleRetry(evt.id)}
                            className="text-amber-400 hover:text-amber-300 disabled:opacity-50"
                          >
                            Retry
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
    </div>
  );
}
