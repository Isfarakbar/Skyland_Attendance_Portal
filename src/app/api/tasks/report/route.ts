import { NextRequest, NextResponse, after } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import DailyTask from '@/models/DailyTask';
import Attendance from '@/models/Attendance';
import User from '@/models/User';
import CompanySettings from '@/models/CompanySettings';
import { getCachedSettings } from '@/lib/settingsCache';
import { normalizeReport, validateReport } from '@/lib/taskReportRules';
import { isSheetsConfigured, syncReportToSheet } from '@/lib/googleSheets';
import { getTodayDateString, DEFAULT_TIMEZONE, isValidDateParam } from '@/lib/attendanceUtils';

/** Adds or edits the signed-in employee's work report for today or any earlier day. Empty text removes it. */
export async function PUT(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const { date, description, userId } = await req.json().catch(() => ({}));
    if (typeof date !== 'string' || !isValidDateParam(date)) {
      return NextResponse.json({ success: false, error: 'Please pick a valid date' }, { status: 400 });
    }

    await connectToDatabase();

    // Admins (and developers) may edit any employee's report; everyone else only their own
    let ownerId = session.userId;
    if (typeof userId === 'string' && userId !== session.userId) {
      if (!['developer', 'admin'].includes(session.role)) {
        return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
      }
      if (!(await User.exists({ _id: userId }))) {
        return NextResponse.json({ success: false, error: 'Employee not found' }, { status: 404 });
      }
      ownerId = userId;
    }
    const settings = await getCachedSettings();
    const todayStr = getTodayDateString(new Date(), settings?.timezone || DEFAULT_TIMEZONE);
    if (date > todayStr) {
      return NextResponse.json({ success: false, error: 'You cannot write a report for a future date' }, { status: 400 });
    }

    const text = normalizeReport(typeof description === 'string' ? description : '');
    if (!text) {
      await DailyTask.deleteOne({ user: ownerId, date, isDayReport: true });
      return NextResponse.json({ success: true, removed: true, message: 'Report cleared' });
    }
    const problem = validateReport(text);
    if (problem) {
      return NextResponse.json({ success: false, error: problem }, { status: 400 });
    }

    const att = await Attendance.findOne({ user: ownerId, date }).select('totalWorkMinutes clockOut').lean();
    const set: Record<string, unknown> = {
      title: 'Daily Work Report',
      description: text,
      status: 'COMPLETED',
      sheetSyncedAt: null,
      sheetSyncError: null,
    };
    if (att?.clockOut) set.hoursSpent = Math.round(((att.totalWorkMinutes || 0) / 60) * 10) / 10;

    const report = await DailyTask.findOneAndUpdate(
      { user: ownerId, date, isDayReport: true },
      { $set: set, $setOnInsert: { isDayReport: true } },
      { upsert: true, returnDocument: 'after' }
    );

    if (isSheetsConfigured()) {
      const id = String(report._id);
      after(async () => { await syncReportToSheet(id); });
    }
    return NextResponse.json({ success: true, message: 'Report saved', report });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Could not save report';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
