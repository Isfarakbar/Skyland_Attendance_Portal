import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { normalizeAvatar } from '@/lib/avatar';
import User from '@/models/User';

/** Profile photo as a real image so browsers can cache it, instead of base64 inside every list. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return new NextResponse(null, { status: 401 });
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return new NextResponse(null, { status: 404 });

  await connectToDatabase();
  const user = await User.findById(id).select('avatarUrl').lean();
  let url = user?.avatarUrl || '';
  if (!url) return new NextResponse(null, { status: 404 });
  if (!url.startsWith('data:')) return NextResponse.redirect(url);

  if (url.length > 40 * 1024) {
    try { url = await normalizeAvatar(url); } catch { /* serve original */ }
  }
  const m = url.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (!m) return new NextResponse(null, { status: 404 });
  return new NextResponse(Buffer.from(m[2], 'base64'), {
    headers: {
      'Content-Type': m[1],
      // The URL carries a version (?v=), so a changed photo gets a new address
      'Cache-Control': 'private, max-age=604800, immutable',
    },
  });
}
