import { jwtVerify, SignJWT } from 'jose';

/**
 * İmzalı çerezler ve anahtarlar (JWT, HS256, anahtar `AUTH_SECRET`) ve danışan oturumunun kayan yenilenmesi (SPEC §5) —
 * bağımlılıksız çekirdek: proxy her istekte bunu yükler, sözlük ya da GitHub katmanı çekmez (`i18n/audit/bundle.test.ts`).
 * Oturumların geri kalanı (okuma, PT, giriş kodu, aktarım anahtarı) `session-core.ts`'te; oradan da dışa verilir.
 */

/**
 * PT ve danışan AYRI çerezde: aynı tarayıcıda (ör. PT bir sekmede danışan olarak denerken)
 * biri ötekinin oturumunu ezmez. PT'nin çerez adı eskisiyle aynı, açık oturumlar düşmesin.
 */
export const PT_COOKIE = 'pc_oturum';
export const CLIENT_COOKIE = 'pc_danisan';
export const OTP_COOKIE = 'pc_kod';
/** PT oturumu: sabit 30 gün, kaymaz. */
export const SESSION_DAYS = 30;
/**
 * Danışan oturumu: tarayıcıların çerez üst sınırı (400 gün). Kayar: danışan uygulamayı açtıkça imzalı oturum ve çerez
 * yeniden yazılır (`refreshClientSession`), yani yalnız 400 gün hiç açılmayan telefonda kendiliğinden biter.
 */
export const CLIENT_SESSION_DAYS = 400;
/** Danışan oturumu bundan eskiyse yenilenir: günde en çok bir kez yazılır. */
export const CLIENT_REFRESH_SECONDS = 24 * 60 * 60;

export type CookieOptions = { httpOnly: true; sameSite: 'lax'; secure: boolean; path: '/'; maxAge: number };

/** İsteğin çerezleri (Next: `cookies()`; proxy'de istek ve yanıt). */
export type CookieJar = {
  get(name: string): string | undefined;
  set(name: string, value: string, options: CookieOptions): void;
  delete(name: string): void;
};

export type ClientSession = {
  role: 'client';
  clientId: string;
  /**
   * Danışan kaydındaki `access.version` ile eşleşmezse oturum geçersizdir (PT erişimi
   * kapattı); bu kontrol kaydı okuyan `sessionClient` içinde yapılır.
   */
  accessVersion: number;
};

/** İmza ve doğrulama yalnız sırrı ve saati ister (proxy'de ortamın geri kalanı yok). */
export type TokenClock = { env: { secret: string }; now(): Date };

function signingKey(env: { secret: string }): Uint8Array {
  return new TextEncoder().encode(env.secret);
}

/** Yükü `seconds` geçerli imzalar (`iat` şimdi, `exp` sonu). */
export async function signToken(store: TokenClock, payload: Record<string, unknown>, seconds: number): Promise<string> {
  const issuedAt = Math.floor(store.now().getTime() / 1000);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + seconds)
    .sign(signingKey(store.env));
}

/** İmzası ve süresi geçerliyse yük, değilse null (hiç fırlatmaz). */
export async function verifyToken<T>(store: TokenClock, token: string): Promise<T | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey(store.env), { currentDate: store.now(), algorithms: ['HS256'] });
    return payload as T;
  } catch {
    return null;
  }
}

export function cookieOptions(env: { secureCookies: boolean }, seconds: number): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure: env.secureCookies, path: '/', maxAge: seconds };
}

/** Rolün oturum süresi (sn): PT 30 gün, danışan 400 gün. */
export function sessionSeconds(role: 'pt' | 'client'): number {
  return (role === 'pt' ? SESSION_DAYS : CLIENT_SESSION_DAYS) * 24 * 60 * 60;
}

/**
 * İmzası doğrulanmış yükten danışan oturumu: yalnız oturumun alanları alınır, fazlası atılır (eski çerezlerdeki kare
 * kod anı `joinedAt` da: şifreyle birlikte kalktı).
 */
export function clientSessionOf(payload: Record<string, unknown> | null): ClientSession | null {
  if (payload?.role !== 'client' || typeof payload.clientId !== 'string' || typeof payload.accessVersion !== 'number') return null;
  return { role: 'client', clientId: payload.clientId, accessVersion: payload.accessVersion };
}

/**
 * Kayan oturumun yenilendiği istekler: yalnız danışan sayfalarının GET'i (`/me` ve altı; sayfa ve RSC istekleri). Oturum
 * yazan ya da silen uçlar (`/api/join`, `/api/auth/logout`, `/giris`'in aktarımı) dışarıda: proxy'nin yazdığı çerez aynı
 * yanıtta onların yazdığıyla çakışmasın (eski oturum yeniden yazılıp çıkışı ya da yeni kuşağı ezmesin).
 */
export function refreshesClientSession(method: string, path: string): boolean {
  return method === 'GET' && (path === '/me' || path.startsWith('/me/'));
}

/**
 * Proxy'nin yanıta eklediği güvenlik başlıkları. `/giris`'in adresi aktarım anahtarı taşıyabilir: sayfa hiçbir isteğe
 * `Referer` göndermez (metadata'daki `referrer` akışta geç gelebilir, başlık ilk bayttan geçerli).
 */
export function securityHeaders(path: string): Record<string, string> {
  return path === '/giris' ? { 'Referrer-Policy': 'no-referrer' } : {};
}

/** Proxy'nin isteği ve yanıtı: çerez istekten okunur, yanıta yazılır. */
export type RefreshStore = {
  cookies: Pick<CookieJar, 'get' | 'set'>;
  env: { secret: string; secureCookies: boolean };
  now(): Date;
};

/**
 * Kayan danışan oturumu (SPEC §5): danışan çerezindeki imzalı oturum bir günden eskiyse aynı kimlik ve AYNI kuşakla
 * yeniden imzalanır, çerez 400 günle yeniden yazılır. Yalnız imzası, süresi, rolü ve alanları geçerli danışan oturumu
 * yenilenir; PT çerezine ve eski düzenin PT çerezindeki danışan yüküne dokunulmaz. Kayıt burada okunmaz (proxy her
 * istekte çalışır, GitHub'a gitmez): erişimin hâlâ açık olup olmadığına her danışan ekranı kaydı okurken bakar
 * (`sessionClient`). Kuşak değişmediği için erişimi kapatılmış oturum yenilense de açmaz. Yazıldıysa true.
 */
export async function refreshClientSession(store: RefreshStore): Promise<boolean> {
  const token = store.cookies.get(CLIENT_COOKIE);
  if (!token) return false;
  const payload = await verifyToken<Record<string, unknown>>(store, token);
  const session = clientSessionOf(payload);
  if (!payload || !session) return false;
  const age = Math.floor(store.now().getTime() / 1000) - (typeof payload.iat === 'number' ? payload.iat : 0);
  if (age < CLIENT_REFRESH_SECONDS) return false;
  const seconds = sessionSeconds('client');
  store.cookies.set(CLIENT_COOKIE, await signToken(store, { ...session }, seconds), cookieOptions(store.env, seconds));
  return true;
}
