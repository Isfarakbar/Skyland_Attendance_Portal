import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import User from '@/models/User';
import { sendPasswordResetEmail } from '@/lib/email';
import { generateOtp } from '@/lib/auth';
import { getClientIp, rateLimitAll } from '@/lib/rateLimit';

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
      [`forgot:email:${normalizedEmail}`, 3, 15 * 60],
      [`forgot:ip:${getClientIp(req)}`, 10, 60 * 60],
    ]);
    if (blocked) return blocked;

    await connectToDatabase();

    const user = await User.findOne({ email: normalizedEmail });

    if (user && user.isActive) {
      const resetCode = generateOtp();
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

      user.resetPasswordCode = resetCode;
      user.resetPasswordExpires = expiresAt;
      user.codeAttempts = 0;
      await user.save();

      await sendPasswordResetEmail(user.email, user.name, resetCode);
    }

    // Always return success for security (prevents user enumeration)
    return NextResponse.json({
      success: true,
      message: 'If an account exists with that email, a 6-digit reset code has been sent.',
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error processing request';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
