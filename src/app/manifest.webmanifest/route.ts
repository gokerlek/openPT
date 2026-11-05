import { localeFromRequest } from '@/i18n/locale';
import { clientIdParam, clientManifest } from '@/lib/client-manifest';
import { readAppConfig } from '@/lib/config';
import { isHandoffToken } from '@/lib/handoff';

/**
 * Danışan uygulamasının manifest'i, eskisiyle aynı adreste (`/manifest.webmanifest`). Next'in `app/manifest.ts`
 * dosya kuralı istek adresini okuyamadığı için route handler: danışan sayfaları `?c=<kimlik>` ile bağlar ve
 * uygulama kimlikli girişle açılır (`lib/client-manifest.ts`). Geçersiz kimlik yok sayılır. Kök düzen yalın
 * adresi bağlar; ikisi aynı adreste olamayacağı için `manifest.ts` yok.
 *
 * Oturumu açık danışanın sayfaları bağlantıya aktarım anahtarını da koyar (`&h=`): burada üretilmez ve doğrulanmaz
 * (tarayıcı manifest'i çerezsiz alır), biçimi süzülüp açılış adresine konur; `/giris` doğrular. Anahtarlı yanıt hiçbir
 * önbelleğe girmez (`no-store`).
 *
 * Marka ayarı değişince yeni kurulumlar güncel adı görür (istek anında okunur, önbellek yok). Dil isteğin dili:
 * tarayıcı manifest'i çerezsiz alır, pratikte `Accept-Language` (`id` ve `start_url` dile göre değişmez).
 */
export async function GET(request: Request) {
  const config = await readAppConfig();
  const params = new URL(request.url).searchParams;
  const clientId = clientIdParam(params.get('c'));
  const handoff = params.get('h');
  const manifest = clientManifest({ appName: config.appName, clientId, handoff, locale: localeFromRequest(request) });
  return new Response(JSON.stringify(manifest), {
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': clientId && isHandoffToken(handoff) ? 'private, no-store' : 'no-cache',
      Vary: 'Accept-Language, Cookie',
    },
  });
}
