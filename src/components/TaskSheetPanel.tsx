'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Sheet, ExternalLink, RefreshCw, Download, AlertCircle, CheckCircle2, Wrench } from 'lucide-react';

interface SheetStatus {
  configured: boolean;
  sheetUrl: string | null;
  serviceAccountEmail: string | null;
  totalReports: number;
  pendingReports: number;
  lastError: string | null;
}

/** Google Sheet connection + Excel download for the management Task Reports screen. */
export default function TaskSheetPanel() {
  const [status, setStatus] = useState<SheetStatus | null>(null);
  const [busy, setBusy] = useState<'sync' | 'rebuild' | 'download' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [month, setMonth] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/tasks/sheet');
      const data = await res.json();
      if (data.success) setStatus(data);
    } catch {
      // keep last status
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  const run = async (action: 'sync' | 'rebuild') => {
    if (action === 'rebuild' && !confirm('Rewrite every employee tab in the Google Sheet from the portal records? Anything typed into the sheet by hand will be replaced.')) return;
    setBusy(action);
    setMessage(null);
    try {
      const res = await fetch('/api/tasks/sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      setMessage({ ok: !!data.success, text: data.message || data.error || 'Done' });
    } catch {
      setMessage({ ok: false, text: 'Network error. Please try again.' });
    } finally {
      setBusy(null);
      load();
    }
  };

  const download = async () => {
    setBusy('download');
    setMessage(null);
    try {
      const res = await fetch(`/api/tasks/export${month ? `?month=${month}` : ''}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Download failed');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Skyland_Daily_Work_Reports${month ? `_${month}` : ''}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Download failed' });
    } finally {
      setBusy(null);
    }
  };

  const btn = 'px-3.5 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <div className="bg-[#131E36] border border-slate-800 rounded-3xl p-5 sm:p-6 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-emerald-950 border border-emerald-800 text-emerald-400 flex items-center justify-center shrink-0">
            <Sheet className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-black text-white">Google Sheet: Daily Work Reports</h3>
            {!status ? (
              <p className="text-xs text-slate-400">Checking connection…</p>
            ) : status.configured ? (
              <p className="text-xs text-slate-400">
                <span className="text-emerald-400 font-bold">Connected.</span> {status.totalReports} reports
                {status.pendingReports > 0 ? (
                  <span className="text-amber-400 font-bold"> · {status.pendingReports} waiting to be sent</span>
                ) : (
                  <span> · all in the sheet</span>
                )}
              </p>
            ) : (
              <p className="text-xs text-amber-400">
                Not connected yet. Reports are being saved in the portal ({status.totalReports} so far) and will be sent once the sheet is connected.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {status?.sheetUrl && (
            <a href={status.sheetUrl} target="_blank" rel="noopener noreferrer" className={`${btn} bg-emerald-600 hover:bg-emerald-500 text-white`}>
              <ExternalLink className="w-3.5 h-3.5" /> Open Sheet
            </a>
          )}
          {status?.configured && (
            <>
              <button type="button" onClick={() => run('sync')} disabled={!!busy} className={`${btn} bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800`}>
                <RefreshCw className={`w-3.5 h-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} /> Sync now
              </button>
              <button type="button" onClick={() => run('rebuild')} disabled={!!busy} className={`${btn} bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800`} title="Rewrite the whole sheet from portal records">
                <Wrench className={`w-3.5 h-3.5 ${busy === 'rebuild' ? 'animate-spin' : ''}`} /> Rebuild
              </button>
            </>
          )}
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="px-3 py-2 rounded-2xl bg-slate-900 border border-slate-700 text-xs text-slate-200"
            title="Leave empty to download all months"
          />
          <button type="button" onClick={download} disabled={!!busy} className={`${btn} bg-gradient-to-r from-[#FF6B00] to-orange-500 text-white`}>
            <Download className="w-3.5 h-3.5" /> {busy === 'download' ? 'Preparing…' : 'Download Excel'}
          </button>
        </div>
      </div>

      {status?.configured && status.lastError && status.pendingReports > 0 && (
        <div className="p-3 bg-red-950/40 border border-red-800/70 rounded-2xl text-xs text-red-300 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>Last sync error: {status.lastError}</span>
        </div>
      )}
      {message && (
        <div className={`p-3 rounded-2xl text-xs font-semibold flex items-center gap-2 border ${message.ok ? 'bg-emerald-950/40 border-emerald-800/70 text-emerald-300' : 'bg-red-950/40 border-red-800/70 text-red-300'}`}>
          {message.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{message.text}</span>
        </div>
      )}
    </div>
  );
}
