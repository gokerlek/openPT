import { NextResponse } from 'next/server';
import { logoutPath } from '@/app/giris/login-screen';
import { localeFromRequest } from '@/i18n/locale';
import { clientLogout, originGuard } from '@/lib/client-auth-routes';
import { endHandoffs } from '@/lib/clients';
import { clearUserToken } from '@/lib/github/user-auth';
import { endSession, readClientSession } from '@/lib/session';
import { origin } from '@/lib/urls';

/**
 * Oturumu kapatır — yalnız istenen rolün: PT'nin çıkışı danışan oturumunu (aynı tarayıcıda
 * başka sekmede) kapatmaz, danışanınki de PT'ninkini. Danışan formu `rol=danisan` gönderir;
 * rol yoksa PT. POST: bir bağlantıya tıklanarak ya da önizlemeyle yanlışlıkla tetiklenmesin. Yalnız bu siteden
 * (Origin, yoksa Referer): başka bir site danışanı çıkaramasın (çıkış CSRF'si; danışan ancak yeni kare kodla
 * girebildiği için). Çıkış formları varsayılan referrer politikalı sayfalarda (`/me`, panel): gerçek Origin gönderir.
 *
 * Danışanın çıkışı bekleyen aktarım anahtarlarını da kapatır (`clientLogout`; yazılamazsa çıkış yine olur). Danışan
 * `/giris`'e döner (SPEC §5): sayfa "Çıkış yaptın" der ve tekrar girmek için antrenörden yeni kare kod gerektiğini
 * söyler. Kimlik adreste taşınır ki kodu elle girme bağlantısı danışanı tanısın. PT çıkışında GitHub kullanıcı
 * anahtarının çerezi de silinir.
 */
export async function POST(request: Request) {
  const blocked = originGuard(request.headers, origin(request), localeFromRequest(request));
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const form = await request.formData().catch(() => null);
  const role = form?.get('rol') === 'danisan' ? 'client' : 'pt';
  if (role === 'pt') {
    await endSession('pt');
    await clearUserToken();
    return NextResponse.redirect(new URL('/login', request.url), { status: 303 });
  }
  const session = await readClientSession();
  await clientLogout({ session, endHandoffs, endSession: () => endSession('client'), log: (message) => console.error(message) });
  return NextResponse.redirect(new URL(logoutPath(session?.clientId ?? null), request.url), { status: 303 });
}
