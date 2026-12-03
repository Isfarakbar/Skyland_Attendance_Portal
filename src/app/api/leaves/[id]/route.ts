import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import LeaveRequest from '@/models/LeaveRequest';
import User from '@/models/User';

type BalanceKey = 'sick' | 'casual' | 'annual';
const balanceKeyOf = (leaveType: string): BalanceKey | null => {
  const key = leaveType.toLowerCase();
  return key === 'sick' || key === 'casual' || key === 'annual' ? key : null;
};

/** Returns days taken off the balance back to the user (only what was actually deducted). */
async function refundLeaveBalance(leave: { user: import('mongoose').Types.ObjectId; leaveType: string; daysCount: number; balanceDeducted?: number | null }) {
  const type = balanceKeyOf(leave.leaveType);
  if (!type) return;
  const amount = typeof leave.balanceDeducted === 'number' ? leave.balanceDeducted : leave.daysCount;
  if (amount <= 0) return;
  await User.updateOne({ _id: leave.user, [`leaveBalance.${type}`]: { $exists: true } }, { $inc: { [`leaveBalance.${type}`]: amount } });
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !['developer', 'admin', 'ceo', 'manager'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Management only' }, { status: 403 });
    }

    const { id } = await params;
    const { status, reviewNote, confirmOverdraw } = await req.json();

    if (!['APPROVED', 'REJECTED'].includes(status)) {
      return NextResponse.json({ success: false, error: 'Status must be APPROVED or REJECTED' }, { status: 400 });
    }

    await connectToDatabase();

    const leave = await LeaveRequest.findById(id);
    if (!leave) {
      return NextResponse.json({ success: false, error: 'Leave request not found' }, { status: 404 });
    }

    // Managers and admins cannot review their own requests (CEO / developer have no one above them)
    if (String(leave.user) === session.userId && ['manager', 'admin'].includes(session.role)) {
      return NextResponse.json(
        { success: false, error: 'You cannot approve or reject your own leave request. Please ask the CEO.' },
        { status: 403 }
      );
    }

    const previousStatus = leave.status;
    const isNewApproval = status === 'APPROVED' && previousStatus !== 'APPROVED';
    const balanceType = balanceKeyOf(leave.leaveType);
    let deductAmount = 0;
    let overdrawNote = '';

    if (isNewApproval && balanceType) {
      const user = await User.findById(leave.user).select('leaveBalance name').lean();
      const available = user?.leaveBalance?.[balanceType];
      if (typeof available === 'number') {
        deductAmount = Math.min(available, leave.daysCount);
        const shortfall = leave.daysCount - deductAmount;
        if (shortfall > 0) {
          if (!confirmOverdraw) {
            return NextResponse.json(
              {
                success: false,
                requiresConfirmation: true,
                error: `${user?.name || 'This employee'} has only ${available} ${balanceType} day(s) left but requested ${leave.daysCount}. Approving will use all remaining balance and ${shortfall} day(s) will exceed it.`,
              },
              { status: 409 }
            );
          }
          overdrawNote = `[Approved ${shortfall} day(s) beyond ${balanceType} balance]`;
        }
      }
    }

    leave.status = status;
    leave.reviewNote = [reviewNote || '', overdrawNote].filter(Boolean).join(' ');
    leave.reviewedBy = session.userId as unknown as import('mongoose').Types.ObjectId;
    if (isNewApproval) leave.balanceDeducted = deductAmount;

    await leave.save();

    // Deduct leave balance & sync Attendance if newly APPROVED
    if (isNewApproval) {
      if (balanceType && deductAmount > 0) {
        await User.updateOne({ _id: leave.user }, { $inc: { [`leaveBalance.${balanceType}`]: -deductAmount } });
      }

      // Automatically sync to Attendance (skip non-working days on multi-day leaves & preserve real punches)
      const Attendance = (await import('@/models/Attendance')).default;
      const CompanySettings = (await import('@/models/CompanySettings')).default;
      const settings = await CompanySettings.findOne().lean();
      const workingDays = Array.isArray(settings?.workingDays) && settings.workingDays.length > 0
        ? settings.workingDays
        : [1, 2, 3, 4, 5];

      const attStatus = leave.leaveType === 'HALF_LEAVE' ? 'HALF_LEAVE' : 'ON_LEAVE';
      const isSingleDay = leave.startDate === leave.endDate;
      const curr = new Date(leave.startDate + 'T00:00:00Z');
      const end = new Date(leave.endDate + 'T00:00:00Z');

      while (curr <= end) {
        const dayOfWeek = curr.getUTCDay();
        if (isSingleDay || workingDays.includes(dayOfWeek)) {
          const dateStr = curr.toISOString().substring(0, 10);
          const existingAtt = await Attendance.findOne({ user: leave.user, date: dateStr });

          if (!existingAtt || !existingAtt.clockIn || attStatus === 'HALF_LEAVE') {
            await Attendance.findOneAndUpdate(
              { user: leave.user, date: dateStr },
              {
                $set: {
                  status: attStatus,
                  isNoteOnly: false,
                  notes: `Approved Leave: ${leave.leaveType} (${leave.reason || 'Management Approved'})`,
                  ...(existingAtt?.source ? {} : { source: 'WEB' }),
                },
              },
              { upsert: true, returnDocument: 'after' }
            );
          }
        }
        curr.setUTCDate(curr.getUTCDate() + 1);
      }
    }
    // Refund leave balance and revert Attendance if changing from APPROVED to REJECTED
    else if (previousStatus === 'APPROVED' && status === 'REJECTED') {
      await refundLeaveBalance(leave);

      // Remove auto-generated leave attendance records without punches
      const Attendance = (await import('@/models/Attendance')).default;
      const curr = new Date(leave.startDate + 'T00:00:00Z');
      const end = new Date(leave.endDate + 'T00:00:00Z');
      while (curr <= end) {
        const dateStr = curr.toISOString().substring(0, 10);
        await Attendance.deleteOne({
          user: leave.user,
          date: dateStr,
          clockIn: null,
          status: { $in: ['ON_LEAVE', 'HALF_LEAVE'] },
        });
        curr.setUTCDate(curr.getUTCDate() + 1);
      }
    }

    return NextResponse.json({
      success: true,
      message: `Leave request has been ${status.toLowerCase()}`,
      leave,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error updating leave request';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    await connectToDatabase();

    const leave = await LeaveRequest.findById(id);
    if (!leave) {
      return NextResponse.json({ success: false, error: 'Leave request not found' }, { status: 404 });
    }

    const isOwner = leave.user.toString() === session.userId;
    const isManagement = ['developer', 'admin', 'ceo', 'manager'].includes(session.role);

    if (!isOwner && !isManagement) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    if (isOwner && !isManagement && leave.status !== 'PENDING') {
      return NextResponse.json(
        { success: false, error: 'Only pending leave requests can be cancelled by employee' },
        { status: 400 }
      );
    }

    // If deleting an approved leave, refund balance & clean up Attendance
    if (leave.status === 'APPROVED') {
      await refundLeaveBalance(leave);

      const Attendance = (await import('@/models/Attendance')).default;
      const curr = new Date(leave.startDate + 'T00:00:00Z');
      const end = new Date(leave.endDate + 'T00:00:00Z');
      while (curr <= end) {
        const dateStr = curr.toISOString().substring(0, 10);
        await Attendance.deleteOne({
          user: leave.user,
          date: dateStr,
          clockIn: null,
          status: { $in: ['ON_LEAVE', 'HALF_LEAVE'] },
        });
        curr.setUTCDate(curr.getUTCDate() + 1);
      }
    }

    await LeaveRequest.findByIdAndDelete(id);

    return NextResponse.json({
      success: true,
      message: 'Leave request cancelled successfully',
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error cancelling leave request';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
