import {useCallback, useEffect, useState} from 'react';
import {Search} from 'lucide-react';
import {apiRequest} from '../lib/api';
import {formatBytes, formatJson, formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {CommunicationLogItem} from '../types/gateway';

interface LiveMonitorViewProps {
  liveVersion: number;
  onError: (msg: string | null) => void;
}

export function LiveMonitorView({liveVersion, onError}: LiveMonitorViewProps) {
  const [items, setItems] = useState<CommunicationLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<CommunicationLogItem | null>(null);

  const [device, setDevice] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [method, setMethod] = useState('');
  const [outcome, setOutcome] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({limit: '75'});
      if (device.trim()) params.set('device', device.trim());
      if (endpoint.trim()) params.set('endpoint', endpoint.trim());
      if (method) params.set('method', method);
      if (outcome) params.set('outcome', outcome);

      const res = await apiRequest<{items: CommunicationLogItem[]; total: number}>(
        `/api/v1/communications?${params.toString()}`,
      );
      setItems(res.items);
      setTotal(res.total);
      if (selected) {
        const refreshed = res.items.find((i) => i.id === selected.id);
        if (refreshed) setSelected(refreshed);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load communication feed.');
    } finally {
      setLoading(false);
    }
  }, [device, endpoint, method, outcome, onError, selected]);

  useEffect(() => {
    void load();
  }, [liveVersion, device, endpoint, method, outcome]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-[#111113] p-3">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={device}
            onChange={(e) => setDevice(e.target.value)}
            placeholder="Filter by device serial"
            className="w-full rounded-md border border-zinc-800 bg-[#09090b] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <input
          type="text"
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
          placeholder="Endpoint (e.g. /iclock/cdata)"
          className="w-52 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
        />

        <select
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          aria-label="Filter HTTP method"
          className="rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
        >
          <option value="">All methods</option>
          <option value="POST">POST</option>
          <option value="GET">GET</option>
        </select>

        <select
          value={outcome}
          onChange={(e) => setOutcome(e.target.value)}
          aria-label="Filter request outcome"
          className="rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
        >
          <option value="">All outcomes</option>
          <option value="success">Success (2xx–3xx)</option>
          <option value="error">Failures (4xx–5xx)</option>
        </select>

        <span className="ml-auto font-mono text-xs tabular-nums text-zinc-500 whitespace-nowrap">
          {total} captured
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="rounded-lg border border-zinc-800 bg-[#111113] xl:col-span-7">
          {loading && items.length === 0 ? (
            <div className="p-5 space-y-2">
              {Array.from({length: 5}).map((_, i) => (
                <div key={i} className="h-9 animate-pulse rounded bg-zinc-900" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="px-6 py-16 text-center">
              <p className="text-sm font-medium text-zinc-200">Waiting for device communication</p>
              <p className="mt-1.5 text-xs text-zinc-500">
                Point a biometric terminal at the gateway ADMS endpoints (/iclock/cdata, /iclock/getrequest, /iclock/devicecmd) to inspect redacted requests live.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Timestamp</th>
                    <th className="px-3 py-2.5 font-medium">Device</th>
                    <th className="px-3 py-2.5 font-medium">Request</th>
                    <th className="px-3 py-2.5 font-medium">Auth</th>
                    <th className="px-3 py-2.5 font-medium">Persistence</th>
                    <th className="px-3 py-2.5 font-medium text-right">Bytes</th>
                    <th className="px-4 py-2.5 font-medium text-right">HTTP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {items.map((item) => {
                    const isActive = selected?.id === item.id;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelected(item)}
                        className={`cursor-pointer transition-colors ${
                          isActive ? 'bg-zinc-800/70' : 'hover:bg-zinc-900/70'
                        }`}
                      >
                        <td className="px-4 py-2.5 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                          {formatTimestamp(item.timestamp)}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                          {item.deviceSerial || '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-zinc-300 whitespace-nowrap">
                          {item.method} {item.endpoint}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <StatusText value={item.authOutcome} />
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <StatusText value={item.persistenceOutcome} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                          {formatBytes(item.payloadBytes)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          <StatusText
                            value={item.statusCode && item.statusCode >= 400 ? 'FAILED' : 'OK'}
                            label={String(item.statusCode ?? '—')}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Request Inspector Panel */}
        <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4 xl:col-span-5">
          {!selected ? (
            <div className="flex h-full min-h-[260px] items-center justify-center text-center">
              <div>
                <p className="text-sm text-zinc-300">Select a request to inspect</p>
                <p className="mt-1 text-xs text-zinc-500">
                  Sanitized headers, query parameters, payload previews, and outcomes appear here.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="border-b border-zinc-800 pb-3">
                <div className="font-mono text-sm font-semibold text-zinc-100">
                  {selected.method} {selected.url}
                </div>
                <div className="mt-1 text-zinc-400">
                  {formatTimestamp(selected.timestamp)} · {selected.durationMs ?? 0}ms · {selected.contentType || 'no content-type'}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="text-zinc-500">Authentication</div>
                  <div className="mt-0.5"><StatusText value={selected.authOutcome} /></div>
                </div>
                <div>
                  <div className="text-zinc-500">Persistence</div>
                  <div className="mt-0.5"><StatusText value={selected.persistenceOutcome} /></div>
                </div>
                <div className="col-span-2">
                  <div className="text-zinc-500">Event ID</div>
                  <div className="mt-0.5 font-mono text-zinc-300 break-all">
                    {selected.eventId || 'None'}
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-1 text-zinc-400">Sanitized headers</div>
                <pre className="max-h-36 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-zinc-300">
                  {formatJson(selected.headers)}
                </pre>
              </div>

              <div>
                <div className="mb-1 text-zinc-400">Query parameters</div>
                <pre className="max-h-28 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-zinc-300">
                  {formatJson(selected.query)}
                </pre>
              </div>

              <div>
                <div className="mb-1 text-zinc-400">Payload preview (redacted)</div>
                <pre className="max-h-40 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap">
                  {formatJson(selected.payloadPreview)}
                </pre>
              </div>

              <div>
                <div className="mb-1 text-zinc-400">Server response</div>
                <pre className="max-h-36 overflow-auto rounded border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-zinc-300">
                  {formatJson(selected.response)}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
