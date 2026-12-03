import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import User from '@/models/User';
import Attendance from '@/models/Attendance';
import DailyTask from '@/models/DailyTask';
import CompanySettings from '@/models/CompanySettings';
import { getTodayDateString, DEFAULT_TIMEZONE } from '@/lib/attendanceUtils';
import { computeEmployeePayroll, monthBounds, PORTAL_INCEPTION_DATE } from '@/lib/payroll';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const isManagement = ['developer', 'admin', 'ceo', 'manager'].includes(session.role);

    // If regular employee, only allow viewing self
    if (!isManagement && session.userId !== id) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    await connectToDatabase();

    const employee = await User.findById(id).select('-password -verificationCode -verificationCodeExpires -resetPasswordCode -resetPasswordExpires -codeAttempts').lean();
    if (!employee) {
      return NextResponse.json({ success: false, error: 'Employee not found' }, { status: 404 });
    }

    const settings = await CompanySettings.findOne().lean();
    const timezone = settings?.timezone || DEFAULT_TIMEZONE;
    const todayDate = getTodayDateString(new Date(), timezone);
    const currentMonth = todayDate.substring(0, 7); // "YYYY-MM"

    // 1. Today's Attendance
    const todayAttendance = await Attendance.findOne({ user: id, date: todayDate }).lean();

    // 2. Current month payroll (shared calculation with Salary Sheet & Excel export)
    const { year } = monthBounds(currentMonth);
    const yearStart = year === Number(PORTAL_INCEPTION_DATE.substring(0, 4)) ? PORTAL_INCEPTION_DATE : `${year}-01-01`;
    const yearAttendance = await Attendance.find({
      user: id,
      date: { $gte: yearStart, $lte: monthBounds(currentMonth).monthEnd },
    }).lean();
    const p = computeEmployeePayroll(employee, yearAttendance, settings, currentMonth, todayDate);

    // 3. Daily Tasks Submissions (recent 50)
    const tasks = await DailyTask.find({ user: id })
      .sort({ date: -1, createdAt: -1 })
      .limit(50)
      .lean();

    // 4. Recent Attendance Log (last 30 entries)
    const recentAttendance = await Attendance.find({ user: id })
      .sort({ date: -1 })
      .limit(30)
      .lean();

    return NextResponse.json({
      success: true,
      employee: {
        ...employee,
        dailyRate: p.dailyRate,
      },
      todayDate,
      todayAttendance: todayAttendance || null,
      monthlySummary: {
        month: currentMonth,
        baseSalary: p.baseSalary,
        dailyRate: p.dailyRate,
        presentDays: p.presentDays,
        lateDays: p.lateDays,
        wfhDays: p.wfhDays,
        rosteredOffs: p.rosteredOffs,
        concessionDays: p.concessionDays,
        unmarkedDays: p.unmarkedDays,
        totalOffs: p.totalOffs,
        allowedOffs: p.allowedOffs,
        excessOffs: p.excessOffs,
        totalHalfLeaves: p.totalHalfLeaves,
        allowedHalfLeaves: p.allowedHalfLeaves,
        excessHalfLeaves: p.excessHalfLeaves,
        yearlyQuota: p.yearlyQuota,
        cumulativeAccruedLeaves: p.cumulativeAccruedLeaves,
        priorCarryForwardLeaves: p.priorCarryForwardLeaves,
        leaveAllowanceThisMonth: p.leaveAllowanceThisMonth,
        currentMonthLeavesTaken: p.currentMonthLeavesTaken,
        totalYearLeavesTaken: p.totalYearLeavesTaken,
        excessLeaves: p.excessLeaves,
        remainingLeaveBalance: p.remainingLeaveBalance,
        notEmployedDays: p.notEmployedDays,
        prorationDeduction: p.prorationDeduction,
        offDeduction: p.offDeduction,
        halfLeaveDeduction: p.halfLeaveDeduction,
        leaveDeduction: p.leaveDeduction,
        taxDeduction: p.taxDeduction,
        taxableIncome: p.taxableIncome,
        totalDeduction: p.totalDeduction,
        netSalary: p.netSalary,
      },
      tasks,
      recentAttendance,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error fetching employee overview';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
