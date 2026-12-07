import React from 'react';
import { isApproximate } from '@/lib/locationRules';

/** Shows how accurate a recorded GPS location was; flags approximate (Wi-Fi) readings. */
export default function LocationAccuracyBadge({ accuracy, label }: { accuracy?: number | null; label?: string }) {
  const acc = Number(accuracy);
  if (!Number.isFinite(acc) || acc <= 0) return null;
  const metres = `±${Math.round(acc)} m`;
  const prefix = label ? `${label} ` : '';
  if (isApproximate(acc)) {
    return (
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-amber-950/60 border border-amber-800/70 text-amber-300 text-[10px] font-bold whitespace-nowrap"
        title="Recorded without an exact GPS fix (usually a computer using Wi-Fi). The real position may be up to this far from the pin."
      >
        {prefix}Approximate {metres}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center text-[10px] font-semibold text-slate-500 whitespace-nowrap" title="GPS accuracy">
      {prefix}{metres}
    </span>
  );
}
