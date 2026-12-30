import {useCallback, useEffect, useState} from 'react';
import {Download, Search} from 'lucide-react';
import {apiRequest, downloadCsv} from '../lib/api';
import {formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {CommunicationLogItem} from '../types/gateway';

interface CommunicationLogsViewProps {
  liveVersion: number;
  onError: (msg: string | null) => void;
}

export function CommunicationLogsView({liveVersion, onError}: CommunicationLogsViewProps) {
  const [items, setItems] = useState<CommunicationLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [device, setDevice] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams({limit: '100'});
    if (search.trim()) params.set('search', search.trim());
    if (device.trim()) params.set('device', device.trim());
    if (errorsOnly) params.set('outcome', 'error');
    if (fromDate) params.set('from', `${fromDate}T00:00:00.000Z`);
    if (toDate) params.set('to', `${toDate}T23:59:59.999Z`);
    return params.toString();
  }, [search, device, errorsOnly, fromDate, toDate]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{items: CommunicationLogItem[]; total: number}>(
        `/api/v1/communications?${buildQuery()}`,
      );
      setItems(res.items);
      setTotal(res.total);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load communication logs.');
    } finally {
      setLoading(false);
    }
  }, [buildQuery, onError]);

  useEffect(() => {
    void load();
  }, [liveVersion, search, device, errorsOnly, fromDate, toDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleExport = async () => {
    onError(null);
    try {
      await downloadCsv(`/api/v1/communications/export?${buildQuery()}`, 'communication-logs.csv');
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to export communication logs.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-[#111113] p-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search endpoint, URL, event ID, or error"
            className="w-full rounded-md border border-zinc-800 bg-[#09090b] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <input
          type="text"
          value={device}
          onChange={(e) => setDevice(e.target.value)}
          placeholder="Device serial"
          className="w-40 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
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

        <label className="inline-flex items-center gap-2 text-xs text-zinc-300 whitespace-nowrap">
          <input
            type="checkbox"
            checked={errorsOnly}
            onChange={(e) => setErrorsOnly(e.target.checked)}
            className="rounded border-zinc-700 bg-zinc-900 text-blue-600 focus:ring-blue-500"
          />
          Errors only
        </label>

        <div className="ml-auto flex items-center gap-3">
          <span className="font-mono text-xs tabular-nums text-zinc-500">{total} entries</span>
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
            {Array.from({length: 5}).map((_, i) => (
              <div key={i} className="h-9 animate-pulse rounded bg-zinc-900" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-zinc-200">No communication logs recorded</p>
            <p className="mt-1 text-xs text-zinc-500">
              All incoming protocol requests are redacted prior to persistence and appear here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Timestamp</th>
                  <th className="px-3 py-2.5 font-medium">Device</th>
                  <th className="px-3 py-2.5 font-medium">Protocol</th>
                  <th className="px-3 py-2.5 font-medium">Operation</th>
                  <th className="px-3 py-2.5 font-medium">Outcome</th>
                  <th className="px-3 py-2.5 font-medium text-right">HTTP</th>
                  <th className="px-3 py-2.5 font-medium text-right">Duration</th>
                  <th className="px-4 py-2.5 font-medium">Error category</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {items.map((row) => (
                  <tr key={row.id} className="hover:bg-zinc-900/60">
                    <td className="px-4 py-2.5 font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {formatTimestamp(row.timestamp)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-200 whitespace-nowrap">
                      {row.deviceSerial || '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono uppercase text-zinc-400 whitespace-nowrap">
                      {row.protocol}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-zinc-300 whitespace-nowrap">
                      {row.method} {row.endpoint}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <StatusText
                        value={
                          row.errorCategory
                            ? 'FAILED'
                            : row.persistenceOutcome || row.authOutcome || 'OK'
                        }
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      <StatusText
                        value={row.statusCode && row.statusCode >= 400 ? 'FAILED' : 'OK'}
                        label={String(row.statusCode ?? '—')}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                      {row.durationMs ?? 0} ms
                    </td>
                    <td className="px-4 py-2.5 font-mono text-rose-400 whitespace-nowrap">
                      {row.errorCategory || '—'}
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
