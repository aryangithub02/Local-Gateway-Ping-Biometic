import {Check, Copy, Send} from 'lucide-react';
import {useState} from 'react';
import {SIMULATOR_PRESETS} from '../data/presets';
import type {SimulatorPreset, SimulatorResult} from '../types/adms';

interface SimulatorViewProps {
  onRequestSent: () => void;
}

function buildCurlCommand(
  method: 'GET' | 'POST',
  url: string,
  contentType: SimulatorPreset['contentType'],
  body: string,
  includeSensitiveHeaders: boolean,
): string {
  const lines = [`curl -i -X ${method} "http://localhost:8080${url}"`];
  if (contentType !== 'none') {
    lines.push(`  -H "Content-Type: ${contentType}"`);
  }
  if (includeSensitiveHeaders) {
    lines.push('  -H "Authorization: Bearer simulated-test-token"');
    lines.push('  -H "X-API-Key: simulated-api-key"');
    lines.push('  -H "Cookie: session_id=simulated-session"');
  }
  if (method === 'POST' && body.length > 0) {
    const escaped = body.replaceAll("'", "'\\''");
    lines.push(`  --data-binary '${escaped}'`);
  }
  return lines.join(' \\\n');
}

export function SimulatorView({onRequestSent}: SimulatorViewProps) {
  const initial = SIMULATOR_PRESETS[1];
  const [selectedPresetId, setSelectedPresetId] = useState(initial.id);
  const [method, setMethod] = useState<'GET' | 'POST'>(initial.method);
  const [path, setPath] = useState(initial.path);
  const [query, setQuery] = useState(initial.query);
  const [contentType, setContentType] = useState<SimulatorPreset['contentType']>(initial.contentType);
  const [body, setBody] = useState(initial.body);
  const [includeSensitiveHeaders, setIncludeSensitiveHeaders] = useState(
    initial.includeSensitiveHeaders,
  );
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<SimulatorResult | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const normalizedUrl = query.trim() ? `${path}?${query.trim().replace(/^\?/, '')}` : path;
  const curlCommand = buildCurlCommand(
    method,
    normalizedUrl,
    contentType,
    body,
    includeSensitiveHeaders,
  );

  function applyPreset(preset: SimulatorPreset) {
    setSelectedPresetId(preset.id);
    setMethod(preset.method);
    setPath(preset.path);
    setQuery(preset.query);
    setContentType(preset.contentType);
    setBody(preset.body);
    setIncludeSensitiveHeaders(preset.includeSensitiveHeaders);
  }

  async function handleSend() {
    setSending(true);
    const startedAt = performance.now();

    try {
      const headers: Record<string, string> = {};
      if (method === 'POST' && contentType !== 'none') {
        headers['Content-Type'] = contentType;
      }
      if (includeSensitiveHeaders) {
        headers['Authorization'] = 'Bearer simulated-test-token';
        headers['X-API-Key'] = 'simulated-api-key';
      }

      const response = await fetch(normalizedUrl, {
        method,
        headers,
        body: method === 'POST' ? body : undefined,
      });

      const rawText = await response.text();
      let formattedBody = rawText;
      try {
        formattedBody = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        formattedBody = rawText;
      }

      setResult({
        requestUrl: normalizedUrl,
        method,
        status: response.status,
        statusText: response.statusText,
        durationMs: Math.round(performance.now() - startedAt),
        responseBody: formattedBody,
        timestamp: new Date().toISOString(),
      });
      onRequestSent();
    } catch (error) {
      setResult({
        requestUrl: normalizedUrl,
        method,
        status: 0,
        statusText: 'Network Error',
        durationMs: Math.round(performance.now() - startedAt),
        responseBody: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });
    } finally {
      setSending(false);
    }
  }

  async function handleCopyCurl() {
    await navigator.clipboard.writeText(curlCommand);
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 1600);
  }

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
      {/* Preset list */}
      <aside className="rounded-lg border border-slate-200 bg-white lg:col-span-4">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Simulated Requests</h2>
          <p className="mt-1 text-xs text-slate-500">
            Select a scenario to test the live Express ADMS routes.
          </p>
        </div>
        <div className="divide-y divide-slate-100">
          {SIMULATOR_PRESETS.map((preset) => {
            const active = preset.id === selectedPresetId;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                className={`block w-full px-5 py-3.5 text-left transition-colors ${
                  active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-medium text-slate-900">{preset.label}</span>
                  <span className="font-mono text-xs text-slate-500 shrink-0">{preset.method}</span>
                </div>
                <p className="mt-1 text-xs text-slate-600">{preset.description}</p>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Request builder + live response */}
      <div className="space-y-6 lg:col-span-8">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
            <div className="sm:col-span-3">
              <label htmlFor="sim-method" className="block text-xs font-medium text-slate-600">
                Method
              </label>
              <select
                id="sim-method"
                value={method}
                onChange={(event) => setMethod(event.target.value as 'GET' | 'POST')}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
              </select>
            </div>
            <div className="sm:col-span-9">
              <label htmlFor="sim-path" className="block text-xs font-medium text-slate-600">
                Endpoint Path
              </label>
              <input
                id="sim-path"
                type="text"
                value={path}
                onChange={(event) => setPath(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-4">
            <label htmlFor="sim-query" className="block text-xs font-medium text-slate-600">
              Query Parameters
            </label>
            <input
              id="sim-query"
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="SN=SYZ8241100123&table=ATTLOG"
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="sm:w-64">
              <label htmlFor="sim-content-type" className="block text-xs font-medium text-slate-600">
                Content-Type
              </label>
              <select
                id="sim-content-type"
                value={contentType}
                onChange={(event) =>
                  setContentType(event.target.value as SimulatorPreset['contentType'])
                }
                disabled={method === 'GET'}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
              >
                <option value="none">None</option>
                <option value="text/plain">text/plain</option>
                <option value="application/json">application/json</option>
                <option value="application/x-www-form-urlencoded">
                  application/x-www-form-urlencoded
                </option>
              </select>
            </div>

            <label className="flex min-h-[40px] cursor-pointer items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={includeSensitiveHeaders}
                onChange={(event) => setIncludeSensitiveHeaders(event.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              Attach sample Authorization & X-API-Key headers
            </label>
          </div>

          {method === 'POST' && (
            <div className="mt-4">
              <label htmlFor="sim-body" className="block text-xs font-medium text-slate-600">
                Request Body
              </label>
              <textarea
                id="sim-body"
                rows={5}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 font-mono text-xs leading-relaxed text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={handleCopyCurl}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-50"
            >
              {copiedCurl ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                  Copied curl
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy curl
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleSend}
              disabled={sending}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-700 px-5 text-sm font-medium text-white whitespace-nowrap transition-colors hover:bg-blue-800 disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {sending ? 'Sending...' : 'Send Request'}
            </button>
          </div>
        </div>

        {/* Response panel */}
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">Response</h3>
            {result ? (
              <p className="font-mono text-xs text-slate-600 tabular-nums">
                {result.method} {result.requestUrl} · Status{' '}
                <span
                  className={`font-semibold ${
                    result.status >= 200 && result.status < 300
                      ? 'text-emerald-700'
                      : result.status >= 400
                        ? 'text-amber-700'
                        : 'text-red-700'
                  }`}
                >
                  {result.status} {result.statusText}
                </span>{' '}
                · {result.durationMs}ms
              </p>
            ) : (
              <p className="text-xs text-slate-500">No request sent yet</p>
            )}
          </div>
          <pre className="mt-3 max-h-72 overflow-auto rounded-md bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800">
            {result ? result.responseBody : 'Click "Send Request" to inspect the server response.'}
          </pre>
        </div>
      </div>
    </div>
  );
}
