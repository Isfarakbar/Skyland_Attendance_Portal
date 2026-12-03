import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import User from '@/models/User';
import { hashPassword, MAX_CODE_ATTEMPTS } from '@/lib/auth';
import { getClientIp, rateLimit } from '@/lib/rateLimit';

export async function POST(req: NextRequest) {
  try {
    const { email, code, newPassword } = await req.json().catch(() => ({}));

    if (!email || !code || !newPassword) {
      return NextResponse.json(
        { success: false, error: 'Email, security code, and new password are required' },
        { status: 400 }
      );
    }

    if (newPassword.length < 6) {
      return NextResponse.json(
        { success: false, error: 'Password must be at least 6 characters' },
        { status: 400 }
      );
    }

    const blocked = await rateLimit(`reset:ip:${getClientIp(req)}`, 30, 15 * 60);
    if (blocked) return blocked;

    await connectToDatabase();

    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    // One generic answer for unknown, deactivated or code-less accounts (no account discovery)
    if (!user || !user.isActive || !user.resetPasswordCode) {
      return NextResponse.json(
        { success: false, error: 'Invalid or expired reset code. Please request a new code.' },
        { status: 400 }
      );
    }

    if (user.resetPasswordCode !== String(code).trim()) {
      // Brute-force protection: invalidate the code after too many wrong guesses
      user.codeAttempts = (user.codeAttempts || 0) + 1;
      if (user.codeAttempts >= MAX_CODE_ATTEMPTS) {
        user.resetPasswordCode = undefined;
        user.resetPasswordExpires = undefined;
        user.codeAttempts = 0;
        await user.save();
        return NextResponse.json(
          { success: false, error: 'Too many incorrect attempts. Please request a new reset code.' },
          { status: 429 }
        );
      }
      await user.save();
      return NextResponse.json(
        { success: false, error: 'Invalid security code. Please check your email.' },
        { status: 400 }
      );
    }

    if (user.resetPasswordExpires && new Date() > new Date(user.resetPasswordExpires)) {
      return NextResponse.json(
        { success: false, error: 'Reset code has expired. Please request a new code.' },
        { status: 400 }
      );
    }

    // Hash and update password
    const hashedPassword = await hashPassword(newPassword);
    user.password = hashedPassword;
    user.resetPasswordCode = undefined;
    user.resetPasswordExpires = undefined;
    user.codeAttempts = 0;
    await user.save();

    return NextResponse.json({
      success: true,
      message: 'Your password has been reset successfully! You can now log in.',
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error resetting password';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
