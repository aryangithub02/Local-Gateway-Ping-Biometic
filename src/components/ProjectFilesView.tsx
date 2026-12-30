import {Check, Copy} from 'lucide-react';
import {useMemo, useState} from 'react';
import type {ProjectFileItem} from '../types/adms';

interface ProjectFilesViewProps {
  files: ProjectFileItem[];
  loading: boolean;
}

export function ProjectFilesView({files, loading}: ProjectFilesViewProps) {
  const [selectedPath, setSelectedPath] = useState<string>('pushcommkey-research/src/server.js');
  const [copied, setCopied] = useState(false);

  const activeFile = useMemo(() => {
    return files.find((item) => item.path === selectedPath) ?? files[0] ?? null;
  }, [files, selectedPath]);

  async function handleCopy() {
    if (!activeFile) {
      return;
    }
    await navigator.clipboard.writeText(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  if (loading && files.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="h-64 animate-pulse rounded bg-slate-100" />
      </div>
    );
  }

  if (files.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
        Standalone project files are unavailable.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
      <aside className="rounded-lg border border-slate-200 bg-white lg:col-span-4">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Standalone CommonJS Project</h2>
          <p className="mt-1 text-xs text-slate-500">
            Exact Phase 1 directory structure ready to run locally with npm run dev.
          </p>
        </div>
        <div className="divide-y divide-slate-100">
          {files.map((file) => {
            const active = activeFile?.path === file.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors ${
                  active ? 'bg-blue-50/70 text-slate-900' : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="truncate font-mono text-xs font-medium">
                  {file.path.replace('pushcommkey-research/', '')}
                </span>
                <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
                  {file.sizeBytes} B
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      {activeFile && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <span className="font-mono text-xs font-semibold text-slate-900">
              {activeFile.path}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-50"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy file
                </>
              )}
            </button>
          </div>
          <pre className="max-h-[640px] overflow-auto bg-slate-50 p-5 font-mono text-xs leading-relaxed text-slate-800">
            {activeFile.content}
          </pre>
        </div>
      )}
    </div>
  );
}
