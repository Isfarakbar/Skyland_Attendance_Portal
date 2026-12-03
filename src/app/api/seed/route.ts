import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { seedInitialData } from '@/lib/seed';

// Initialises default company settings. Developer-only, and POST-only so it can't be
// triggered by simply visiting a URL.
export async function POST() {
  try {
    const session = await getSession();
    if (!session || session.role !== 'developer') {
      return NextResponse.json({ success: false, error: 'Access Denied: Developer role required.' }, { status: 403 });
    }
    const res = await seedInitialData();
    return NextResponse.json({ success: true, ...res });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to seed database';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
