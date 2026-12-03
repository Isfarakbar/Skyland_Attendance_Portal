import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import RateLimit from '@/models/RateLimit';

export function getClientIp(req: NextRequest): string {
  // Vercel sets x-real-ip to the connecting client; prefer it over the client-supplied
  // x-forwarded-for chain, which is easier to spoof on other hosts.
  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'unknown';
}

/**
 * Fixed-window rate limiter stored in MongoDB, so limits hold across all serverless
 * instances. Returns null when allowed, or a 429 response when the limit is exceeded.
 */
export async function rateLimit(key: string, limit: number, windowSeconds: number): Promise<NextResponse | null> {
  await connectToDatabase();
  const now = new Date();

  // TTL cleanup runs about once a minute, so clear an expired window ourselves first
  await RateLimit.deleteOne({ key, expiresAt: { $lte: now } });

  let doc;
  try {
    doc = await RateLimit.findOneAndUpdate(
      { key },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + windowSeconds * 1000) } },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (err: unknown) {
    if ((err as { code?: number })?.code !== 11000) throw err;
    // Two concurrent first requests raced on the upsert; the document now exists
    doc = await RateLimit.findOneAndUpdate({ key }, { $inc: { count: 1 } }, { returnDocument: 'after' });
  }

  if (doc && doc.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((doc.expiresAt.getTime() - now.getTime()) / 1000));
    const minutes = Math.ceil(retryAfter / 60);
    return NextResponse.json(
      { success: false, error: `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } }
    );
  }
  return null;
}

/** Read-only check: returns a 429 response if `key` has already reached `limit`, else null. */
export async function checkLimit(key: string, limit: number): Promise<NextResponse | null> {
  await connectToDatabase();
  const now = new Date();
  const doc = await RateLimit.findOne({ key, expiresAt: { $gt: now } }).lean();
  if (doc && doc.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((new Date(doc.expiresAt).getTime() - now.getTime()) / 1000));
    const minutes = Math.ceil(retryAfter / 60);
    return NextResponse.json(
      { success: false, error: `Too many failed attempts. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } }
    );
  }
  return null;
}

/** Records one event (e.g. a failed login) against `key` without checking the limit. */
export async function recordHit(key: string, windowSeconds: number): Promise<void> {
  await rateLimit(key, Number.MAX_SAFE_INTEGER, windowSeconds);
}

/** Runs several limits; returns the first 429 response, or null if all pass. */
export async function rateLimitAll(checks: Array<[key: string, limit: number, windowSeconds: number]>) {
  for (const [key, limit, windowSeconds] of checks) {
    const blocked = await rateLimit(key, limit, windowSeconds);
    if (blocked) return blocked;
  }
  return null;
}
