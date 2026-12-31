import {useCallback, useEffect, useState} from 'react';
import type {FormEvent} from 'react';
import {Download, Pencil, RefreshCw, Trash2, X} from 'lucide-react';
import {apiRequest, downloadJson} from '../lib/api';
import type {
  DataExplorerRowsResponse,
  DataExplorerTableMeta,
} from '../types/gateway';

interface DataExplorerViewProps {
  liveVersion: number;
  onError: (msg: string | null) => void;
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function DataExplorerView({liveVersion, onError}: DataExplorerViewProps) {
  const [tables, setTables] = useState<DataExplorerTableMeta[]>([]);
  const [selectedTable, setSelectedTable] = useState<string>('virtual_attendance_events');
  const [data, setData] = useState<DataExplorerRowsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [editingRow, setEditingRow] = useState<Record<string, unknown> | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadTables = useCallback(async () => {
    try {
      const res = await apiRequest<{items: DataExplorerTableMeta[]}>('/api/v1/data/tables');
      setTables(res.items);
      if (res.items.length > 0 && !res.items.some((t) => t.name === selectedTable)) {
        setSelectedTable(res.items[0].name);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load database tables.');
    }
  }, [onError, selectedTable]);

  const loadRows = useCallback(
    async (tableName: string) => {
      if (!tableName) return;
      setLoading(true);
      try {
        const res = await apiRequest<DataExplorerRowsResponse>(
          `/api/v1/data/tables/${encodeURIComponent(tableName)}?limit=100&offset=0`,
        );
        setData(res);
      } catch (error) {
        onError(error instanceof Error ? error.message : `Unable to load rows from ${tableName}.`);
      } finally {
        setLoading(false);
      }
    },
    [onError],
  );

  useEffect(() => {
    void loadTables();
  }, [loadTables, liveVersion]);

  useEffect(() => {
    setEditingRow(null);
    setConfirmDeleteId(null);
    void loadRows(selectedTable);
  }, [selectedTable, liveVersion, loadRows]);

  const activeMeta = tables.find((t) => t.name === selectedTable) || data?.table || null;
  const editableEntries = activeMeta ? Object.entries(activeMeta.editableColumns) : [];
  const hasEditableFields = editableEntries.length > 0;

  const openEdit = (row: Record<string, unknown>) => {
    const draft: Record<string, string> = {};
    for (const [col] of editableEntries) {
      const raw = row[col];
      draft[col] = raw === null || raw === undefined ? '' : String(raw);
    }
    setEditingRow(row);
    setEditDraft(draft);
    onError(null);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingRow || !activeMeta) return;
    const rowId = String(editingRow[activeMeta.primaryKey] ?? '');
    setSaving(true);
    onError(null);
    try {
      await apiRequest(
        `/api/v1/data/tables/${encodeURIComponent(activeMeta.name)}/${encodeURIComponent(rowId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(editDraft),
        },
      );
      setEditingRow(null);
      await Promise.all([loadTables(), loadRows(activeMeta.name)]);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to save row changes.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (rowId: string) => {
    if (!activeMeta) return;
    setDeletingId(rowId);
    onError(null);
    try {
      await apiRequest(
        `/api/v1/data/tables/${encodeURIComponent(activeMeta.name)}/${encodeURIComponent(rowId)}`,
        {method: 'DELETE'},
      );
      setConfirmDeleteId(null);
      if (editingRow && String(editingRow[activeMeta.primaryKey]) === rowId) {
        setEditingRow(null);
      }
      await Promise.all([loadTables(), loadRows(activeMeta.name)]);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to delete row.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleExport = async () => {
    if (!activeMeta) return;
    onError(null);
    try {
      await downloadJson(
        `/api/v1/data/tables/${encodeURIComponent(activeMeta.name)}/export`,
        `${activeMeta.name}.json`,
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to export table JSON.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-zinc-800 bg-[#111113] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {tables.map((t) => {
              const active = t.name === selectedTable;
              return (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => setSelectedTable(t.name)}
                  className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'border-blue-500/70 bg-blue-950/40 text-blue-300'
                      : 'border-zinc-800 bg-[#09090b] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <span>{t.label}</span>
                  <span className="font-mono tabular-nums text-[11px] opacity-80">
                    {t.rowCount}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void Promise.all([loadTables(), loadRows(selectedTable)])}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Reload
            </button>
            <button
              type="button"
              disabled={!activeMeta}
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export JSON
            </button>
          </div>
        </div>
        <p className="mt-3 text-xs text-zinc-500">
          {activeMeta?.description || 'Inspect and manage persisted SQLite records.'}{' '}
          Credential hashes (<span className="font-mono text-zinc-400">push_comm_keys</span>) remain hidden and the raw SQLite file stays protected on the server.
        </p>
      </div>

      {editingRow && activeMeta && hasEditableFields && (
        <section className="rounded-lg border border-blue-900/60 bg-[#111113] p-5">
          <div className="mb-4 flex items-center justify-between border-b border-zinc-800 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Edit row · {activeMeta.label}
              </h2>
              <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                {activeMeta.primaryKey}: {String(editingRow[activeMeta.primaryKey] ?? '')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditingRow(null)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close editor"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleSave} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {editableEntries.map(([col, rule]) => (
              <label key={col} className="block text-xs">
                <span className="text-zinc-400">{rule.label}</span>
                {rule.type === 'enum' ? (
                  <select
                    value={editDraft[col] ?? ''}
                    onChange={(e) => setEditDraft((prev) => ({...prev, [col]: e.target.value}))}
                    className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                  >
                    {(rule.values || []).map((val) => (
                      <option key={val} value={val}>
                        {val}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={rule.type === 'integer' ? 'number' : 'text'}
                    min={rule.min}
                    max={rule.max}
                    required={rule.type !== 'nullable_text'}
                    value={editDraft[col] ?? ''}
                    onChange={(e) => setEditDraft((prev) => ({...prev, [col]: e.target.value}))}
                    className="mt-1.5 w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                )}
              </label>
            ))}

            <div className="sm:col-span-2 lg:col-span-3 flex items-center justify-end gap-3 border-t border-zinc-800 pt-4">
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="rounded-md border border-zinc-700 px-4 py-2 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          </form>
        </section>
      )}

      <div className="rounded-lg border border-zinc-800 bg-[#111113] overflow-hidden">
        {loading && !data ? (
          <div className="p-6 space-y-2.5">
            {Array.from({length: 4}).map((_, i) => (
              <div key={i} className="h-9 animate-pulse rounded bg-zinc-900" />
            ))}
          </div>
        ) : !data || data.rows.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-zinc-500">
            No records found in <span className="font-mono text-zinc-300">{selectedTable}</span>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  {data.table.columns.map((col) => (
                    <th key={col} className="px-3 py-3 font-mono font-medium whitespace-nowrap">
                      {col}
                    </th>
                  ))}
                  <th className="px-4 py-3 font-medium text-right whitespace-nowrap sticky right-0 bg-[#111113] border-l border-zinc-800/80">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {data.rows.map((row) => {
                  const rowId = String(row[data.table.primaryKey] ?? '');
                  const confirming = confirmDeleteId === rowId;
                  return (
                    <tr key={rowId} className="hover:bg-zinc-900/50">
                      {data.table.columns.map((col) => {
                        const formatted = formatCellValue(row[col]);
                        return (
                          <td
                            key={col}
                            title={formatted}
                            className="max-w-[240px] truncate px-3 py-2.5 font-mono text-[11px] text-zinc-300 whitespace-nowrap"
                          >
                            {formatted}
                          </td>
                        );
                      })}
                      <td className="px-4 py-2.5 text-right whitespace-nowrap sticky right-0 bg-[#111113] border-l border-zinc-800/80 space-x-2">
                        {hasEditableFields && (
                          <button
                            type="button"
                            onClick={() => openEdit(row)}
                            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            Edit
                          </button>
                        )}
                        {confirming ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingId === rowId}
                              onClick={() => void handleDelete(rowId)}
                              className="text-rose-400 font-semibold hover:text-rose-300 disabled:opacity-50"
                            >
                              {deletingId === rowId ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="text-zinc-400 hover:text-zinc-200"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(rowId)}
                            className="inline-flex items-center gap-1 text-zinc-400 hover:text-rose-400"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
