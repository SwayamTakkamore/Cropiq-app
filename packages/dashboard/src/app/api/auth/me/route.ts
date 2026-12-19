import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';

export async function GET() {
  const account = await currentAccount();
  return NextResponse.json({ account });
}
