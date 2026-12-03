import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import User from '@/models/User';
import { setSessionCookie, MAX_CODE_ATTEMPTS } from '@/lib/auth';
import { getClientIp, rateLimit } from '@/lib/rateLimit';

const INVALID_CODE = 'Invalid or expired verification code. Please check your email or request a new code.';

export async function POST(req: NextRequest) {
  try {
    const { email, code } = await req.json().catch(() => ({}));

    if (!email || !code) {
      return NextResponse.json(
        { success: false, error: 'Email and 6-digit verification code are required' },
        { status: 400 }
      );
    }

    const blocked = await rateLimit(`verify:ip:${getClientIp(req)}`, 30, 15 * 60);
    if (blocked) return blocked;

    await connectToDatabase();

    const normalizedEmail = String(email).toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    // Same response for unknown emails so the endpoint cannot be used to discover accounts
    if (!user) {
      return NextResponse.json({ success: false, error: INVALID_CODE }, { status: 400 });
    }

    // An already-verified account must log in with its password. (Previously this branch
    // issued a session cookie without checking any code, letting anyone log in as any user.)
    if (user.isEmailVerified) {
      return NextResponse.json(
        { success: false, alreadyVerified: true, error: 'This email is already verified. Please log in with your password.' },
        { status: 400 }
      );
    }

    if (!user.verificationCode) {
      return NextResponse.json({ success: false, error: INVALID_CODE }, { status: 400 });
    }

    if (user.verificationCode !== String(code).trim()) {
      // Brute-force protection: invalidate the code after too many wrong guesses
      user.codeAttempts = (user.codeAttempts || 0) + 1;
      if (user.codeAttempts >= MAX_CODE_ATTEMPTS) {
        user.verificationCode = undefined;
        user.verificationCodeExpires = undefined;
        user.codeAttempts = 0;
        await user.save();
        return NextResponse.json(
          { success: false, error: 'Too many incorrect attempts. Please request a new verification code.' },
          { status: 429 }
        );
      }
      await user.save();
      return NextResponse.json({ success: false, error: INVALID_CODE }, { status: 400 });
    }

    if (user.verificationCodeExpires && new Date() > new Date(user.verificationCodeExpires)) {
      return NextResponse.json(
        { success: false, error: 'Verification code has expired. Please request a new code.' },
        { status: 400 }
      );
    }

    if (!user.isActive) {
      return NextResponse.json(
        { success: false, error: 'Account is deactivated. Please contact HR.' },
        { status: 403 }
      );
    }

    // Mark as verified and clear codes
    user.isEmailVerified = true;
    user.verificationCode = undefined;
    user.verificationCodeExpires = undefined;
    user.codeAttempts = 0;
    await user.save();

    const payload = {
      userId: user._id.toString(),
      email: user.email,
      name: user.name,
      role: user.role,
      employeeId: user.employeeId,
      department: user.department,
      designation: user.designation,
    };
    await setSessionCookie(payload);

    return NextResponse.json({
      success: true,
      message: 'Email successfully verified! Welcome to Skyland.',
      user: { ...payload, id: user._id.toString(), _id: user._id.toString() },
    });
  } catch (error: unknown) {
    console.error('verify-email error', error);
    return NextResponse.json({ success: false, error: 'Error verifying email' }, { status: 500 });
  }
}
