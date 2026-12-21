import { NextResponse } from 'next/server';
import { localeFromRequest } from '@/i18n/locale';
import { appSessionRoute } from '@/lib/app-routes';
import { endSession, readClientSession, refreshClientSession, sessionClient } from '@/lib/session';

/** Apple uygulamasında kim girişli; kayan oturumu da yeniler (SPEC §5). Kurallar `app-routes.ts`'te. */
export async function GET(request: Request) {
  const result = await appSessionRoute({
    session: await readClientSession(),
    client: sessionClient,
    refresh: refreshClientSession,
    endSession: () => endSession('client'),
    log: (message) => console.error(message),
    locale: localeFromRequest(request),
  });
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
}
