'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { ChevronLeft, ChevronRight, RefreshCw, Search, Users, X } from 'lucide-react';
import WorkSheetGrid from './WorkSheetGrid';

interface Employee { _id: string; name: string; employeeId: string; department?: string; role?: string; isActive?: boolean }
interface Report {
  _id: string; date: string; description: string; hoursSpent?: number; isDayReport?: boolean;
  user?: { _id?: string; name: string; employeeId: string; department?: string };
}

const pad = (n: number) => String(n).padStart(2, '0');
const cell = 'border border-slate-700/70 px-3 py-2 align-top text-xs';

/** Management view of daily work reports: all staff for a month, or one employee's full sheet. */
export default function AdminWorkSheet({ canEdit }: { canEdit: boolean }) {
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [month, setMonth] = useState(thisMonth);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeId, setEmployeeId] = useState('ALL');
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    fetch('/api/employees').then((r) => r.json()).then((d) => {
      if (d.success && Array.isArray(d.employees)) setEmployees(d.employees);
    }).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await fetch(`/api/tasks?month=${month}`).then((r) => r.json());
      setReports((d.tasks || []).filter((t: Report) => t.isDayReport));
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [month]);

  useEffect(() => { if (employeeId === 'ALL') load(); }, [load, employeeId]);

  const shiftMonth = (delta: number) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    const next = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    if (next <= thisMonth) setMonth(next);
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reports
      .filter((r) => !q || `${r.user?.name} ${r.user?.employeeId} ${r.user?.department} ${r.description} ${r.date}`.toLowerCase().includes(q))
      .sort((a, b) => b.date.localeCompare(a.date) || (a.user?.name || '').localeCompare(b.user?.name || ''));
  }, [reports, search]);

  const monthLabel = format(new Date(`${month}-01T12:00:00`), 'MMMM yyyy');
  const selected = employees.find((e) => e._id === employeeId);
  const staff = employees.filter((e) => e.role !== 'ceo' && e.role !== 'developer' && e.isActive !== false);

  return (
    <div className="bg-[#131E36] border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xs space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-white">Employee Daily Work Sheet</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {employeeId === 'ALL' ? 'All reports for the month, newest first. Pick an employee to see every day.' : `Full month for ${selected?.name || 'employee'}.${canEdit ? ' Click a day to edit.' : ''}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Users className="w-3.5 h-3.5 text-indigo-400 absolute left-3 top-3 pointer-events-none" />
            <select
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              className="pl-9 pr-3 py-2.5 bg-slate-900 border border-slate-800 rounded-xl text-xs font-bold text-white cursor-pointer focus:outline-hidden focus:ring-2 focus:ring-[#FF6B00]"
            >
              <option value="ALL">All employees</option>
              {staff.map((e) => <option key={e._id} value={e._id}>{e.name} ({e.employeeId})</option>)}
            </select>
          </div>
          {employeeId === 'ALL' && (
            <>
              <button type="button" onClick={load} className="px-2.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white cursor-pointer" title="Refresh">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-xl px-1 py-0.5">
                <button type="button" onClick={() => shiftMonth(-1)} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"><ChevronLeft className="w-4 h-4" /></button>
                <span className="px-2 text-sm font-bold text-white min-w-32 text-center">{monthLabel}</span>
                <button type="button" onClick={() => shiftMonth(1)} disabled={month >= thisMonth} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer disabled:opacity-30"><ChevronRight className="w-4 h-4" /></button>
              </div>
            </>
          )}
        </div>
      </div>

      {employeeId !== 'ALL' ? (
        <WorkSheetGrid key={employeeId} userId={employeeId} asAdmin readOnly={!canEdit} />
      ) : (
        <>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3.5 top-3 pointer-events-none" />
            <input
              type="text"
              placeholder="Search by employee, department, date or task…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-[#FF6B00]"
            />
            {search && <button type="button" onClick={() => setSearch('')} className="absolute right-2.5 top-2.5 text-slate-500 hover:text-white"><X className="w-3.5 h-3.5" /></button>}
          </div>
          <p className="text-[11px] text-slate-500">{rows.length} reports in {monthLabel}.</p>

          <div className="overflow-auto max-h-[70vh] rounded-xl border border-slate-700">
            <table className="w-full border-collapse text-slate-200 min-w-[760px]">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-800 text-[11px] uppercase tracking-wider text-slate-300">
                  {['Date', 'Employee', 'ID', 'Department', 'Hours', 'Tasks Completed'].map((h) => (
                    <th key={h} className={`${cell} text-left font-extrabold ${h === 'Tasks Completed' ? 'w-[46%]' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={6} className={`${cell} text-center text-slate-500 py-8`}>Loading…</td></tr>
                ) : rows.length === 0 ? (
                  <tr><td colSpan={6} className={`${cell} text-center text-slate-500 py-8`}>No reports for this month.</td></tr>
                ) : rows.map((r) => (
                  <tr key={r._id} className="hover:bg-slate-800/40">
                    <td className={`${cell} font-mono font-bold whitespace-nowrap`}>{r.date}</td>
                    <td className={`${cell} font-semibold`}>
                      <button type="button" onClick={() => r.user?._id && setEmployeeId(r.user._id)} className="text-left hover:text-orange-400 cursor-pointer" title="Open this employee's full sheet">
                        {r.user?.name || 'Unknown'}
                      </button>
                    </td>
                    <td className={`${cell} font-mono`}>{r.user?.employeeId || '-'}</td>
                    <td className={cell}>{r.user?.department || '-'}</td>
                    <td className={`${cell} whitespace-nowrap`}>{r.hoursSpent ? `${r.hoursSpent} h` : '-'}</td>
                    <td className={`${cell} whitespace-pre-wrap leading-relaxed`}>
                      {r.description.split('\n').map((l) => `• ${l.replace(/^[-•*–]\s*/, '')}`).join('\n')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
