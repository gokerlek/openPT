/**
 * `/giris` ekranının kararı (SPEC §5) — saf, testli (`login-screen.test.ts`). Şifre yok; sayfanın üç işi var:
 *
 * - Açık oturum (hangi danışanın olursa olsun) doğrudan programa (`/me`): ana ekran uygulaması da buradan açılır.
 *   Anahtar varken de: bir bağlantı tarayıcıdaki danışanı başka hesaba geçiremez (giriş CSRF'si). Oturum yalnız imzayla
 *   okunur; kaydın hâlâ geçerli olup olmadığına `/me` bakar, geçersizse nedeniyle `/join`'e gönderir (döngü yok). Eski
 *   yüklemelerin anahtarsız açılış adresi (`/giris?c=<kimlik>`) böylece çalışmaya devam eder.
 * - Hiç oturum yoksa adresteki aktarım anahtarı (`&h=`, imzası, amacı, süresi ve kimliği sayfada doğrulanmış)
 *   kullanılır: sayfa onu POST'la `/api/giris/aktarim`'a yollar, uç harcar ve oturum açar (`handoffRoute`). Sayfanın GET'i
 *   anahtarı hiç harcamaz; ana ekran uygulamasında yollama kendiliğinden, tarayıcı sekmesinde "Devam"la (`handoffStart`).
 * - Kimse girişli değilse ve anahtar yoksa ya da geçersizse: "antrenöründen yeni kare kod iste", kodu elle girme
 *   bağlantısıyla (`/join?c=`). Çıkıştan hemen sonra (`?cikis=1`) ne programa geçilir ne anahtar kullanılır.
 */

export type LoginScreen =
  | { kind: 'me' }
  /** Anahtar geçerli görünüyor: istemci ucu çağırır, tek kullanım ve kuşak orada denetlenir. */
  | { kind: 'handoff'; clientId: string }
  | { kind: 'new-code'; clientId: string | null; loggedOut: boolean };

export function loginScreen({
  clientId,
  session,
  handoff,
  loggedOut,
}: {
  /** Adresteki (biçimi doğrulanmış) kimlik. */
  clientId: string | null;
  /** İmzası geçerli danışan oturumu (kayıt okunmadan). */
  session: { clientId: string } | null;
  /** Adresteki anahtar bu kimlik için imzası, amacı ve süresiyle geçerli mi. */
  handoff: boolean;
  loggedOut: boolean;
}): LoginScreen {
  if (loggedOut) return { kind: 'new-code', clientId, loggedOut: true };
  if (session) return { kind: 'me' };
  if (clientId && handoff) return { kind: 'handoff', clientId };
  return { kind: 'new-code', clientId, loggedOut: false };
}

/**
 * Anahtarın nasıl yollanacağı: ana ekran uygulaması olarak açıksa (`display-mode: standalone`, iOS `navigator.standalone`)
 * kendiliğinden, uygulama danışana sormadan girsin; sıradan tarayıcı sekmesinde kısa bir açıklama ve "Devam" düğmesiyle:
 * başka birinin gönderdiği bağlantı danışana sorulmadan oturum açmasın.
 */
export function handoffStart({ standalone }: { standalone: boolean }): 'auto' | 'confirm' {
  return standalone ? 'auto' : 'confirm';
}

/**
 * Aktarımla girişten sonraki ilk `/me`'nin bir kezlik işareti (değeri "1"; anahtar ya da yetki değil): `/api/giris/aktarim`
 * yazar, Bugün sayfası okur, istemci siler (`signed-in-banner.tsx`). httpOnly değil, 10 dk.
 */
export const FRESH_SIGN_IN_COOKIE = 'pc_yeni_giris';
export const FRESH_SIGN_IN_SECONDS = 10 * 60;

/**
 * Aktarımla girişten sonraki ilk `/me`'nin "<ad> olarak girdin. Sen değil misin? Çıkış yap" satırı: yalnız bir kezlik
 * işaret çerezi (`FRESH_SIGN_IN_COOKIE`, değeri "1"; anahtar değil) varsa, adın ilk sözcüğü. Yoksa null.
 */
export function freshSignInName(flag: string | undefined, name: string): string | null {
  if (flag !== '1') return null;
  return name.trim().split(/\s+/)[0] || null;
}

/** Danışanın çıkıştan sonra gideceği adres: kimlik, kodu elle girme bağlantısı için. */
export function logoutPath(clientId: string | null): string {
  const params = new URLSearchParams();
  if (clientId) params.set('c', clientId);
  params.set('cikis', '1');
  return `/giris?${params.toString()}`;
}
