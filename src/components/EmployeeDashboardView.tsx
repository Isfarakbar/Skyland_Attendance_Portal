'use client';

import React from 'react';
import FieldCheckInWidget from '@/components/FieldCheckInWidget';

interface EmployeeDashboardViewProps {
  user: any;
  todayData: any;
  onRefresh: () => void;
}

/** Employee home: just today's check-in / check-out. Everything else lives in the menu. */
export default function EmployeeDashboardView({ user, todayData, onRefresh }: EmployeeDashboardViewProps) {
  const hour = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'Asia/Karachi' }));
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const firstName = (user?.name || '').split(' ')[0];
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Karachi' });

  return (
    <div className="max-w-xl mx-auto space-y-5 animate-in fade-in duration-200">
      <div className="text-center pt-2">
        <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
          {greeting}{firstName ? `, ${firstName}` : ''}
        </h1>
        <p className="text-sm text-slate-400 mt-1">{today}</p>
      </div>
      <FieldCheckInWidget todayData={todayData} onRefresh={onRefresh} />
    </div>
  );
}
