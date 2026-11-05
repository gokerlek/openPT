import { NextResponse } from 'next/server';
import { localeFromRequest } from '@/i18n/locale';
import { handoffRoute, postGuard } from '@/lib/client-auth-routes';
import { consumeHandoff, isKnownClient } from '@/lib/clients';
import { createSession, readClientSession, readHandoffToken } from '@/lib/session';
import { origin } from '@/lib/urls';

/**
 * Aktarım anahtarıyla giriş (SPEC §5): iPhone'da ana ekran uygulaması Safari'nin çerezini görmez, ilk açılışta `/giris`
 * adresteki tek kullanımlık anahtarı buraya yollar. Anahtar GET ile değil POST ile kullanılır (bağlantı önizlemesi ve
 * JavaScript çalıştırmayan okuyucular harcayamasın); yalnız bu siteden ve JSON'la. Kurallar `client-auth-routes.ts`
 * (`handoffRoute`) ve `clients-core.ts`'te (`consumeHandoff`). Anahtar ne yanıta ne günlüğe yazılır.
 */
export async function POST(request: Request) {
  const locale = localeFromRequest(request);
  const blocked = postGuard(request.headers, origin(request), locale);
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const result = await handoffRoute(
    {
      session: await readClientSession(),
      readToken: readHandoffToken,
      isKnownClient,
      consume: consumeHandoff,
      createSession,
      log: (message) => console.error(message),
      locale,
    },
    await request.json().catch(() => null),
  );
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
}
