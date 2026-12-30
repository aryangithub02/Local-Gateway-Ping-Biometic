import {RefreshCw, Search, Trash2} from 'lucide-react';
import {useMemo, useState} from 'react';
import type {AdmsLogEntry} from '../types/adms';

interface InspectorViewProps {
  logs: AdmsLogEntry[];
  loading: boolean;
  runningSuite: boolean;
  onRefresh: () => void;
  onClear: () => void;
  onRunSuite: () => void;
}

const ENDPOINT_FILTERS = [
  {id: 'all', label: 'All'},
  {id: '/health', label: '/health'},
  {id: '/iclock/cdata', label: '/cdata'},
  {id: '/iclock/getrequest', label: '/getrequest'},
  {id: '/iclock/devicecmd', label: '/devicecmd'},
] as const;

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toISOString().replace('T', ' ').slice(0, 23);
}

function formatBody(body: unknown): string {
  if (body === null || body === undefined || body === '') {
    return '(empty body)';
  }
  if (typeof body === 'string') {
    return body;
  }
  return JSON.stringify(body, null, 2);
}

function getStatusClass(statusCode: number | null): string {
  if (statusCode === null) {
    return 'text-slate-500';
  }
  if (statusCode >= 200 && statusCode < 300) {
    return 'text-emerald-700';
  }
  if (statusCode >= 400 && statusCode < 500) {
    return 'text-amber-700';
  }
  return 'text-red-700';
}

export function InspectorView({
  logs,
  loading,
  runningSuite,
  onRefresh,
  onClear,
  onRunSuite,
}: InspectorViewProps) {
  const [endpointFilter, setEndpointFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const filteredLogs = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (endpointFilter !== 'all' && entry.path !== endpointFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        entry.url.toLowerCase().includes(query) ||
        entry.method.toLowerCase().includes(query) ||
        (entry.deviceSerial ?? '').toLowerCase().includes(query) ||
        entry.clientIp.toLowerCase().includes(query)
      );
    });
  }, [logs, endpointFilter, searchQuery]);

  const selectedEntry = useMemo(() => {
    if (selectedId) {
      const match = filteredLogs.find((entry) => entry.id === selectedId);
      if (match) {
        return match;
      }
    }
    return filteredLogs[0] ?? null;
  }, [filteredLogs, selectedId]);

  const stats = useMemo(() => {
    let okCount = 0;
    let errorCount = 0;
    let redactedCount = 0;

    for (const entry of logs) {
      if (entry.statusCode !== null && entry.statusCode >= 200 && entry.statusCode < 300) {
        okCount += 1;
      } else if (entry.statusCode !== null && entry.statusCode >= 400) {
        errorCount += 1;
      }
      redactedCount += entry.redactedHeaderKeys.length;
    }

    return {total: logs.length, okCount, errorCount, redactedCount};
  }, [logs]);

  return (
    <div className="space-y-6">
      {/* Unboxed summary row with hairline dividers */}
      <div className="grid grid-cols-2 gap-6 border-b border-slate-200 pb-6 md:grid-cols-4">
        <div>
          <p className="text-xs font-medium text-slate-500">Captured requests</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {stats.total}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-500">2xx responses</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {stats.okCount}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-500">4xx / 5xx responses</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
            {stats.errorCount}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-500">Redacted headers</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {stats.redactedCount}
          </p>
        </div>
      </div>

      {/* Filter and action toolbar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          {ENDPOINT_FILTERS.map((filter) => (
            <button
              key={filter.id}
              type="button"
              onClick={() => setEndpointFilter(filter.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                endpointFilter === filter.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {filter.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 lg:w-64 lg:flex-none">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Filter by SN, IP, or path"
              aria-label="Filter captured requests"
              className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/20"
            />
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={onClear}
            disabled={logs.length === 0}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear
          </button>
        </div>
      </div>

      {/* Main split pane: log table + sanitized request detail */}
      {loading && logs.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="space-y-3">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="h-10 animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white px-6 py-16 text-center">
          <h2 className="text-base font-semibold text-slate-900">
            {logs.length === 0 ? 'No ADMS requests captured yet' : 'No requests match your filter'}
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
            {logs.length === 0
              ? 'Send simulated requests against /health, /iclock/cdata, /iclock/getrequest, and /iclock/devicecmd to inspect headers, query parameters, and bodies.'
              : 'Adjust the endpoint selector or search term to view captured entries.'}
          </p>
          {logs.length === 0 && (
            <button
              type="button"
              onClick={onRunSuite}
              disabled={runningSuite}
              className="mt-5 inline-flex items-center rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white whitespace-nowrap transition-colors hover:bg-blue-800 disabled:opacity-60"
            >
              {runningSuite ? 'Sending requests...' : 'Send Test Suite'}
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Request log table */}
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-7">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                    <th className="px-4 py-2.5">Method</th>
                    <th className="px-4 py-2.5">Path</th>
                    <th className="px-4 py-2.5">Device SN</th>
                    <th className="px-4 py-2.5 text-right">Status</th>
                    <th className="px-4 py-2.5 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLogs.map((entry) => {
                    const isSelected = selectedEntry?.id === entry.id;
                    return (
                      <tr
                        key={entry.id}
                        onClick={() => setSelectedId(entry.id)}
                        className={`h-11 cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-2 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                          {entry.method}
                        </td>
                        <td className="max-w-[220px] truncate px-4 py-2 font-mono text-xs text-slate-700">
                          {entry.path}
                        </td>
                        <td className="px-4 py-2 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {entry.deviceSerial ?? '—'}
                        </td>
                        <td
                          className={`px-4 py-2 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${getStatusClass(
                            entry.statusCode,
                          )}`}
                        >
                          {entry.statusCode ?? '—'}
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                          {entry.durationMs !== null ? `${entry.durationMs}ms` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Selected entry inspection panel */}
          {selectedEntry && (
            <div className="rounded-lg border border-slate-200 bg-white lg:col-span-5">
              <div className="border-b border-slate-200 px-5 py-4">
                <div className="flex flex-wrap items-center gap-2 font-mono text-sm font-semibold text-slate-900">
                  <span>{selectedEntry.method}</span>
                  <span className="break-all font-normal text-slate-700">{selectedEntry.url}</span>
                </div>
                <p className="mt-1.5 font-mono text-xs text-slate-500 tabular-nums">
                  {formatTimestamp(selectedEntry.timestamp)} UTC · {selectedEntry.clientIp} · Status{' '}
                  <span className={`font-semibold ${getStatusClass(selectedEntry.statusCode)}`}>
                    {selectedEntry.statusCode ?? 'pending'}
                  </span>
                </p>
                {selectedEntry.redactedHeaderKeys.length > 0 && (
                  <p className="mt-2 text-xs text-slate-600">
                    Redacted headers: {selectedEntry.redactedHeaderKeys.join(', ')}
                  </p>
                )}
              </div>

              <div className="divide-y divide-slate-100">
                <div className="px-5 py-4">
                  <h3 className="text-xs font-semibold text-slate-700">Device & Metadata</h3>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                    <div>
                      <dt className="text-slate-500">Serial number</dt>
                      <dd className="mt-0.5 font-mono text-slate-900">
                        {selectedEntry.deviceSerial ?? 'Not provided'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Endpoint</dt>
                      <dd className="mt-0.5 break-all font-mono text-slate-900">
                        {selectedEntry.endpoint || selectedEntry.path}
                      </dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-slate-500">Content type</dt>
                      <dd className="mt-0.5 break-all font-mono text-slate-900">
                        {selectedEntry.contentType}
                      </dd>
                    </div>
                  </dl>
                </div>

                {(selectedEntry.authFieldLocations.inHeaders.length > 0 ||
                  selectedEntry.authFieldLocations.inQuery.length > 0 ||
                  selectedEntry.authFieldLocations.inBody.length > 0) && (
                  <div className="px-5 py-4">
                    <h3 className="text-xs font-semibold text-slate-700">
                      Auth / Key Field Locations (Values Redacted)
                    </h3>
                    <dl className="mt-2 space-y-1 font-mono text-xs text-slate-700">
                      {selectedEntry.authFieldLocations.inHeaders.length > 0 && (
                        <div>Headers: {selectedEntry.authFieldLocations.inHeaders.join(', ')}</div>
                      )}
                      {selectedEntry.authFieldLocations.inQuery.length > 0 && (
                        <div>Query: {selectedEntry.authFieldLocations.inQuery.join(', ')}</div>
                      )}
                      {selectedEntry.authFieldLocations.inBody.length > 0 && (
                        <div>Body: {selectedEntry.authFieldLocations.inBody.join(', ')}</div>
                      )}
                    </dl>
                  </div>
                )}

                <div className="px-5 py-4">
                  <h3 className="text-xs font-semibold text-slate-700">Query Parameters</h3>
                  <pre className="mt-2 overflow-x-auto rounded-md bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800">
                    {Object.keys(selectedEntry.query).length > 0
                      ? JSON.stringify(selectedEntry.query, null, 2)
                      : '{}'}
                  </pre>
                </div>

                <div className="px-5 py-4">
                  <h3 className="text-xs font-semibold text-slate-700">Sanitized Headers</h3>
                  <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800">
                    {JSON.stringify(selectedEntry.headers, null, 2)}
                  </pre>
                </div>

                <div className="px-5 py-4">
                  <h3 className="text-xs font-semibold text-slate-700">
                    Raw Request Body ({selectedEntry.rawBodyByteLength ?? 0} B)
                  </h3>
                  <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800">
                    {formatBody(selectedEntry.rawBody)}
                  </pre>
                </div>

                <div className="px-5 py-4">
                  <h3 className="text-xs font-semibold text-slate-700">Parsed Request Body</h3>
                  <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800">
                    {formatBody(selectedEntry.parsedBody ?? selectedEntry.body)}
                  </pre>
                </div>

                <div className="px-5 py-4">
                  <h3 className="text-xs font-semibold text-slate-700">
                    Response Body (HTTP {selectedEntry.responseStatus ?? selectedEntry.statusCode ?? '—'})
                  </h3>
                  <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800">
                    {formatBody(selectedEntry.responseBody)}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
