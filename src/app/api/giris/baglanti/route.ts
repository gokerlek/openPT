import { NextResponse } from 'next/server';
import { localeFromRequest } from '@/i18n/locale';
import { handoffLinkRoute, postGuard } from '@/lib/client-auth-routes';
import { createHandoffToken, readClientSession } from '@/lib/session';
import { origin } from '@/lib/urls';

/**
 * "Safari'de / Chrome'da aç" düğmesinin anahtarı (SPEC §5): dokununca istenir, 15 dk geçerli, tek kullanımlık. Yalnız
 * bu siteden ve JSON'la (başka site anahtar isteyemez; isteyebilse de yanıtı okuyamaz). Yanıt önbelleğe girmez. Kurallar
 * `client-auth-routes.ts`'te (`handoffLinkRoute`). Anahtar günlüğe yazılmaz.
 */
export async function POST(request: Request) {
  const locale = localeFromRequest(request);
  const blocked = postGuard(request.headers, origin(request), locale);
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const result = await handoffLinkRoute({
    session: await readClientSession(),
    mint: (session) => createHandoffToken(session, 'link'),
    locale,
  });
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
}
