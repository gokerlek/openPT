/**
 * `/giris` ekranının kararı (SPEC §5) — saf, testli (`login-screen.test.ts`). Şifre yok; sayfanın üç işi var:
 *
 * - Açık oturum doğrudan programa (`/me`): ana ekran uygulaması da buradan açılır. Oturum yalnız imzayla okunur;
 *   kaydın hâlâ geçerli olup olmadığına `/me` bakar, geçersizse nedeniyle `/join`'e gönderir (döngü yok). Eski
 *   yüklemelerin anahtarsız açılış adresi (`/giris?c=<kimlik>`) böylece çalışmaya devam eder.
 * - Oturum yoksa (ya da başka danışanınsa) adresteki aktarım anahtarı (`&h=`, imzası, amacı, süresi ve kimliği sayfada
 *   doğrulanmış) kullanılır: sayfa onu `/api/giris/aktarim`'a yollar, uç harcar ve oturum açar (`handoffRoute`).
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
  if (session && (session.clientId === clientId || !clientId || !handoff)) return { kind: 'me' };
  if (clientId && handoff) return { kind: 'handoff', clientId };
  return { kind: 'new-code', clientId, loggedOut: false };
}

/** Danışanın çıkıştan sonra gideceği adres: kimlik, kodu elle girme bağlantısı için. */
export function logoutPath(clientId: string | null): string {
  const params = new URLSearchParams();
  if (clientId) params.set('c', clientId);
  params.set('cikis', '1');
  return `/giris?${params.toString()}`;
}
