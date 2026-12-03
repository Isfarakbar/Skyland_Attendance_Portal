import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import DailyTask from '@/models/DailyTask';
import { isSheetsConfigured, getSheetUrl, getServiceAccountEmail, syncPendingReports, rebuildSheet } from '@/lib/googleSheets';

// Rebuilding writes every employee's tab, which can take a while
export const maxDuration = 60;

const SHEET_ROLES = ['developer', 'admin', 'ceo'];

/** Google Sheet status for the Task Reports screen. */
export async function GET() {
  try {
    const session = await getSession();
    if (!session || !SHEET_ROLES.includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }
    await connectToDatabase();
    const [total, pending, failed] = await Promise.all([
      DailyTask.countDocuments({ isDayReport: true }),
      DailyTask.countDocuments({ isDayReport: true, sheetSyncedAt: null }),
      DailyTask.findOne({ isDayReport: true, sheetSyncedAt: null, sheetSyncError: { $ne: null } })
        .sort({ updatedAt: -1 }).select('sheetSyncError').lean(),
    ]);
    return NextResponse.json({
      success: true,
      configured: isSheetsConfigured(),
      sheetUrl: getSheetUrl(),
      serviceAccountEmail: getServiceAccountEmail(),
      totalReports: total,
      pendingReports: pending,
      lastError: failed?.sheetSyncError || null,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error reading sheet status';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/** { action: 'sync' } pushes reports not yet in the sheet; { action: 'rebuild' } rewrites the whole sheet. */
export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session || !SHEET_ROLES.includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }
    if (!isSheetsConfigured()) {
      return NextResponse.json({ success: false, error: 'Google Sheet is not connected yet' }, { status: 400 });
    }
    const { action } = await req.json().catch(() => ({}));
    if (action === 'rebuild') {
      const r = await rebuildSheet();
      return NextResponse.json({ success: true, message: `Sheet rebuilt: ${r.reports} reports across ${r.employees} employees` });
    }
    if (action === 'sync') {
      const r = await syncPendingReports();
      if (r.failed > 0) {
        return NextResponse.json({ success: false, error: `${r.synced} synced, ${r.failed} failed. See the error shown on screen.` }, { status: 502 });
      }
      return NextResponse.json({ success: true, message: r.synced ? `${r.synced} report${r.synced === 1 ? '' : 's'} sent to the sheet` : 'Everything is already in the sheet' });
    }
    return NextResponse.json({ success: false, error: 'Unknown action' }, { status: 400 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Google Sheets sync failed';
    return NextResponse.json({ success: false, error: message }, { status: 502 });
  }
}
