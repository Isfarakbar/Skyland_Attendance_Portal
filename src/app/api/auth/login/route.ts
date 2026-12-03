import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import User from '@/models/User';
import { comparePassword, setSessionCookie, generateOtp } from '@/lib/auth';
import { sendVerificationEmail } from '@/lib/email';
import { getClientIp, rateLimit, checkLimit, recordHit } from '@/lib/rateLimit';

const FAILED_LOGIN_LIMIT = 10;
const FAILED_LOGIN_WINDOW_SECONDS = 15 * 60;

export async function POST(req: NextRequest) {
  try {
    const { email, password } = await req.json().catch(() => ({}));

    if (!email || !password) {
      return NextResponse.json(
        { success: false, error: 'Email and password are required' },
        { status: 400 }
      );
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    // Per-IP cap on all attempts; per-account cap on *failed* attempts only, so a
    // stranger can't lock someone out just by trying their email.
    const failKey = `login-fail:email:${normalizedEmail}`;
    const blocked =
      (await rateLimit(`login:ip:${getClientIp(req)}`, 30, 15 * 60)) ||
      (await checkLimit(failKey, FAILED_LOGIN_LIMIT));
    if (blocked) return blocked;

    await connectToDatabase();

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      await recordHit(failKey, FAILED_LOGIN_WINDOW_SECONDS);
      return NextResponse.json(
        { success: false, error: 'Invalid email or password' },
        { status: 401 }
      );
    }

    const isMatch = await comparePassword(password, user.password);
    if (!isMatch) {
      await recordHit(failKey, FAILED_LOGIN_WINDOW_SECONDS);
      return NextResponse.json(
        { success: false, error: 'Invalid email or password' },
        { status: 401 }
      );
    }

    // Checked only after the password so the endpoint doesn't reveal which emails exist
    if (!user.isActive) {
      return NextResponse.json(
        { success: false, error: 'Account is deactivated. Please contact HR.' },
        { status: 403 }
      );
    }

    // Check if email is verified
    if (user.isEmailVerified === false) {
      // Generate and send a fresh OTP
      const verificationOtp = generateOtp();
      user.verificationCode = verificationOtp;
      user.verificationCodeExpires = new Date(Date.now() + 15 * 60 * 1000);
      user.codeAttempts = 0;
      await user.save();

      await sendVerificationEmail(user.email, user.name, verificationOtp);

      return NextResponse.json(
        {
          success: false,
          requiresVerification: true,
          email: user.email,
          error: 'Please verify your email address before logging in. We have sent a new 6-digit code to your inbox.',
        },
        { status: 403 }
      );
    }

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
      user: {
        id: user._id.toString(),
        _id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        employeeId: user.employeeId,
        department: user.department,
        designation: user.designation,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Server error during login';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
