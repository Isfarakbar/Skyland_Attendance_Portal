import { connectToDatabase } from '@/lib/mongodb';
import DailyTask from '@/models/DailyTask';
import Attendance from '@/models/Attendance';
import User from '@/models/User';
import CompanySettings from '@/models/CompanySettings';
import { DEFAULT_TIMEZONE } from '@/lib/attendanceUtils';
import type { Types } from 'mongoose';

// Layout shared by the Google Sheet and the Excel download
export const REPORT_COLUMNS = [
  { header: 'Date', width: 100 },
  { header: 'Day', width: 90 },
  { header: 'Check-In', width: 85 },
  { header: 'Check-Out', width: 85 },
  { header: 'Hours Worked', width: 110 },
  { header: 'Work Mode', width: 95 },
  { header: 'Tasks Completed', width: 460 },
  { header: 'Submitted At', width: 150 },
] as const;
export const HEADER_ROW = 5; // 1-based row of the column headers; data starts below it
export const OVERVIEW_TITLE = 'Overview';

export type ReportRow = [string, string, string, string, string, string, string, string];

export interface ReportEmployee {
  _id: Types.ObjectId;
  name: string;
  employeeId: string;
  department?: string;
  designation?: string;
  isActive?: boolean;
  taskSheetTabId?: number | null;
}

export async function getCompanyTimezone(): Promise<{ timezone: string; companyName: string }> {
  await connectToDatabase();
  const settings = await CompanySettings.findOne().select('timezone companyName').lean();
  return { timezone: settings?.timezone || DEFAULT_TIMEZONE, companyName: settings?.companyName || 'Skyland Corporation' };
}

const time = (d: Date | null | undefined, tz: string) =>
  d ? new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(d)) : '-';

export function submittedAt(d: Date | null | undefined, tz: string) {
  if (!d) return '-';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
  }).format(new Date(d));
}

interface AttendanceLike {
  clockIn?: Date | null;
  clockOut?: Date | null;
  totalWorkMinutes?: number;
  workMode?: string;
  isWorkFromHome?: boolean;
}

export function buildRow(
  report: { date: string; description: string; updatedAt?: Date },
  att: AttendanceLike | null | undefined,
  tz: string
): ReportRow {
  const day = new Date(`${report.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const mins = att?.totalWorkMinutes || 0;
  const hours = att?.clockOut ? `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m` : '-';
  const mode = att ? (att.workMode === 'WFH' || att.isWorkFromHome ? 'Work From Home' : att.workMode === 'FIELD' ? 'Field / Site' : 'Office') : '-';
  // Bullet each line so the cell reads as a list of points
  const tasks = report.description
    .split('\n')
    .map((l) => l.replace(/^[-•*–]\s*/, '').trim())
    .filter(Boolean)
    .map((l) => `• ${l}`)
    .join('\n');
  return [report.date, day, time(att?.clockIn, tz), time(att?.clockOut, tz), hours, mode, tasks, submittedAt(report.updatedAt, tz)];
}

/** Sheet tab name: "Name (SKY-001)", stripped of characters Google Sheets rejects. */
export function tabTitleFor(user: Pick<ReportEmployee, 'name' | 'employeeId'>): string {
  const clean = `${user.name} (${user.employeeId})`.replace(/[[\]*?:/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const title = clean.slice(0, 90);
  return title.toLowerCase() === OVERVIEW_TITLE.toLowerCase() ? `${title} - Staff` : title;
}

/** Loads all day reports (optionally one user or one month), grouped per employee, oldest first. */
export async function loadReportsByEmployee(opts: { userId?: string; month?: string } = {}) {
  await connectToDatabase();
  const { timezone } = await getCompanyTimezone();
  const query: Record<string, unknown> = { isDayReport: true };
  if (opts.userId) query.user = opts.userId;
  if (opts.month) query.date = { $regex: `^${opts.month}` };

  const reports = await DailyTask.find(query).sort({ date: 1 }).lean();
  const userIds = [...new Set(reports.map((r) => String(r.user)))];
  const [users, attendance] = await Promise.all([
    User.find({ _id: { $in: userIds } }).select('name employeeId department designation isActive taskSheetTabId').lean<ReportEmployee[]>(),
    Attendance.find({ user: { $in: userIds }, date: { $in: [...new Set(reports.map((r) => r.date))] } })
      .select('user date clockIn clockOut totalWorkMinutes workMode isWorkFromHome')
      .lean(),
  ]);
  const attMap = new Map(attendance.map((a) => [`${a.user}|${a.date}`, a]));

  const byUser = new Map<string, { user: ReportEmployee; rows: ReportRow[]; reportIds: Types.ObjectId[] }>();
  for (const u of users) byUser.set(String(u._id), { user: u, rows: [], reportIds: [] });
  for (const r of reports) {
    const entry = byUser.get(String(r.user));
    if (!entry) continue; // report of a deleted user
    entry.rows.push(buildRow(r, attMap.get(`${r.user}|${r.date}`), timezone));
    entry.reportIds.push(r._id as Types.ObjectId);
  }
  const employees = [...byUser.values()].sort((a, b) => a.user.name.localeCompare(b.user.name));
  return { employees, timezone };
}
