'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import {
  ChevronLeft, ChevronRight, ClipboardPaste, FileSpreadsheet, Save, X, Pencil, RefreshCw, AlertCircle, CheckCircle2,
} from 'lucide-react';
import { countWords, validateReport, REPORT_MAX_WORDS } from '@/lib/taskReportRules';

interface AttRow {
  date: string;
  clockIn?: string | null;
  clockOut?: string | null;
  totalWorkMinutes?: number;
  workMode?: string;
  isWorkFromHome?: boolean;
  status?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtTime = (d?: string | null) => { try { return d ? format(new Date(d), 'hh:mm a') : '-'; } catch { return '-'; } };

const cell = 'border border-slate-700/70 px-3 py-2 align-top text-xs';

/** Excel-style month sheet: one row per day, with the tasks column editable for any day up to today. */
export default function WorkSheetGrid({ userId, asAdmin = false, readOnly = false }: { userId: string; asAdmin?: boolean; readOnly?: boolean }) {
  const today = localDate();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [reports, setReports] = useState<Record<string, string>>({});
  const [att, setAtt] = useState<Record<string, AttRow>>({});
  const [loading, setLoading] = useState(true);

  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const todayRowRef = useRef<HTMLTableRowElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, a] = await Promise.all([
        fetch(`/api/tasks?userId=${userId}&month=${month}`).then((r) => r.json()),
        fetch(`/api/attendance/history?month=${month}${asAdmin ? `&userId=${userId}` : ''}`).then((r) => r.json()),
      ]);
      const rep: Record<string, string> = {};
      for (const x of t.tasks || []) if (x.isDayReport) rep[x.date] = x.description;
      const at: Record<string, AttRow> = {};
      for (const x of a.records || []) at[x.date] = x;
      setReports(rep);
      setAtt(at);
    } catch {
      setMsg({ ok: false, text: 'Could not load this month' });
    } finally {
      setLoading(false);
    }
  }, [userId, month]);

  useEffect(() => { setEditing(null); load(); }, [load]);
  useEffect(() => { if (!loading) todayRowRef.current?.scrollIntoView({ block: 'center' }); }, [loading, month]);

  const days = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const count = new Date(y, m, 0).getDate();
    const out: string[] = [];
    for (let d = 1; d <= count; d++) out.push(`${month}-${pad(d)}`);
    return out;
  }, [month]);

  const shiftMonth = (delta: number) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    const next = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    if (next <= today.slice(0, 7)) setMonth(next);
  };

  const startEdit = (date: string) => {
    setEditing(date);
    setDraft(reports[date] || '');
    setMsg(null);
  };

  const save = async () => {
    if (!editing) return;
    const problem = draft.trim() ? validateReport(draft) : null;
    if (problem) { setMsg({ ok: false, text: problem }); return; }
    setSaving(true);
    try {
      const res = await fetch('/api/tasks/report', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: editing, description: draft, ...(asAdmin ? { userId } : {}) }),
      });
      const data = await res.json();
      if (data.success) {
        setReports((r) => {
          const next = { ...r };
          if (data.removed) delete next[editing];
          else next[editing] = draft.trim();
          return next;
        });
        setMsg({ ok: true, text: data.removed ? `Cleared ${editing}` : `Saved ${editing}` });
        setEditing(null);
      } else {
        setMsg({ ok: false, text: data.error || 'Could not save' });
      }
    } catch {
      setMsg({ ok: false, text: 'Network problem. Please try again.' });
    } finally {
      setSaving(false);
    }
  };

  const pasteClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip.trim()) setDraft((t) => (t.trim() ? `${t.trimEnd()}\n${clip.trim()}` : clip.trim()));
    } catch {
      setMsg({ ok: false, text: 'Clipboard blocked. Click in the box and press Ctrl+V instead.' });
    }
  };

  const importFile = async (file: File) => {
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const data = await fetch('/api/tasks/report/import', { method: 'POST', body: fd }).then((r) => r.json());
      if (data.success) {
        setDraft((t) => (t.trim() ? `${t.trimEnd()}\n${data.text}` : data.text));
        setMsg({ ok: true, text: `Imported ${data.rows} lines. Check them, then Save.` });
      } else {
        setMsg({ ok: false, text: data.error || 'Could not read the file' });
      }
    } catch {
      setMsg({ ok: false, text: 'Network problem while uploading' });
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const monthLabel = format(new Date(`${month}-01T12:00:00`), 'MMMM yyyy');
  const filled = days.filter((d) => reports[d]).length;
  const btn = 'px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-slate-900 border border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer disabled:opacity-50';

  return (
    <div className={asAdmin ? 'space-y-4' : 'bg-[#131E36] border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xs space-y-4'}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-white">{asAdmin ? 'Daily Work Sheet' : 'My Daily Work Sheet'}</h2>
          <p className="text-xs text-slate-400 mt-0.5">{readOnly ? 'Daily reports by day.' : 'Click the tasks of any day to add or edit them. Works for today and all previous days.'}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={load} className={btn} title="Refresh"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-xl px-1 py-0.5">
            <button type="button" onClick={() => shiftMonth(-1)} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"><ChevronLeft className="w-4 h-4" /></button>
            <span className="px-2 text-sm font-bold text-white min-w-32 text-center">{monthLabel}</span>
            <button type="button" onClick={() => shiftMonth(1)} disabled={month >= today.slice(0, 7)} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer disabled:opacity-30"><ChevronRight className="w-4 h-4" /></button>
          </div>
        </div>
      </div>

      <p className="text-[11px] text-slate-500">{filled} of {days.filter((d) => d <= today).length} days have a report this month.</p>

      {msg && (
        <div className={`p-3 rounded-2xl text-xs font-semibold flex items-center gap-2 border ${msg.ok ? 'bg-emerald-950/50 text-emerald-300 border-emerald-800/80' : 'bg-red-950/50 text-red-300 border-red-800/80'}`}>
          {msg.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="overflow-auto max-h-[70vh] rounded-xl border border-slate-700">
        <table className="w-full border-collapse text-slate-200 min-w-[760px]">
          <thead className="sticky top-0 z-10">
            <tr className="bg-slate-800 text-[11px] uppercase tracking-wider text-slate-300">
              {['Date', 'Day', 'Check-In', 'Check-Out', 'Hours', 'Mode', 'Tasks Completed'].map((h) => (
                <th key={h} className={`${cell} text-left font-extrabold ${h === 'Tasks Completed' ? 'w-[42%]' : ''}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((date) => {
              const a = att[date];
              const isFuture = date > today;
              const isToday = date === today;
              const dayName = format(new Date(`${date}T12:00:00`), 'EEE');
              const weekend = dayName === 'Sat' || dayName === 'Sun';
              const mins = a?.totalWorkMinutes || 0;
              const mode = a ? (a.workMode === 'WFH' || a.isWorkFromHome ? 'Home' : a.workMode === 'FIELD' ? 'Field' : 'Office') : '-';
              const text = reports[date];
              const isEditing = editing === date;
              const rowBg = isToday ? 'bg-orange-950/20' : weekend || isFuture ? 'bg-slate-900/40' : 'bg-transparent';
              return (
                <tr key={date} ref={isToday ? todayRowRef : undefined} className={`${rowBg} ${isFuture ? 'opacity-40' : ''}`}>
                  <td className={`${cell} font-mono font-bold ${isToday ? 'text-orange-400' : ''}`}>{date}</td>
                  <td className={cell}>{dayName}</td>
                  <td className={cell}>{fmtTime(a?.clockIn)}</td>
                  <td className={cell}>{fmtTime(a?.clockOut)}</td>
                  <td className={cell}>{a?.clockOut ? `${Math.floor(mins / 60)}h ${pad(mins % 60)}m` : '-'}</td>
                  <td className={cell}>{mode}</td>
                  <td className={`${cell} p-0`}>
                    {isEditing ? (
                      <div className="p-2 space-y-2 bg-slate-950/60">
                        <textarea
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(null); }}
                          rows={6}
                          autoFocus
                          placeholder={'One point per line\n- Installed 10 panels\n- Followed up with customers'}
                          className="w-full rounded-lg bg-slate-950 border border-orange-500/70 focus:outline-none p-2 text-xs text-white placeholder:text-slate-600 resize-y"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-1.5">
                            <button type="button" onClick={pasteClipboard} className={btn}><ClipboardPaste className="w-3 h-3 text-orange-400" /> Paste</button>
                            <button type="button" onClick={() => fileRef.current?.click()} disabled={importing} className={btn}>
                              <FileSpreadsheet className="w-3 h-3 text-emerald-400" /> {importing ? 'Reading…' : 'Excel / CSV'}
                            </button>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={`font-mono text-[11px] ${countWords(draft) > REPORT_MAX_WORDS ? 'text-red-400' : 'text-slate-500'}`}>{countWords(draft)} words</span>
                            <button type="button" onClick={() => setEditing(null)} className={btn}><X className="w-3 h-3" /> Cancel</button>
                            <button type="button" onClick={save} disabled={saving || countWords(draft) > REPORT_MAX_WORDS}
                              className="px-3 py-1.5 rounded-lg text-[11px] font-black bg-orange-500 hover:bg-orange-400 text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                              <Save className="w-3 h-3" /> {saving ? 'Saving…' : 'Save'}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={isFuture || readOnly}
                        onClick={() => startEdit(date)}
                        className="group w-full text-left px-3 py-2 min-h-9 hover:bg-slate-800/60 disabled:cursor-default cursor-pointer flex items-start justify-between gap-2"
                      >
                        {text ? (
                          <span className="whitespace-pre-wrap leading-relaxed">
                            {text.split('\n').map((l) => `• ${l.replace(/^[-•*–]\s*/, '')}`).join('\n')}
                          </span>
                        ) : (
                          <span className="text-slate-600">{isFuture ? '' : readOnly ? 'No report' : 'Click to add'}</span>
                        )}
                        {!isFuture && !readOnly && <Pencil className="w-3 h-3 text-slate-600 group-hover:text-orange-400 shrink-0 mt-0.5" />}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <input ref={fileRef} type="file" accept=".xlsx,.csv,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); }} />
    </div>
  );
}
