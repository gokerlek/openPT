import { NextResponse } from 'next/server';
import { closedSessionRoute } from '@/lib/client-auth-routes';
import { endSession, readClientSession, sessionClient } from '@/lib/session';

/**
 * Geçersiz danışan oturumunun çıkışı (SPEC §5): danışan ekranının kapısı (`currentClient`) oturumu kayıtla geçersiz
 * bulunca buraya yollar. Çerez yalnız kayıt gerçekten geçersizse silinir (başka site bu adrese gezdirerek geçerli
 * oturumu kapatamaz); sonra 303 ile kodu elle girme sayfasına. Kurallar `client-auth-routes.ts`'te (`closedSessionRoute`).
 */
export async function GET(request: Request) {
  const path = await closedSessionRoute({
    session: await readClientSession(),
    sessionValid: async (session) => (await sessionClient(session)) !== null,
    endSession: () => endSession('client'),
    log: (message) => console.error(message),
  });
  return NextResponse.redirect(new URL(path, request.url), { status: 303, headers: { 'Cache-Control': 'no-store' } });
}
