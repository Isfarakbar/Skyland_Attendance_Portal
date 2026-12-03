import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { normalizeAvatar } from '@/lib/avatar';
import User from '@/models/User';

const SENSITIVE_FIELDS = '-password -verificationCode -verificationCodeExpires -resetPasswordCode -resetPasswordExpires';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !['developer', 'admin', 'ceo', 'manager'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Management only' }, { status: 403 });
    }

    const { id } = await params;
    await connectToDatabase();

    const employee = await User.findById(id).select(SENSITIVE_FIELDS).lean();
    if (!employee) {
      return NextResponse.json({ success: false, error: 'Employee not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      employee,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error fetching employee profile';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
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
    const body = await req.json();

    await connectToDatabase();

    const targetEmployee = await User.findById(id);
    if (!targetEmployee) {
      return NextResponse.json({ success: false, error: 'Employee not found' }, { status: 404 });
    }

    if (targetEmployee.role === 'developer' && session.role !== 'developer') {
      return NextResponse.json({ success: false, error: 'Cannot modify a Developer account' }, { status: 403 });
    }

    // Managers may only manage regular staff. Without this, a manager could reset an
    // Admin/CEO password (or deactivate them) and take over a higher-privileged account.
    if (session.role === 'manager' && ['admin', 'ceo', 'manager'].includes(targetEmployee.role) && String(targetEmployee._id) !== session.userId) {
      return NextResponse.json({ success: false, error: 'Managers cannot modify Admin, CEO or other Manager accounts' }, { status: 403 });
    }
    if (session.role === 'manager' && String(targetEmployee._id) === session.userId && (
        (body.role !== undefined && body.role !== targetEmployee.role) ||
        (body.baseSalary !== undefined && Number(body.baseSalary) !== Number(targetEmployee.baseSalary)) ||
        (body.isActive !== undefined && Boolean(body.isActive) !== Boolean(targetEmployee.isActive)))) {
      return NextResponse.json({ success: false, error: 'Managers cannot change their own role, salary or active status' }, { status: 403 });
    }

    if (body.role !== undefined) {
      if (body.role === 'developer' && session.role !== 'developer') {
        return NextResponse.json({ success: false, error: 'Only a Developer can assign the developer role' }, { status: 403 });
      }
      if (['admin', 'ceo'].includes(body.role) && !['developer', 'admin', 'ceo'].includes(session.role)) {
        return NextResponse.json({ success: false, error: 'Insufficient permissions to assign Admin or CEO role' }, { status: 403 });
      }
    }

    if (body.email !== undefined) {
      const normalizedEmail = String(body.email).toLowerCase().trim();
      const emailConflict = await User.findOne({ email: normalizedEmail, _id: { $ne: id } });
      if (emailConflict) {
        return NextResponse.json({ success: false, error: `Email ${normalizedEmail} is already used by ${emailConflict.name}` }, { status: 400 });
      }
      body.email = normalizedEmail;
    }

    if (body.employeeId !== undefined) {
      const normalizedEmpId = String(body.employeeId).toUpperCase().trim();
      const empIdConflict = await User.findOne({ employeeId: normalizedEmpId, _id: { $ne: id } });
      if (empIdConflict) {
        return NextResponse.json({ success: false, error: `Employee ID ${normalizedEmpId} is already assigned to ${empIdConflict.name}` }, { status: 400 });
      }
      body.employeeId = normalizedEmpId;
    }

    const allowedFields = [
      'name',
      'email',
      'employeeId',
      'role',
      'department',
      'designation',
      'phone',
      'isActive',
      'leaveBalance',
      'baseSalary',
      'avatarUrl',
      'bio',
      'emergencyContact',
      'emergencyRelation',
      'address',
      'dateOfBirth',
      'gender',
      'cnic',
      'shiftTiming',
      'reportingManager',
      'employmentType',
      'bankName',
      'accountNumber',
      'iban',
      'devices',
      'pensionFund',
      'taxSettings',
      'workMode',
      'weeklyOffDays',
      'weeklyHalfDays',
    ];
    const updateData: Record<string, unknown> = {};

    for (const field of allowedFields) {
      if (body[field] !== undefined) {
        updateData[field] = body[field];
      }
    }

    if (body.avatarUrl !== undefined) {
      try {
        updateData.avatarUrl = await normalizeAvatar(body.avatarUrl);
      } catch (e) {
        return NextResponse.json({ success: false, error: e instanceof Error ? e.message : 'Invalid photo' }, { status: 400 });
      }
    }

    if (body.dateOfBirth !== undefined) {
      const cleanDob = typeof body.dateOfBirth === 'string' ? body.dateOfBirth.trim() : '';
      updateData.dateOfBirth = cleanDob ? (cleanDob.includes('T') ? cleanDob.split('T')[0] : cleanDob) : '';
    }

    const DAY_MAP: Record<string, number> = {
      SUN: 0, SUNDAY: 0,
      MON: 1, MONDAY: 1,
      TUE: 2, TUESDAY: 2,
      WED: 3, WEDNESDAY: 3,
      THU: 4, THURSDAY: 4,
      FRI: 5, FRIDAY: 5,
      SAT: 6, SATURDAY: 6,
    };

    const sanitizeDays = (arr: unknown): number[] => {
      if (!Array.isArray(arr)) return [];
      return arr
        .map((d) => {
          if (typeof d === 'number' && !isNaN(d) && d >= 0 && d <= 6) return d;
          if (typeof d === 'string') {
            const upper = d.trim().toUpperCase();
            if (DAY_MAP[upper] !== undefined) return DAY_MAP[upper];
            const parsed = parseInt(upper, 10);
            if (!isNaN(parsed) && parsed >= 0 && parsed <= 6) return parsed;
          }
          return null;
        })
        .filter((d): d is number => d !== null);
    };

    if (body.weeklyOffDays !== undefined) {
      updateData.weeklyOffDays = sanitizeDays(body.weeklyOffDays);
    }

    if (body.weeklyHalfDays !== undefined) {
      updateData.weeklyHalfDays = sanitizeDays(body.weeklyHalfDays);
    }

    if (body.joinDate !== undefined) {
      if (body.joinDate) {
        const parsedJoin = new Date(body.joinDate);
        if (!isNaN(parsedJoin.getTime())) {
          updateData.joinDate = parsedJoin;
        }
      }
    }

    // Exit date drives final-month salary pro-rating. Deactivating records it (defaults
    // to today); reactivating clears it.
    const parsedExit = body.exitDate ? new Date(body.exitDate) : null;
    const validExit = parsedExit && !isNaN(parsedExit.getTime()) ? parsedExit : null;
    if (body.isActive === false && targetEmployee.isActive !== false) {
      updateData.exitDate = validExit || new Date();
    } else if (body.isActive === true) {
      updateData.exitDate = null;
    } else if (body.exitDate !== undefined && targetEmployee.isActive === false) {
      updateData.exitDate = validExit;
    }

    if (typeof body.newPassword === 'string' && body.newPassword.trim().length > 0) {
      if (body.newPassword.trim().length < 6) {
        return NextResponse.json({ success: false, error: 'New password must be at least 6 characters' }, { status: 400 });
      }
      updateData.password = await bcrypt.hash(body.newPassword.trim(), 10);
      updateData.isEmailVerified = true;
    }

    const updatedUser = await User.findByIdAndUpdate(id, updateData, { returnDocument: 'after', runValidators: true }).select(SENSITIVE_FIELDS);
    if (!updatedUser) {
      return NextResponse.json({ success: false, error: 'Employee not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      message: 'Employee updated successfully',
      employee: updatedUser,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error updating employee';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !['developer', 'admin', 'ceo'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Super Admin/Developer only' }, { status: 403 });
    }

    const { id } = await params;
    if (id === session.userId) {
      return NextResponse.json({ success: false, error: 'Cannot delete your own master account' }, { status: 400 });
    }

    await connectToDatabase();

    const user = await User.findById(id);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Employee not found' }, { status: 404 });
    }

    if (user.role === 'developer' && session.role !== 'developer') {
      return NextResponse.json({ success: false, error: 'Cannot delete a Developer account' }, { status: 403 });
    }
    if (user.role === 'ceo' && !['developer', 'ceo'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Only the CEO or a Developer can delete a CEO account' }, { status: 403 });
    }

    // Cascade delete related records
    const mongoose = (await import('mongoose')).default;
    await mongoose.connection.collection('attendances').deleteMany({ user: user._id });
    await mongoose.connection.collection('dailytasks').deleteMany({ user: user._id });
    await mongoose.connection.collection('leaverequests').deleteMany({ user: user._id });
    await User.findByIdAndDelete(id);

    return NextResponse.json({
      success: true,
      message: `Employee ${user.name} and all their records successfully deleted`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error deleting employee';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

