'use client';

import React, { useState, useEffect } from 'react';
import { CheckCircle2, AlertCircle, LogIn, LogOut, Building, Home, Clock, ClipboardList } from 'lucide-react';
import { format } from 'date-fns';
import { GPS_EXACT_ACCURACY_M, GPS_GOOD_ACCURACY_M, GPS_MAX_ACCURACY_M, GPS_WAIT_MS } from '@/lib/locationRules';

interface FieldCheckInWidgetProps {
  todayData: {
    state: string;
    attendance: any;
    dayReport?: { description: string; updatedAt?: string } | null;
    todayDate: string;
  } | null;
  onRefresh: () => void;
}

export default function FieldCheckInWidget({ todayData, onRefresh }: FieldCheckInWidgetProps) {
  const attendance = todayData?.attendance;
  const dayReport = todayData?.dayReport;
  const isCheckedIn = !!attendance?.clockIn;
  const isCheckedOut = !!attendance?.clockOut;

  const [workLocationType, setWorkLocationType] = useState<'OFFICE' | 'WFH'>('OFFICE');
  const [busy, setBusy] = useState<'check-in' | 'check-out' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);

  // Refresh when the app comes back to the foreground, and at midnight (Pakistan time)
  useEffect(() => {
    const handleResume = () => {
      if (document.visibilityState === 'visible') onRefresh();
    };
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    const interval = setInterval(() => {
      try {
        const nowStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
        if (todayData?.todayDate && todayData.todayDate !== nowStr) onRefresh();
      } catch {
        // ignore
      }
    }, 60000);
    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      clearInterval(interval);
    };
  }, [onRefresh, todayData?.todayDate]);

  // Keep listening for the most accurate reading. Accept straight away when it is exact,
  // accept a Wi-Fi-level reading (up to GPS_MAX_ACCURACY_M) only after waiting for better,
  // and refuse anything rougher (network location can be kilometres off).
  const acquireLiveGps = (onSuccess: (coords: GeolocationCoordinates) => void, onError: (msg: string) => void) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onError('Location is not available on this device. Please turn on GPS / Location.');
      return;
    }
    let best: GeolocationCoordinates | null = null;
    let done = false;
    const startedAt = Date.now();
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      navigator.geolocation.clearWatch(watchId);
      clearTimeout(timer);
      setGpsAccuracy(null);
      fn();
    };
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!best || pos.coords.accuracy < best.accuracy) best = pos.coords;
        setGpsAccuracy(Math.round(best.accuracy));
        const exactAfterWait = best.accuracy <= GPS_EXACT_ACCURACY_M && Date.now() - startedAt > 5000;
        if (best.accuracy <= GPS_GOOD_ACCURACY_M || exactAfterWait) finish(() => onSuccess(best!));
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          finish(() => onError('Location permission denied. Turn on Location (with Precise Location) and allow it for this site, then try again.'));
        }
        // other errors: keep waiting for the timer, the GPS may still lock on
      },
      { enableHighAccuracy: true, timeout: GPS_WAIT_MS, maximumAge: 0 }
    );
    const timer = setTimeout(() => {
      finish(() => {
        if (best && best.accuracy <= GPS_MAX_ACCURACY_M) onSuccess(best);
        else onError(best
          ? `Could not get an accurate location (best was ±${Math.round(best.accuracy)} m, needs ${GPS_MAX_ACCURACY_M} m or better). Turn on Precise Location, move near a window or outside, and try again.`
          : 'Could not get your GPS location. Make sure Location is ON, then try again near a window or outside.');
      });
    }, GPS_WAIT_MS);
  };

  const send = (action: 'check-in' | 'check-out', extra: Record<string, unknown>, onDone: (ok: boolean, data: any) => void) => {
    setError(null);
    setSuccessMsg(null);
    setBusy(action);
    acquireLiveGps(
      async ({ latitude, longitude, accuracy }) => {
        try {
          const res = await fetch('/api/attendance/field-checkin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ latitude, longitude, accuracy, action, ...extra }),
          });
          const data = await res.json();
          onDone(!!data.success, data);
        } catch {
          onDone(false, { error: 'Network problem. Please check your internet and try again.' });
        } finally {
          setBusy(null);
        }
      },
      (msg) => {
        setBusy(null);
        onDone(false, { error: msg });
      }
    );
  };

  const handleCheckIn = () => {
    if (isCheckedIn || busy) return;
    send('check-in', {
      siteName: workLocationType === 'WFH' ? 'Work From Home (Remote GPS)' : 'Office GPS Attendance',
      workMode: workLocationType,
    }, (ok, data) => {
      if (ok) {
        setSuccessMsg('You are checked in. Have a good day!');
        onRefresh();
      } else {
        setError(data.error || 'Could not check in');
      }
    });
  };

  const handleCheckOut = () => {
    if (!isCheckedIn || isCheckedOut || busy) return;
    send('check-out', {
      siteName: attendance?.location?.siteName || 'Office GPS Check-Out',
    }, (ok, data) => {
      if (ok) {
        setSuccessMsg('You are checked out. See you tomorrow!');
        onRefresh();
      } else {
        setError(data.error || 'Could not check out');
      }
    });
  };

  const fmt = (d?: string | null) => {
    if (!d) return null;
    try { return format(new Date(d), 'hh:mm a'); } catch { return null; }
  };
  const clockIn = fmt(attendance?.clockIn);
  const clockOut = fmt(attendance?.clockOut);
  const workedMins = attendance?.totalWorkMinutes || 0;

  const statusLabel = isCheckedOut ? 'Day complete' : isCheckedIn ? (attendance?.status === 'LATE' ? 'Checked in (late)' : 'Checked in') : 'Not checked in';
  const statusClass = isCheckedOut
    ? 'bg-blue-950/80 text-blue-300 border-blue-800'
    : isCheckedIn
    ? attendance?.status === 'LATE' ? 'bg-amber-950/80 text-amber-300 border-amber-800' : 'bg-emerald-950/80 text-emerald-300 border-emerald-800'
    : 'bg-slate-900 text-slate-400 border-slate-700';

  return (
    <div className="bg-[#131E36] border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xs space-y-5">
      <div className="flex items-center justify-between gap-3">
        <span className={`px-3 py-1 rounded-full text-xs font-bold border ${statusClass}`}>{statusLabel}</span>
        <span className="text-xs text-slate-400 font-mono">{todayData?.todayDate || ''}</span>
      </div>

      {/* Work mode, chosen before checking in */}
      {!isCheckedIn ? (
        <div className="grid grid-cols-2 gap-2 p-1 bg-slate-900 border border-slate-800 rounded-2xl">
          {([['OFFICE', 'Office / Site', Building], ['WFH', 'Work From Home', Home]] as const).map(([mode, label, Icon]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setWorkLocationType(mode)}
              className={`py-2.5 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                workLocationType === mode ? 'bg-slate-700 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-slate-400">
          Working from: <span className="font-bold text-slate-200">{attendance?.workMode === 'WFH' || attendance?.isWorkFromHome ? 'Home' : 'Office / Site'}</span>
        </p>
      )}

      {/* The two main buttons */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={handleCheckIn}
          disabled={isCheckedIn || !!busy}
          className={`h-28 sm:h-32 rounded-3xl font-black text-base sm:text-lg flex flex-col items-center justify-center gap-2 transition-all select-none ${
            isCheckedIn
              ? 'bg-emerald-950/30 border border-emerald-800/40 text-emerald-400/80 cursor-not-allowed'
              : 'bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white shadow-lg shadow-emerald-950/40 cursor-pointer'
          }`}
        >
          {busy === 'check-in' ? (
            <div className="w-7 h-7 border-[3px] border-white/30 border-t-white rounded-full animate-spin" />
          ) : isCheckedIn ? (
            <CheckCircle2 className="w-7 h-7" />
          ) : (
            <LogIn className="w-7 h-7" />
          )}
          <span>{busy === 'check-in' ? 'Checking in…' : isCheckedIn ? `In · ${clockIn || ''}` : 'Check In'}</span>
        </button>

        <button
          type="button"
          onClick={handleCheckOut}
          disabled={!isCheckedIn || isCheckedOut || !!busy}
          className={`h-28 sm:h-32 rounded-3xl font-black text-base sm:text-lg flex flex-col items-center justify-center gap-2 transition-all select-none ${
            !isCheckedIn
              ? 'bg-slate-900/60 border border-slate-800 text-slate-600 cursor-not-allowed'
              : isCheckedOut
              ? 'bg-slate-900/80 border border-slate-800 text-slate-400 cursor-not-allowed'
              : 'bg-rose-600 hover:bg-rose-500 active:scale-[0.98] text-white shadow-lg shadow-rose-950/40 cursor-pointer'
          }`}
        >
          {isCheckedOut ? <CheckCircle2 className="w-7 h-7" /> : <LogOut className="w-7 h-7" />}
          <span>{isCheckedOut ? `Out · ${clockOut || ''}` : 'Check Out'}</span>
        </button>
      </div>

      {busy && (
        <p className="text-xs text-sky-300 text-center font-semibold">
          Getting your exact location{gpsAccuracy !== null ? ` · ±${gpsAccuracy} m` : '…'}
        </p>
      )}

      {isCheckedIn && !isCheckedOut && !busy && (
        <p className="text-[11px] text-slate-500 text-center">Add or edit your daily work report any time from the Work Tasks tab.</p>
      )}

      {isCheckedOut && (
        <div className="flex items-center justify-center gap-2 text-xs text-slate-300">
          <Clock className="w-4 h-4 text-slate-400" />
          Worked <strong className="text-white">{Math.floor(workedMins / 60)}h {workedMins % 60}m</strong> today
        </div>
      )}

      {dayReport?.description && (
        <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2 flex items-center gap-1.5">
            <ClipboardList className="w-3.5 h-3.5" /> Today&apos;s report
          </p>
          <ul className="text-sm text-slate-200 space-y-1">
            {dayReport.description.split('\n').map((line, i) => (
              <li key={i} className="flex gap-2"><span className="text-orange-400">•</span><span>{line.replace(/^[-•*–]\s*/, '')}</span></li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div className="p-3 bg-red-950/50 text-red-300 border border-red-800/80 rounded-2xl text-xs font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="p-3 bg-emerald-950/50 text-emerald-300 border border-emerald-800/80 rounded-2xl text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{successMsg}</span>
        </div>
      )}
    </div>
  );
}
