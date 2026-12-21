import { NextResponse } from 'next/server';
import { serverInfo } from '@/lib/app-routes';
import { readAppConfig } from '@/lib/config';
import { signInAudiences } from '@/lib/env';
import { origin } from '@/lib/urls';

/** Uygulamanın girişten önce okuduğu herkese açık bilgi (SPEC §5): ad, renk, logo, açık giriş yöntemleri, API sürümü. */
export async function GET(request: Request) {
  return NextResponse.json(serverInfo(await readAppConfig(), signInAudiences(), origin(request)), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
