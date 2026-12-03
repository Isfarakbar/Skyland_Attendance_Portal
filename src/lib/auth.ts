import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { randomInt } from 'crypto';
import mongoose from 'mongoose';
import User, { UserRole } from '@/models/User';
import { connectToDatabase } from '@/lib/mongodb';

import { getJwtKey } from '@/lib/jwtKey';

export const COOKIE_NAME = 'skyland_token';
// 365 days persistent session so employees never have to log in daily after installing the app
export const SESSION_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

export interface TokenPayload {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  employeeId: string;
  department: string;
  designation: string;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(password, salt);
}

export async function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function signToken(payload: TokenPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('365d')
    .sign(getJwtKey());
}

export async function verifyToken(token: string): Promise<TokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtKey(), {
      algorithms: ['HS256'],
    });
    return payload as unknown as TokenPayload;
  } catch {
    return null;
  }
}

/** Max wrong attempts allowed against a single emailed 6-digit code before it is invalidated. */
export const MAX_CODE_ATTEMPTS = 5;

/** Cryptographically secure 6-digit one-time code. */
export function generateOtp(): string {
  return randomInt(100000, 1000000).toString();
}

/**
 * Returns the current session, re-validated against the database.
 * Sessions last 365 days, so the role/active flag baked into the JWT can be stale:
 * a deactivated user must lose access immediately and a demoted user must lose
 * their old privileges, so both are read fresh from the User document.
 *
 * Returns null for a missing/invalid token or a deleted/deactivated user. Database
 * errors are thrown (not turned into "logged out"), so callers answer 500 and the
 * client keeps the user signed in through a temporary outage.
 */
export async function getSession(): Promise<TokenPayload | null> {
  let payload: TokenPayload | null;
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(COOKIE_NAME)?.value;
    if (!token) return null;
    payload = await verifyToken(token);
  } catch {
    return null;
  }
  if (!payload?.userId || !mongoose.isValidObjectId(payload.userId)) return null;

  await connectToDatabase();
  const user = await User.findById(payload.userId)
    .select('role isActive email name employeeId department designation')
    .lean();
  if (!user || !user.isActive) return null;

  return {
    ...payload,
    role: user.role,
    email: user.email,
    name: user.name,
    employeeId: user.employeeId,
    department: user.department,
    designation: user.designation,
  };
}

export async function setSessionCookie(payload: TokenPayload): Promise<string> {
  const token = await signToken(payload);
  const cookieStore = await cookies();
  const expiresDate = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);

  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure:
      process.env.NODE_ENV === 'production' ||
      process.env.COOKIE_SECURE === 'true' ||
      process.env.VERCEL === '1',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
    expires: expiresDate,
  });
  return token;
}

export async function removeSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}
