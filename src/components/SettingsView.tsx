import {useCallback, useEffect, useState} from 'react';
import type {FormEvent} from 'react';
import {apiRequest, getAdminToken, setAdminToken} from '../lib/api';
import {formatBytes, formatTimestamp} from '../lib/format';
import {StatusText} from './StatusText';
import type {BackupsResponse, GatewaySettings} from '../types/gateway';

interface SettingsViewProps {
  onError: (msg: string | null) => void;
  onTokenChanged: () => void;
}

export function SettingsView({onError, onTokenChanged}: SettingsViewProps) {
  const [settings, setSettings] = useState<GatewaySettings | null>(null);
  const [backups, setBackups] = useState<BackupsResponse | null>(null);
  const [gatewayName, setGatewayName] = useState('');
  const [siteLabel, setSiteLabel] = useState('');
  const [retentionDays, setRetentionDays] = useState('30');
  const [refreshIntervalSeconds, setRefreshIntervalSeconds] = useState('15');
  const [backupScheduleNote, setBackupScheduleNote] = useState('');
  const [tokenInput, setTokenInput] = useState(getAdminToken());
  const [saving, setSaving] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, b] = await Promise.all([
        apiRequest<GatewaySettings>('/api/v1/settings'),
        apiRequest<BackupsResponse>('/api/v1/backups'),
      ]);
      setSettings(s);
      setBackups(b);
      setGatewayName(s.identity.gatewayName);
      setSiteLabel(s.identity.siteLabel);
      setRetentionDays(String(s.logging.retentionDays));
      setRefreshIntervalSeconds(String(s.logging.refreshIntervalSeconds));
      setBackupScheduleNote(s.backup.backupScheduleNote);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load gateway settings.');
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    onError(null);
    try {
      const updated = await apiRequest<GatewaySettings>('/api/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          gatewayName,
          siteLabel,
          retentionDays: Number.parseInt(retentionDays, 10),
          refreshIntervalSeconds: Number.parseInt(refreshIntervalSeconds, 10),
          backupScheduleNote,
        }),
      });
      setSettings(updated);
      setNotice('Operational settings saved.');
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleRunBackup = async () => {
    setCreatingBackup(true);
    setNotice(null);
    onError(null);
    try {
      const res = await apiRequest<{backup: {fileName: string; sizeBytes: number; integrity: string}}>(
        '/api/v1/backups',
        {method: 'POST'},
      );
      setNotice(`Backup created and verified: ${res.backup.fileName} (${formatBytes(res.backup.sizeBytes)}, integrity ${res.backup.integrity}).`);
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Backup failed.');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleApplyToken = (e: FormEvent) => {
    e.preventDefault();
    setAdminToken(tokenInput);
    onTokenChanged();
    setNotice('Session authorization token updated in memory.');
  };

  return (
    <div className="space-y-6">
      {notice && (
        <div role="status" className="rounded-lg border border-emerald-900/60 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {/* Editable Non-Secret Gateway Settings */}
      <form onSubmit={handleSave} className="rounded-lg border border-zinc-800 bg-[#111113] p-5 space-y-4">
        <div className="border-b border-zinc-800 pb-3">
          <h2 className="text-sm font-semibold text-zinc-100">Gateway identity and retention</h2>
          <p className="mt-1 text-xs text-zinc-400">
            Secrets (Ping API tokens, diagnostics tokens, and PushCommKey credentials) are managed via server environment variables and are never returned in plaintext.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-xs">
            <span className="text-zinc-400">Gateway name</span>
            <input
              type="text"
              value={gatewayName}
              onChange={(e) => setGatewayName(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
            />
          </label>
          <label className="block text-xs">
            <span className="text-zinc-400">Site label</span>
            <input
              type="text"
              value={siteLabel}
              onChange={(e) => setSiteLabel(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
            />
          </label>
          <label className="block text-xs">
            <span className="text-zinc-400">Log retention (days)</span>
            <input
              type="number"
              min={1}
              max={3650}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
            />
          </label>
          <label className="block text-xs">
            <span className="text-zinc-400">Fallback refresh (seconds)</span>
            <input
              type="number"
              min={5}
              max={300}
              value={refreshIntervalSeconds}
              onChange={(e) => setRefreshIntervalSeconds(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
            />
          </label>
          <label className="block text-xs sm:col-span-2 lg:col-span-4">
            <span className="text-zinc-400">Backup policy note</span>
            <input
              type="text"
              value={backupScheduleNote}
              onChange={(e) => setBackupScheduleNote(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
            />
          </label>
        </div>

        <div className="flex justify-end border-t border-zinc-800 pt-4">
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save settings'}
          </button>
        </div>
      </form>

      {/* Runtime Configuration Snapshot (read-only, non-secret) */}
      {settings && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
            <h3 className="border-b border-zinc-800 pb-3 text-sm font-semibold text-zinc-200">
              Runtime and security
            </h3>
            <dl className="mt-4 space-y-3 text-xs">
              <div className="flex justify-between">
                <dt className="text-zinc-400">Environment</dt>
                <dd className="font-mono text-zinc-200">{settings.identity.environment}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Listen address</dt>
                <dd className="font-mono text-zinc-200">
                  {settings.network.host}:{settings.network.port}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Payload limit</dt>
                <dd className="font-mono text-zinc-200">{settings.network.bodyLimit}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Device auth middleware</dt>
                <dd><StatusText value={settings.identity.authEnabled ? 'ENABLED' : 'DISABLED'} /></dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Admin API token</dt>
                <dd className="text-zinc-200">
                  {settings.identity.diagnosticsTokenConfigured ? 'Configured (hidden)' : 'Not set (dev mode)'}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
            <h3 className="border-b border-zinc-800 pb-3 text-sm font-semibold text-zinc-200">
              Ping API and workers
            </h3>
            <dl className="mt-4 space-y-3 text-xs">
              <div className="flex justify-between">
                <dt className="text-zinc-400">Ping mode</dt>
                <dd className="font-mono uppercase text-zinc-200">{settings.ping.mode}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Ping endpoint</dt>
                <dd className="font-mono text-zinc-200">
                  {settings.ping.baseUrlHost ? `${settings.ping.baseUrlHost}${settings.ping.ingestPath}` : 'Not configured'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Ping token</dt>
                <dd className="text-zinc-200">
                  {settings.ping.tokenConfigured ? 'Configured (hidden)' : 'Not set'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Event worker</dt>
                <dd className="font-mono text-zinc-200">
                  {settings.workers.eventWorkerEnabled ? `${settings.workers.eventPollIntervalMs}ms · batch ${settings.workers.eventBatchSize}` : 'Disabled'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-400">Delivery worker</dt>
                <dd className="font-mono text-zinc-200">
                  {settings.workers.deliveryWorkerEnabled ? `${settings.workers.deliveryPollIntervalMs}ms · max ${settings.workers.deliveryMaxRetries} retries` : 'Disabled'}
                </dd>
              </div>
            </dl>
          </section>
        </div>
      )}

      {/* Database Backup & Integrity */}
      <section className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-zinc-200">Database backup and integrity</h3>
            <p className="mt-1 text-xs text-zinc-400">
              Integrity check:{' '}
              <StatusText
                value={backups?.integrity.ok ? 'OK' : 'FAILED'}
                label={backups?.integrity.message || 'Unknown'}
              />
              {settings?.database.journalMode ? ` · Journal ${settings.database.journalMode.toUpperCase()}` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={creatingBackup}
            onClick={() => void handleRunBackup()}
            className="rounded-md border border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-800 disabled:opacity-60 whitespace-nowrap"
          >
            {creatingBackup ? 'Creating backup...' : 'Create verified backup'}
          </button>
        </div>

        {!backups || backups.backups.length === 0 ? (
          <div className="py-8 text-center text-xs text-zinc-500">
            No snapshot backups created yet.
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="py-2 pr-4 font-medium">Snapshot file</th>
                  <th className="py-2 px-3 font-medium">Created</th>
                  <th className="py-2 pl-3 font-medium text-right">Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {backups.backups.map((b) => (
                  <tr key={b.fileName}>
                    <td className="py-2 pr-4 font-mono text-zinc-200">{b.fileName}</td>
                    <td className="py-2 px-3 font-mono tabular-nums text-zinc-400">{formatTimestamp(b.createdAt)}</td>
                    <td className="py-2 pl-3 text-right font-mono tabular-nums text-zinc-300">{formatBytes(b.sizeBytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* In-Memory Admin Session Token Entry */}
      <form onSubmit={handleApplyToken} className="rounded-lg border border-zinc-800 bg-[#111113] p-5">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-[260px] flex-1 text-xs">
            <span className="text-zinc-400">Session bearer token (stored in memory only)</span>
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Required when DIAGNOSTICS_API_TOKEN is configured"
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
            />
          </label>
          <button
            type="submit"
            className="rounded-md border border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap"
          >
            Apply token
          </button>
        </div>
      </form>
    </div>
  );
}
