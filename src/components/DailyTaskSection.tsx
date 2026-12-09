'use client';

import React from 'react';
import WorkSheetGrid from './WorkSheetGrid';
import AdminWorkSheet from './AdminWorkSheet';

interface DailyTaskSectionProps {
  /** Set for an employee (their own sheet); omit for the management view */
  userId?: string;
  /** Management only: may edit employees' reports */
  canEdit?: boolean;
}

export default function DailyTaskSection({ userId, canEdit = false }: DailyTaskSectionProps) {
  if (userId) return <WorkSheetGrid userId={userId} />;
  return <AdminWorkSheet canEdit={canEdit} />;
}
