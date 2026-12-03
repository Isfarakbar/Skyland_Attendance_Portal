import { NextRequest, NextResponse } from 'next/server';
import { getSession, setSessionCookie, removeSessionCookie } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { normalizeAvatar, withSmallAvatars } from '@/lib/avatar';
import User from '@/models/User';

export async function GET() {
  try {
    const session = await getSession();
    if (!session) {
      // Clear the cookie too: otherwise the proxy still sees a valid JWT and bounces
      // /login straight back to /dashboard (redirect loop for deactivated users).
      await removeSessionCookie();
      return NextResponse.json({ success: false, user: null }, { status: 401 });
    }

    await connectToDatabase();
    const user = await User.findById(session.userId).select('-password');
    if (!user || !user.isActive) {
      await removeSessionCookie();
      return NextResponse.json({ success: false, user: null }, { status: 401 });
    }

    // Sliding 365-day session renewal so installed mobile app users never get logged out
    await setSessionCookie({
      userId: user._id.toString(),
      email: user.email,
      name: user.name,
      role: user.role,
      employeeId: user.employeeId,
      department: user.department,
      designation: user.designation,
    });

    return NextResponse.json({
      success: true,
      user: {
        id: user._id.toString(),
        _id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        employeeId: user.employeeId,
        department: user.department,
        designation: user.designation,
        phone: user.phone || '',
        avatarUrl: (await withSmallAvatars({ avatarUrl: user.avatarUrl || '' })).avatarUrl,
        bio: user.bio || '',
        emergencyContact: user.emergencyContact || '',
        emergencyRelation: user.emergencyRelation || 'Family',
        address: user.address || '',
        dateOfBirth: user.dateOfBirth || '',
        gender: user.gender || 'Unspecified',
        cnic: user.cnic || '',
        shiftTiming: user.shiftTiming || '09:00 AM - 06:00 PM',
        reportingManager: user.reportingManager || 'CEO',
        employmentType: user.employmentType || 'Full-time Permanent',
        bankName: user.bankName || '',
        accountNumber: user.accountNumber || '',
        iban: user.iban || '',
        devices: Array.isArray(user.devices) ? user.devices : [],
        assignedDevices: Array.isArray(user.devices) ? user.devices : [],
        pensionFund: user.pensionFund || {
          enrolled: false,
          contributionPercent: 8,
          monthlyAmount: Math.round((user.baseSalary || 30000) * 0.08),
        },
        baseSalary: user.baseSalary || 30000,
        leaveBalance: user.leaveBalance || { sick: 8, casual: 10, annual: 14 },
        workMode: (user as any).workMode || 'OFFICE',
        weeklyOffDays: (user as any).weeklyOffDays || [0, 6],
        weeklyHalfDays: (user as any).weeklyHalfDays || [],
        joinDate: user.joinDate,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to fetch user session';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ success: false, error: 'Invalid request' }, { status: 400 });
    }
    const {
      name,
      phone,
      avatarUrl,
      bio,
      emergencyContact,
      emergencyRelation,
      address,
      dateOfBirth,
      gender,
      cnic,
      bankName,
      accountNumber,
      iban,
      devices,
      pensionFund,
      department,
      designation,
      shiftTiming,
      reportingManager,
      employmentType,
      baseSalary,
    } = body;

    if (name !== undefined && !name.trim()) {
      return NextResponse.json({ success: false, error: 'Name cannot be empty' }, { status: 400 });
    }

    await connectToDatabase();

    const currentUser = await User.findById(session.userId);
    if (!currentUser || !currentUser.isActive) {
      return NextResponse.json({ success: false, error: 'Account not found or deactivated' }, { status: 403 });
    }

    const isElevated = ['developer', 'admin', 'ceo'].includes(session.role);
    const updateFields: Record<string, unknown> = {};

    // Fields ANY employee can update (Personal contact, profile & bank deposit)
    if (name !== undefined) updateFields.name = name.trim();
    if (phone !== undefined) updateFields.phone = phone.trim();
    if (avatarUrl !== undefined) {
      try {
        updateFields.avatarUrl = await normalizeAvatar(avatarUrl);
      } catch (e) {
        return NextResponse.json({ success: false, error: e instanceof Error ? e.message : 'Invalid photo' }, { status: 400 });
      }
    }
    if (bio !== undefined) updateFields.bio = bio.trim();
    if (emergencyContact !== undefined) updateFields.emergencyContact = emergencyContact.trim();
    if (emergencyRelation !== undefined) updateFields.emergencyRelation = emergencyRelation.trim();
    if (address !== undefined) updateFields.address = address.trim();
    if (dateOfBirth !== undefined) {
      const cleanDob = typeof dateOfBirth === 'string' ? dateOfBirth.trim() : '';
      updateFields.dateOfBirth = cleanDob ? (cleanDob.includes('T') ? cleanDob.split('T')[0] : cleanDob) : '';
    }
    if (gender !== undefined) updateFields.gender = gender.trim();
    if (cnic !== undefined) updateFields.cnic = cnic.trim();
    if (bankName !== undefined) updateFields.bankName = bankName.trim();
    if (accountNumber !== undefined) updateFields.accountNumber = accountNumber.trim();
    if (iban !== undefined) updateFields.iban = iban.trim();

    // STRICT PERMISSION CHECK: Company equipment, compensation, and HR settings
    // CANNOT be edited by regular staff. Only Operations Admin / CEO / Developer can modify them.
    if (isElevated) {
      if (devices !== undefined) updateFields.devices = devices;
      if (pensionFund !== undefined) updateFields.pensionFund = pensionFund;
      if (department !== undefined) updateFields.department = department.trim();
      if (designation !== undefined) updateFields.designation = designation.trim();
      if (shiftTiming !== undefined) updateFields.shiftTiming = shiftTiming.trim();
      if (reportingManager !== undefined) updateFields.reportingManager = reportingManager.trim();
      if (employmentType !== undefined) updateFields.employmentType = employmentType.trim();
      if (baseSalary !== undefined && !isNaN(Number(baseSalary))) updateFields.baseSalary = Number(baseSalary);
    }

    const updatedUser = await User.findByIdAndUpdate(
      session.userId,
      { $set: updateFields },
      { returnDocument: 'after' }
    ).select('-password');

    if (!updatedUser) {
      return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    }

    // Refresh session cookie with updated profile info
    await setSessionCookie({
      userId: updatedUser._id.toString(),
      email: updatedUser.email,
      name: updatedUser.name,
      role: updatedUser.role,
      employeeId: updatedUser.employeeId,
      department: updatedUser.department,
      designation: updatedUser.designation,
    });

    return NextResponse.json({
      success: true,
      message: 'Profile updated successfully',
      user: {
        id: updatedUser._id.toString(),
        _id: updatedUser._id.toString(),
        name: updatedUser.name,
        email: updatedUser.email,
        role: updatedUser.role,
        employeeId: updatedUser.employeeId,
        department: updatedUser.department,
        designation: updatedUser.designation,
        phone: updatedUser.phone || '',
        avatarUrl: updatedUser.avatarUrl || '',
        bio: updatedUser.bio || '',
        emergencyContact: updatedUser.emergencyContact || '',
        emergencyRelation: updatedUser.emergencyRelation || 'Family',
        address: updatedUser.address || '',
        dateOfBirth: updatedUser.dateOfBirth || '',
        gender: updatedUser.gender || 'Unspecified',
        cnic: updatedUser.cnic || '',
        shiftTiming: updatedUser.shiftTiming || '09:00 AM - 06:00 PM',
        reportingManager: updatedUser.reportingManager || 'CEO',
        employmentType: updatedUser.employmentType || 'Full-time Permanent',
        bankName: updatedUser.bankName || '',
        accountNumber: updatedUser.accountNumber || '',
        iban: updatedUser.iban || '',
        devices: Array.isArray(updatedUser.devices) ? updatedUser.devices : [],
        assignedDevices: Array.isArray(updatedUser.devices) ? updatedUser.devices : [],
        pensionFund: updatedUser.pensionFund,
        baseSalary: updatedUser.baseSalary,
        leaveBalance: updatedUser.leaveBalance,
        joinDate: updatedUser.joinDate,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error updating profile';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
