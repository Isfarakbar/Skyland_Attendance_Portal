import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import Attendance from '@/models/Attendance';
import { calculateWorkMinutes, calculateBreakMinutes, parseTimeToDate } from '@/lib/attendanceUtils';

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session || !['developer', 'admin', 'ceo', 'manager'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Management only' }, { status: 403 });
    }

    const { userId, date, clockIn, clockOut, status, notes, regularizedReason, employeeNote, hasConcession, concessionReason } = await req.json();

    if (!userId || !date) {
      return NextResponse.json({ success: false, error: 'User ID and date are required' }, { status: 400 });
    }

    // Managers/admins must not regularize or waive their own attendance (they are on payroll)
    if (String(userId) === session.userId && ['manager', 'admin'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'You cannot adjust your own attendance. Please ask the CEO.' }, { status: 403 });
    }

    await connectToDatabase();

    let attendance = await Attendance.findOne({ user: userId, date });

    const isOff = status === 'OFF' || status === 'ABSENT';
    const isWfh = status === 'WFH';
    const clockInDate = isOff ? null : parseTimeToDate(date, clockIn);
    const clockOutDate = isOff ? null : parseTimeToDate(date, clockOut);

    if (!attendance) {
      const workMins = calculateWorkMinutes(clockInDate, clockOutDate, 0);
      attendance = await Attendance.create({
        user: userId,
        date,
        clockIn: clockInDate,
        clockOut: clockOutDate,
        status: status || 'PRESENT',
        workMode: isWfh ? 'WFH' : 'OFFICE',
        isWorkFromHome: isWfh,
        totalWorkMinutes: workMins,
        totalBreakMinutes: 0,
        notes: notes || '',
        employeeNote: typeof employeeNote === 'string' ? employeeNote.trim().slice(0, 25) : '',
        hasConcession: Boolean(hasConcession),
        concessionReason: Boolean(hasConcession) ? (concessionReason ? String(concessionReason).trim() : 'Approved by Executive Management') : '',
        concessionGrantedBy: Boolean(hasConcession) ? (session.userId as any) : undefined,
        concessionGrantedAt: Boolean(hasConcession) ? new Date() : undefined,
        isRegularized: true,
        isNoteOnly: false,
        regularizedReason: regularizedReason || 'Manual adjustment by Management',
        regularizedBy: session.userId as any,
      });
    } else {
      if (clockIn !== undefined || isOff) attendance.clockIn = clockInDate;
      if (clockOut !== undefined || isOff) attendance.clockOut = clockOutDate;
      if (status) {
        attendance.status = status;
        if (isWfh) {
          attendance.workMode = 'WFH';
          attendance.isWorkFromHome = true;
        } else if (attendance.workMode === 'WFH' && (status === 'PRESENT' || status === 'OFF' || status === 'LATE')) {
          attendance.workMode = 'OFFICE';
          attendance.isWorkFromHome = false;
        }
      }
      if (notes !== undefined) attendance.notes = notes;
      if (employeeNote !== undefined) attendance.employeeNote = typeof employeeNote === 'string' ? employeeNote.trim().slice(0, 25) : '';
      if (hasConcession !== undefined) {
        attendance.hasConcession = Boolean(hasConcession);
        if (attendance.hasConcession) {
          attendance.concessionReason = concessionReason ? String(concessionReason).trim() : 'Approved by Executive Management';
          attendance.concessionGrantedBy = session.userId as unknown as import('mongoose').Types.ObjectId;
          attendance.concessionGrantedAt = new Date();
        } else {
          attendance.concessionReason = '';
          attendance.concessionGrantedBy = null as any;
          attendance.concessionGrantedAt = null as any;
        }
      }
      attendance.isRegularized = true;
      attendance.isNoteOnly = false;
      attendance.regularizedReason = regularizedReason || 'Manual adjustment by Management';
      attendance.regularizedBy = session.userId as unknown as import('mongoose').Types.ObjectId;

      const breakMins = calculateBreakMinutes(attendance.breaks || []);
      attendance.totalWorkMinutes = calculateWorkMinutes(attendance.clockIn, attendance.clockOut, breakMins);
      await attendance.save();
    }

    return NextResponse.json({
      success: true,
      message: 'Attendance successfully adjusted',
      attendance,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error adjusting attendance';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session || !['developer', 'admin', 'ceo', 'manager'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Management only' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const attendanceId = searchParams.get('id');
    const userId = searchParams.get('userId');
    const date = searchParams.get('date');

    if (userId && userId === session.userId && ['manager', 'admin'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'You cannot delete your own attendance records.' }, { status: 403 });
    }

    if (!attendanceId && (!userId || !date)) {
      return NextResponse.json(
        { success: false, error: 'Either attendance ID or both userId and date are required' },
        { status: 400 }
      );
    }

    await connectToDatabase();

    if (attendanceId && ['manager', 'admin'].includes(session.role)) {
      const target = await Attendance.findById(attendanceId).select('user').lean();
      if (target && String(target.user) === session.userId) {
        return NextResponse.json({ success: false, error: 'You cannot delete your own attendance records.' }, { status: 403 });
      }
    }

    let deleted = null;
    if (attendanceId) {
      deleted = await Attendance.findByIdAndDelete(attendanceId);
    } else if (userId && date) {
      deleted = await Attendance.findOneAndDelete({ user: userId, date });
    }

    if (!deleted) {
      return NextResponse.json({ success: false, error: 'Attendance record not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      message: 'Attendance record successfully deleted',
      deletedId: deleted._id,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error deleting attendance record';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
