import {Check, Copy} from 'lucide-react';
import {useState} from 'react';
import {CURL_EXAMPLES, EXPECTED_TERMINAL_OUTPUT, PHASE_1_CHECKLIST} from '../data/presets';

function CopyButton({text, label = 'Copy'}: {text: string; label?: string}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50"
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
          Copied
        </>
      ) : (
        <>
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </>
      )}
    </button>
  );
}

export function CommandsView() {
  const installCmd = 'cd pushcommkey-research\nnpm install';
  const startCmd = 'npm run dev';

  return (
    <div className="space-y-8">
      {/* Setup & Startup */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">01. Installation</h2>
            <CopyButton text={installCmd} />
          </div>
          <pre className="mt-3 overflow-x-auto rounded-md bg-slate-50 p-3.5 font-mono text-xs leading-relaxed text-slate-800">
            {installCmd}
          </pre>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">02. Start with Nodemon</h2>
            <CopyButton text={startCmd} />
          </div>
          <pre className="mt-3 overflow-x-auto rounded-md bg-slate-50 p-3.5 font-mono text-xs leading-relaxed text-slate-800">
            {startCmd}
          </pre>
          <p className="mt-2.5 text-xs text-slate-500">
            Listens on http://0.0.0.0:8080 by default (configured in pushcommkey-research/.env).
          </p>
        </div>
      </section>

      {/* Endpoint curl tests */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Endpoint Testing Commands</h2>
          <p className="mt-1 text-xs text-slate-500">
            Validate all four Phase 1 endpoints against the local standalone server on port 8080.
          </p>
        </div>
        <div className="divide-y divide-slate-100">
          {CURL_EXAMPLES.map((example) => (
            <div key={example.id} className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-medium text-slate-900">{example.title}</h3>
                  <p className="mt-0.5 font-mono text-xs text-slate-500">
                    {example.method} {example.endpoint}
                  </p>
                </div>
                <CopyButton text={example.command} label="Copy curl" />
              </div>
              <pre className="mt-3 overflow-x-auto rounded-md bg-slate-50 p-3.5 font-mono text-xs leading-relaxed text-slate-800">
                {example.command}
              </pre>
            </div>
          ))}
        </div>
      </section>

      {/* Expected Output & Phase 1 Checklist */}
      <section className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
          <h2 className="text-sm font-semibold text-slate-900">Expected Terminal Output</h2>
          <pre className="mt-3 overflow-x-auto rounded-md bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800">
            {EXPECTED_TERMINAL_OUTPUT}
          </pre>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
          <h2 className="text-sm font-semibold text-slate-900">Phase 1 Completion Checklist</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-xs text-slate-700">
            {PHASE_1_CHECKLIST.map((item) => (
              <li key={item} className="flex items-start gap-2.5 py-2.5">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
