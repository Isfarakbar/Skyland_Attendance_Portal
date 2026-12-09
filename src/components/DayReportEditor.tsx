'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardPaste, FileSpreadsheet, Save, ChevronLeft, ChevronRight, AlertCircle, CheckCircle2, ClipboardList } from 'lucide-react';
import { countWords, validateReport, REPORT_MAX_WORDS } from '@/lib/taskReportRules';

const localDate = (offsetDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const shift = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface Props {
  userId: string;
  onSaved?: () => void;
}

/** Lets an employee add or edit the work report of today or any earlier day. */
export default function DayReportEditor({ userId, onSaved }: Props) {
  const today = localDate();
  const [date, setDate] = useState(today);
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (d: string) => {
    setLoading(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/tasks?userId=${userId}&date=${d}`);
      const data = await res.json();
      const report = (data.tasks || []).find((t: { isDayReport?: boolean }) => t.isDayReport);
      setText(report?.description || '');
      setSaved(report?.description || '');
    } catch {
      setMsg({ ok: false, text: 'Could not load the report for this date' });
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => { load(date); }, [date, load]);

  const words = countWords(text);
  const dirty = text.trim() !== saved.trim();

  const save = async () => {
    const problem = text.trim() ? validateReport(text) : null;
    if (problem) { setMsg({ ok: false, text: problem }); return; }
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/tasks/report', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, description: text }),
      });
      const data = await res.json();
      if (data.success) {
        setSaved(text);
        setMsg({ ok: true, text: data.removed ? 'Report cleared' : `Report for ${date} saved` });
        onSaved?.();
      } else {
        setMsg({ ok: false, text: data.error || 'Could not save' });
      }
    } catch {
      setMsg({ ok: false, text: 'Network problem. Please try again.' });
    } finally {
      setSaving(false);
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip.trim()) setText((t) => (t.trim() ? `${t.trimEnd()}\n${clip.trim()}` : clip.trim()));
    } catch {
      setMsg({ ok: false, text: 'Clipboard access was blocked. Click in the box and press Ctrl+V instead.' });
    }
  };

  const importFile = async (file: File) => {
    setImporting(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/tasks/report/import', { method: 'POST', body: fd });
      const data = await res.json();
      if (data.success) {
        setText((t) => (t.trim() ? `${t.trimEnd()}\n${data.text}` : data.text));
        setMsg({ ok: true, text: `Imported ${data.rows} lines. Check them, then press Save.` });
      } else {
        setMsg({ ok: false, text: data.error || 'Could not read the file' });
      }
    } catch {
      setMsg({ ok: false, text: 'Network problem while uploading the file' });
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const btn = 'px-3 py-2 rounded-xl text-xs font-bold bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <div className="bg-[#131E36] border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xs space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-black text-white flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-orange-400" /> Add or edit work report
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">One point per line. You can write it, paste it, or upload an Excel file. Any day, any time.</p>
        </div>
        <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-xl px-1 py-0.5 self-start">
          <button type="button" onClick={() => setDate(shift(date, -1))} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer" title="Previous day">
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <input
            type="date"
            value={date}
            max={today}
            onChange={(e) => e.target.value && setDate(e.target.value > today ? today : e.target.value)}
            className="bg-transparent px-2 py-1 text-xs font-mono font-bold text-orange-400 focus:outline-hidden cursor-pointer"
          />
          <button type="button" onClick={() => setDate(shift(date, 1))} disabled={date >= today} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer disabled:opacity-30" title="Next day">
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <textarea
        value={text}
        onChange={(e) => { setText(e.target.value); setMsg(null); }}
        rows={8}
        disabled={loading}
        placeholder={loading ? 'Loading…' : '- Installed 10 panels at Gulberg site\n- Followed up with 3 customers\n- Updated the stock register'}
        className="w-full rounded-2xl bg-slate-950 border border-slate-700 focus:border-orange-500 focus:outline-none p-3.5 text-sm text-white placeholder:text-slate-600 resize-y"
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={pasteFromClipboard} className={btn}>
            <ClipboardPaste className="w-3.5 h-3.5 text-orange-400" /> Paste
          </button>
          <button type="button" onClick={() => fileRef.current?.click()} disabled={importing} className={btn}>
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" /> {importing ? 'Reading…' : 'Upload Excel / CSV'}
          </button>
          <input ref={fileRef} type="file" accept=".xlsx,.csv,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); }} />
        </div>
        <div className="flex items-center gap-3">
          <span className={`font-mono text-xs font-bold ${words > REPORT_MAX_WORDS ? 'text-red-400' : 'text-slate-400'}`}>{words} words</span>
          <button
            type="button"
            onClick={save}
            disabled={saving || loading || !dirty || words > REPORT_MAX_WORDS}
            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save report'}
          </button>
        </div>
      </div>

      {msg && (
        <div className={`p-3 rounded-2xl text-xs font-semibold flex items-center gap-2 border ${msg.ok ? 'bg-emerald-950/50 text-emerald-300 border-emerald-800/80' : 'bg-red-950/50 text-red-300 border-red-800/80'}`}>
          {msg.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}
    </div>
  );
}
