import type { MetadataRoute } from 'next';
import { DEFAULT_LOCALE, type Locale } from '../i18n/locale.ts';
import { shellMessages } from '../i18n/messages/shell/index.ts';
import { manifestIcons } from './brand-icon.ts';
import { isHandoffToken } from './handoff.ts';
import { CLIENT_ID_PATTERN } from './schemas/client.ts';

/**
 * Danışan uygulamasının manifest'i (`/manifest.webmanifest`, `app/manifest.webmanifest/route.ts`).
 *
 * iPhone'da ana ekrana eklenen uygulama Safari'nin çerezini görmez: oturum uygulamaya geçmez. Bu yüzden danışan
 * sayfaları manifest'i kimlikle bağlar (`?c=<kimlik>`) ve uygulama kimlikli girişle açılır (`/giris?c=…`; oturum varsa
 * oradan programa). Oturumu açık danışanın sayfaları bağlantıya tek kullanımlık aktarım anahtarını da koyar
 * (`&h=<anahtar>`, `session-core.ts` → `clientManifestLink`): uygulama ilk açılışta onunla oturum açar (`/giris`). Kimlik
 * zaten giriş adresinde duran gizli olmayan bir değer; manifest'e başka kişisel veri girmez. Tarayıcı manifest'i çerezsiz
 * alır: anahtarı manifest ucu üretmez, sayfanın verdiği bağlantıdan (biçimi süzülerek) açılış adresine koyar.
 *
 * Kimlik (`id: '/'`) hiç değişmez: değişirse telefonlardaki eski yüklemeler başka uygulama sayılır. PT paneli
 * ayrı manifest kullanır (`panel.webmanifest/route.ts`).
 */
export const CLIENT_MANIFEST_PATH = '/manifest.webmanifest';

/** Adresten gelen kimlik: yalnız geçerli biçimdeyse, değilse null (yok sayılır). */
export function clientIdParam(value: string | null | undefined): string | null {
  return typeof value === 'string' && CLIENT_ID_PATTERN.test(value) ? value : null;
}

/** Kimlik ve (biçimi geçerliyse) aktarım anahtarı: anahtar kimliksiz hiç taşınmaz. */
function params(clientId: string | null | undefined, handoff: string | null | undefined): string {
  const id = clientIdParam(clientId);
  if (!id) return '';
  return isHandoffToken(handoff) ? `?c=${id}&h=${handoff}` : `?c=${id}`;
}

/** Sayfanın `<link rel="manifest">` adresi; `handoff` yalnız oturumu açık danışanın kendi sayfasında verilir. */
export function clientManifestHref(clientId: string | null | undefined, handoff?: string | null): string {
  return `${CLIENT_MANIFEST_PATH}${params(clientId, handoff)}`;
}

/**
 * Danışanın giriş adresi (`/giris`): ana ekran uygulamasının açılış adresi ve başka tarayıcıda açılacak adres
 * (yükleme yardımcısı). Anahtar varsa o tarayıcı onunla oturum açar.
 */
export function clientStartPath(clientId: string, handoff?: string | null): string {
  return `/giris${params(clientId, handoff)}`;
}

/** Dil isteğin dili (`localeFromRequest`; tarayıcı manifest'i çerezsiz alır, pratikte `Accept-Language`). */
export function clientManifest({
  appName,
  clientId,
  handoff = null,
  locale = DEFAULT_LOCALE,
}: {
  appName: string;
  clientId: string | null;
  /** Bağlantıdaki aktarım anahtarı (`h`); biçimi geçersizse yok sayılır. */
  handoff?: string | null;
  locale?: Locale;
}): MetadataRoute.Manifest {
  const id = clientIdParam(clientId);
  return {
    id: '/',
    name: appName,
    short_name: appName,
    description: shellMessages(locale).appDescription(appName),
    lang: locale,
    start_url: id ? clientStartPath(id, handoff) : '/me',
    scope: '/',
    display: 'standalone',
    background_color: '#171717',
    theme_color: '#171717',
    icons: manifestIcons(),
  };
}
