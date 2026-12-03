import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import User from '@/models/User';
import { sendVerificationEmail } from '@/lib/email';
import { generateOtp } from '@/lib/auth';
import { getClientIp, rateLimitAll } from '@/lib/rateLimit';

const GENERIC_OK = 'If this email belongs to an unverified account, a fresh 6-digit code has been sent.';

export async function POST(req: NextRequest) {
  try {
    const { email } = await req.json().catch(() => ({}));

    if (!email) {
      return NextResponse.json(
        { success: false, error: 'Email address is required' },
        { status: 400 }
      );
    }

    const normalizedEmail = String(email).toLowerCase().trim();

    const blocked = await rateLimitAll([
      [`resend:email:${normalizedEmail}`, 3, 15 * 60],
      [`resend:ip:${getClientIp(req)}`, 10, 60 * 60],
    ]);
    if (blocked) return blocked;

    await connectToDatabase();
    const user = await User.findOne({ email: normalizedEmail });

    // Only unverified, active accounts get a code; the response is identical either way
    if (user && !user.isEmailVerified && user.isActive) {
      user.verificationCode = generateOtp();
      user.verificationCodeExpires = new Date(Date.now() + 15 * 60 * 1000);
      user.codeAttempts = 0;
      await user.save();
      await sendVerificationEmail(user.email, user.name, user.verificationCode);
    }

    return NextResponse.json({ success: true, message: GENERIC_OK });
  } catch (error: unknown) {
    console.error('resend-code error', error);
    return NextResponse.json({ success: false, error: 'Error resending verification code' }, { status: 500 });
  }
}
