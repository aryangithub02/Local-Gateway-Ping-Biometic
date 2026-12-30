import {StatusText} from './StatusText';
import {formatBytes, formatTimestamp} from '../lib/format';
import type {NavSection, OverviewResponse} from '../types/gateway';

interface OverviewViewProps {
  data: OverviewResponse | null;
  loading: boolean;
  onNavigate: (section: NavSection) => void;
}

export function OverviewView({data, loading, onNavigate}: OverviewViewProps) {
  if (loading && !data) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          {Array.from({length: 5}).map((_, i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg border border-zinc-800 bg-zinc-900/50" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="h-56 animate-pulse rounded-lg border border-zinc-800 bg-zinc-900/50" />
          <div className="h-56 animate-pulse rounded-lg border border-zinc-800 bg-zinc-900/50" />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-[#111113] p-8 text-center">
        <p className="text-sm text-zinc-300">Operational metrics are unavailable.</p>
        <p className="mt-1 text-xs text-zinc-500">Verify gateway connectivity and authorization settings.</p>
      </div>
    );
  }

  const {system, devices, events, recentActivity} = data;

  return (
    <div className="space-y-6">
      {/* System Status Strip */}
      <section aria-labelledby="system-status-heading">
        <h2 id="system-status-heading" className="mb-3 text-sm font-semibold text-zinc-200">
          System status
        </h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
            <div className="text-xs text-zinc-400">Gateway</div>
            <div className="mt-1.5 text-sm">
              <StatusText value={system.gatewayStatus} />
            </div>
            <div className="mt-1 text-xs text-zinc-500">{system.environment}</div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
            <div className="text-xs text-zinc-400">Database</div>
            <div className="mt-1.5 text-sm">
              <StatusText value={system.database.status} />
            </div>
            <div className="mt-1 text-xs text-zinc-500">
              SQLite · {system.database.walMode ? 'WAL enabled' : 'Standard journal'}
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
            <div className="text-xs text-zinc-400">Event worker</div>
            <div className="mt-1.5 text-sm">
              <StatusText
                value={system.eventWorker.running ? 'RUNNING' : system.eventWorker.enabled ? 'WARNING' : 'DISABLED'}
                label={system.eventWorker.running ? 'Running' : system.eventWorker.enabled ? 'Idle' : 'Disabled'}
              />
            </div>
            <div className="mt-1 font-mono text-xs tabular-nums text-zinc-500">
              {system.eventWorker.activeCount} active
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
            <div className="text-xs text-zinc-400">Delivery worker</div>
            <div className="mt-1.5 text-sm">
              <StatusText
                value={system.deliveryWorker.running ? 'RUNNING' : system.deliveryWorker.enabled ? 'WARNING' : 'DISABLED'}
                label={system.deliveryWorker.running ? 'Running' : system.deliveryWorker.enabled ? 'Idle' : 'Disabled'}
              />
            </div>
            <div className="mt-1 font-mono text-xs tabular-nums text-zinc-500">
              {system.deliveryWorker.activeCount} active
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
            <div className="text-xs text-zinc-400">Ping API</div>
            <div className="mt-1.5 text-sm">
              <StatusText
                value={
                  system.ping.productionReady
                    ? 'CONNECTED'
                    : system.ping.enabled
                      ? 'MOCK'
                      : 'NOT_CONFIGURED'
                }
                label={
                  system.ping.productionReady
                    ? 'Configured'
                    : system.ping.enabled
                      ? `${system.ping.mode.toUpperCase()} mode`
                      : 'Not configured'
                }
              />
            </div>
            <div className="mt-1 text-xs text-zinc-500">
              {system.ping.tokenConfigured ? 'Token set' : 'No token'}
            </div>
          </div>
        </div>
      </section>

      {/* Devices & Events Operational Summaries */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5 lg:col-span-5">
          <div className="flex items-center justify-between gap-4 border-b border-zinc-800/80 pb-3">
            <h2 className="text-sm font-semibold text-zinc-200">Devices</h2>
            <button
              type="button"
              onClick={() => onNavigate('devices')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
            >
              Manage devices
            </button>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4">
            <div>
              <dt className="text-xs text-zinc-400">Total registered</dt>
              <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-100">
                {devices.total}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Enabled</dt>
              <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-400">
                {devices.enabled}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Disabled</dt>
              <dd className="mt-1 font-mono text-lg font-medium tabular-nums text-zinc-400">
                {devices.disabled}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Seen previously</dt>
              <dd className="mt-1 font-mono text-lg font-medium tabular-nums text-amber-400">
                {devices.seenPreviously}
              </dd>
            </div>
            <div className="col-span-2 border-t border-zinc-800/80 pt-3 flex items-center justify-between text-xs">
              <span className="text-zinc-400">Unknown connectivity</span>
              <span className="font-mono tabular-nums text-zinc-300">{devices.unknown}</span>
            </div>
          </dl>
        </section>

        <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5 lg:col-span-7">
          <div className="flex items-center justify-between gap-4 border-b border-zinc-800/80 pb-3">
            <h2 className="text-sm font-semibold text-zinc-200">Attendance event pipeline</h2>
            <button
              type="button"
              onClick={() => onNavigate('events')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
            >
              Inspect events
            </button>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-zinc-400">Received today</dt>
              <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-100">
                {events.receivedToday}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Processed</dt>
              <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-400">
                {events.processed}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Pending processing</dt>
              <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-400">
                {events.pendingProcessing}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Processing failures</dt>
              <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-rose-400">
                {events.processingFailed}
              </dd>
            </div>
          </dl>
          <div className="mt-5 grid grid-cols-3 gap-4 border-t border-zinc-800/80 pt-4">
            <div>
              <div className="text-xs text-zinc-400">Pending cloud delivery</div>
              <div className="mt-1 font-mono text-lg font-medium tabular-nums text-amber-400">
                {events.pendingDelivery}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-400">Delivered to Ping</div>
              <div className="mt-1 font-mono text-lg font-medium tabular-nums text-emerald-400">
                {events.delivered}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-400">Delivery failures</div>
              <div className="mt-1 font-mono text-lg font-medium tabular-nums text-rose-400">
                {events.deliveryFailed}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Recent Activity */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-zinc-800 bg-[#111113]">
          <div className="flex items-center justify-between gap-4 border-b border-zinc-800 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-zinc-200">Recent device communication</h2>
            <button
              type="button"
              onClick={() => onNavigate('live')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
            >
              Open live monitor
            </button>
          </div>
          {recentActivity.communications.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm text-zinc-300">Waiting for device communication</p>
              <p className="mt-1 text-xs text-zinc-500">
                Incoming requests to /iclock endpoints will appear here automatically.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800/80 text-zinc-400">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Time</th>
                    <th className="px-3 py-2.5 font-medium">Device</th>
                    <th className="px-3 py-2.5 font-medium">Endpoint</th>
                    <th className="px-3 py-2.5 font-medium text-right">Size</th>
                    <th className="px-5 py-2.5 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {recentActivity.communications.map((item) => (
                    <tr key={item.id} className="hover:bg-zinc-900/60">
                      <td className="px-5 py-2.5 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                        {formatTimestamp(item.timestamp)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                        {item.deviceSerial || '—'}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-zinc-300 whitespace-nowrap">
                        {item.method} {item.endpoint}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                        {formatBytes(item.payloadBytes)}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        <StatusText
                          value={item.statusCode && item.statusCode >= 400 ? 'FAILED' : 'OK'}
                          label={String(item.statusCode ?? '—')}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-zinc-800 bg-[#111113]">
          <div className="flex items-center justify-between gap-4 border-b border-zinc-800 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-zinc-200">Recent event processing</h2>
            <button
              type="button"
              onClick={() => onNavigate('sync')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
            >
              Cloud sync status
            </button>
          </div>
          {recentActivity.events.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm text-zinc-300">No attendance events persisted yet</p>
              <p className="mt-1 text-xs text-zinc-500">
                Received payloads are committed to SQLite before acknowledgement and processed here.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800/80 text-zinc-400">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Received</th>
                    <th className="px-3 py-2.5 font-medium">Device</th>
                    <th className="px-3 py-2.5 font-medium">Processing</th>
                    <th className="px-5 py-2.5 font-medium text-right">Delivery</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {recentActivity.events.map((evt) => (
                    <tr key={evt.id} className="hover:bg-zinc-900/60">
                      <td className="px-5 py-2.5 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                        {formatTimestamp(evt.receivedAt)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                        {evt.deviceSerial || '—'}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <StatusText value={evt.status} />
                      </td>
                      <td className="px-5 py-2.5 text-right whitespace-nowrap">
                        <StatusText value={evt.deliveryStatus} />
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
