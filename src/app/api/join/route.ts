import { NextResponse } from 'next/server';
import { localeFromRequest } from '@/i18n/locale';
import { joinRoute, postGuard } from '@/lib/client-auth-routes';
import { isKnownClient, redeemInvite } from '@/lib/clients';
import { createSession, readClientSession } from '@/lib/session';
import { origin } from '@/lib/urls';

/**
 * Kare kodla giriş (SPEC §5): davet kodunu kullanır ve imzalı, httpOnly oturum çerezi yazar (400 gün, kayan). Şifre
 * adımı yok: danışan ardından uygulamayı ana ekrana ekler (`/join`). Kod GET ile değil POST ile kullanılır (bağlantı
 * önizlemesi kodu harcamasın); yalnız bu siteden ve JSON'la. Tarayıcıda başka danışanın oturumu açıksa açık onay ister
 * (428). Kurallar `client-auth-routes.ts`'te.
 */
export async function POST(request: Request) {
  const locale = localeFromRequest(request);
  const blocked = postGuard(request.headers, origin(request), locale);
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const result = await joinRoute(
    {
      session: await readClientSession(),
      isKnownClient,
      redeem: redeemInvite,
      createSession,
      log: (message) => console.error(message),
      locale,
    },
    await request.json().catch(() => null),
  );
  return NextResponse.json(result.body, { status: result.status });
}
