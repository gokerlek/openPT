import { NextResponse, type NextRequest } from 'next/server';
import { localeFromRequest } from './i18n/locale';
import { shellMessages } from './i18n/messages/shell';
import { environmentStatus } from './lib/installation/readiness';
import { refreshClientSession, refreshesClientSession, securityHeaders } from './lib/session-token';
import { PATH_HEADER } from '@/lib/navigation';

/**
 * PT sayfalarına istenen yolu iletir: oturum yoksa `requirePt` girişe `?next=` ile yollar ve
 * girişten sonra oraya dönülür (`src/lib/navigation.ts`, `safeReturnPath`). Kimlik denetimi
 * burada değil, sayfalarda (`src/lib/guards.ts`).
 *
 * Danışan sayfalarına gerçek gezinmede (GET, `Sec-Fetch-Mode: navigate`, ön yükleme değil) kayan oturumu yeniler
 * (`refreshClientSession`, SPEC §5): Server Component çerez yazamaz, proxy yazar. Yalnız imza, amaç ve yaş denetlenir
 * (GitHub'a gidilmez); yetki yine sayfalarda, kayıtla. Yenileme düşerse sayfa yine açılır. Güvenlik başlıkları (`securityHeaders`): `/giris` Referer göndermez.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (environmentStatus(process.env) !== 'ready' && !path.startsWith('/install') && !path.startsWith('/api/install')) {
    if (path.startsWith('/api/')) {
      return NextResponse.json({ error: shellMessages(localeFromRequest(request)).setupRequired }, { status: 503 });
    }
    return NextResponse.redirect(new URL('/install', request.url));
  }
  const headers = new Headers(request.headers);
  headers.set(PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  const response = NextResponse.next({ request: { headers } });
  for (const [name, value] of Object.entries(securityHeaders(path))) response.headers.set(name, value);
  const secret = process.env.AUTH_SECRET;
  const navigation = {
    method: request.method,
    path,
    fetchMode: request.headers.get('sec-fetch-mode'),
    prefetch: request.headers.has('next-router-prefetch'),
  };
  if (secret && refreshesClientSession(navigation)) {
    await refreshClientSession({
      cookies: {
        get: (name) => request.cookies.get(name)?.value,
        set: (name, value, options) => {
          response.cookies.set(name, value, options);
        },
      },
      env: { secret, secureCookies: process.env.NODE_ENV === 'production' },
      now: () => new Date(),
    }).catch(() => false);
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|svg|woff2)$).*)'],
};
