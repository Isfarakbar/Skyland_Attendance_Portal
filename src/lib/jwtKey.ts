/**
 * Signing key for session JWTs. Shared by lib/auth.ts and proxy.ts.
 *
 * In production JWT_SECRET is mandatory: a hard-coded fallback would let anyone who
 * has seen the source code forge a session for any user (including the CEO).
 */
const DEV_ONLY_FALLBACK = 'skyland-local-development-only-secret';

let cachedKey: Uint8Array | null = null;

export function getJwtKey(): Uint8Array {
  if (cachedKey) return cachedKey;
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET environment variable is not set. Configure it in your deployment settings.');
    }
    cachedKey = new TextEncoder().encode(DEV_ONLY_FALLBACK);
    return cachedKey;
  }
  cachedKey = new TextEncoder().encode(secret);
  return cachedKey;
}
