import { createRemoteJWKSet } from 'jose';
import { NextResponse } from 'next/server';
import { localeFromRequest } from '@/i18n/locale';
import { appSignInRoute } from '@/lib/app-routes';
import { postGuard } from '@/lib/client-auth-routes';
import { signInClient } from '@/lib/clients';
import { signInAudiences } from '@/lib/env';
import { enabledProviders, idTokenVerifier, PROVIDERS } from '@/lib/id-token';
import { createSession } from '@/lib/session';
import { origin } from '@/lib/urls';

/** Sağlayıcıların açık anahtarları: süreç başına bir kez indirilir, `jose` tazeler. */
const keys = {
  google: createRemoteJWKSet(new URL(PROVIDERS.google.jwks)),
  apple: createRemoteJWKSet(new URL(PROVIDERS.apple.jwks)),
};

/**
 * Apple uygulamalarından Google ya da Apple hesabıyla giriş (SPEC §5). Köken denetimi web'dekinin aynısıdır, uygulamaya
 * istisna yok: uygulama kendi sunucusunun adresini `Origin` olarak yollar, tarayıcıdaki başka bir site yollayamaz.
 * Kurallar `app-routes.ts`, `id-token.ts` ve `clients-core.ts`'te (`signInClient`).
 */
export async function POST(request: Request) {
  const locale = localeFromRequest(request);
  const blocked = postGuard(request.headers, origin(request), locale);
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const audiences = signInAudiences();
  const result = await appSignInRoute(
    {
      providers: enabledProviders(audiences),
      verify: idTokenVerifier({ audiences, keys, now: () => new Date() }),
      signIn: signInClient,
      createSession,
      log: (message) => console.error(message),
      locale,
    },
    await request.json().catch(() => null),
  );
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
}
