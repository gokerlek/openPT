import * as v from 'valibot';
import { DEFAULT_LOCALE, type Locale } from '../i18n/locale.ts';
import { authMessages } from '../i18n/messages/auth/index.ts';
import { clientStartPath } from './client-manifest.ts';
import { INVITE_CODE_LENGTH, normalizeInviteCode } from './client-status.ts';
import type { consumeHandoff, redeemInvite } from './clients-core.ts';
import { describeError } from './github/errors.ts';
import type { Handoff } from './handoff.ts';
import { clientIdSchema } from './schemas/client.ts';
import type { ClientSession } from './session-core.ts';

/**
 * Danışan giriş uçlarının ince çekirdeği (SPEC §5): `/api/join` (kare kod), `/api/giris/aktarim` (ana ekran
 * uygulamasının aktarım anahtarı), `/api/giris/baglanti` (başka tarayıcıda açmanın anahtarı) ve çıkış. Şifre yok. Uçlar yalnız isteği okuyup buraya verir ve sonucu yanıta çevirir;
 * kararlar (tek tip yanıt, bilinmeyen kimliğin GitHub'a gitmemesi, oturumun taşıdığı alanlar, köken denetimi) burada
 * ve test edilir. Ne kod ne anahtar yanıta ya da günlüğe yazılır.
 */

export type RouteResult = { status: number; body: Record<string, unknown> };

type Log = (message: string) => void;
type CreateSession = (session: ClientSession) => Promise<void>;

function refererOrigin(referer: string | null): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/**
 * Yalnız bu siteden: köken başlığı yoksa Referer'ın kökeni; ikisi de yoksa ya da başka bir kökense 403.
 * Gövdesiz durum değiştiren istekler (DELETE) yalnız buna bakar.
 */
export function originGuard(headers: Headers, expectedOrigin: string, locale: Locale = DEFAULT_LOCALE): RouteResult | null {
  const source = headers.get('origin') ?? refererOrigin(headers.get('referer'));
  return source === expectedOrigin ? null : { status: 403, body: { error: authMessages(locale).routes.foreignOrigin } };
}

/**
 * Durum değiştiren danışan POST'ları yalnız bu siteden ve JSON'la (giriş CSRF'sine karşı; çerezin
 * SameSite=Lax'ı tek savunma kalmasın). Köken başlığı yoksa Referer'ın kökeni; ikisi de yoksa ya da
 * başka bir kökense 403. JSON değilse 415: `text/plain` form gönderimi de ayrıştırılmasın.
 */
export function postGuard(headers: Headers, expectedOrigin: string, locale: Locale = DEFAULT_LOCALE): RouteResult | null {
  const blocked = originGuard(headers, expectedOrigin, locale);
  if (blocked) return blocked;
  const type = headers.get('content-type')?.trim().toLowerCase() ?? '';
  if (type !== 'application/json' && !type.startsWith('application/json;')) {
    return { status: 415, body: { error: authMessages(locale).routes.jsonRequired } };
  }
  return null;
}

/* --- /api/join --- */

function joinReasons(locale: Locale): Record<string, string> {
  return authMessages(locale).routes.join;
}

const joinBody = v.object({ clientId: v.string(), code: v.string(), switch: v.optional(v.boolean()) });

/**
 * Kare kodla giriş. Oturum kayıttaki kuşakla açılır. Bilinmeyen kimlik ile davetsiz danışan aynı yanıtı alır.
 * Tarayıcıda başka bir danışanın oturumu açıksa kod denenmeden açık onay istenir (428, `confirm: 'switch'`): bir
 * davet bağlantısı telefondaki danışanı sorulmadan başka hesaba geçirmesin. Onayla (`switch: true`) gelen istek girer.
 */
export async function joinRoute(
  deps: {
    /** İsteğin danışan oturumu (yalnız imzayla okunmuş); yoksa null. */
    session?: ClientSession | null;
    isKnownClient(id: string): Promise<boolean>;
    redeem(id: string, code: string): ReturnType<typeof redeemInvite>;
    createSession: CreateSession;
    log: Log;
    /** Yanıt mesajlarının dili (`localeFromRequest`); yoksa Türkçe. */
    locale?: Locale;
  },
  input: unknown,
): Promise<RouteResult> {
  const locale = deps.locale ?? DEFAULT_LOCALE;
  const t = authMessages(locale).routes;
  const reasons = joinReasons(locale);
  const body = v.safeParse(joinBody, input);
  if (!body.success || !v.is(clientIdSchema, body.output.clientId)) return { status: 400, body: { error: reasons.none } };
  const code = normalizeInviteCode(body.output.code);
  if (!new RegExp(`^\\d{${INVITE_CODE_LENGTH}}$`).test(code)) {
    const message = t.codeLength(INVITE_CODE_LENGTH);
    return { status: 400, body: { error: message, fields: { code: message } } };
  }
  const { clientId } = body.output;
  if (deps.session && deps.session.clientId !== clientId && body.output.switch !== true) {
    return { status: 428, body: { error: t.switchConfirm, confirm: 'switch' } };
  }
  try {
    // Listede olmayan kimlik GitHub'a hiç gitmez; davetsiz danışanla aynı yanıtı alır.
    if (!(await deps.isKnownClient(clientId))) return { status: 410, body: { error: reasons.none } };
    const result = await deps.redeem(clientId, code);
    if (!result.ok) return { status: result.reason === 'invalid' ? 401 : 410, body: { error: reasons[result.reason] } };
    await deps.createSession({ role: 'client', clientId: result.client.id, accessVersion: result.client.access.version });
    return { status: 200, body: { ok: true } };
  } catch (error) {
    // GitHub'a ulaşılamadı ya da istek sınırı doldu: "kod yanlış" denmez. Kod günlüğe yazılmaz.
    deps.log(`[katil] ${clientId}: ${describeError(error)}`);
    return { status: 502, body: { error: t.unavailable } };
  }
}

/* --- /api/giris/aktarim --- */

const handoffBody = v.object({ clientId: v.string(), token: v.string() });

/**
 * Aktarım anahtarıyla giriş (SPEC §5): ana ekran uygulamasının ilk açılışında `/giris` sayfası adresteki anahtarı buraya
 * yollar. Tarayıcıda herhangi bir danışan oturumu zaten açıksa anahtar harcanmaz ve oturum değişmez: aynı danışansa
 * (Android'de uygulama tarayıcının çerezini paylaşır) gerek yok, başka danışansa bir bağlantıyla birini başka hesaba
 * geçirmek (giriş CSRF'si) olmasın. Değilse anahtar doğrulanır (biçim, imza, amaç, süre, kimlik; GitHub'a gitmeden), listede olmayan kimlik GitHub'a gitmez,
 * sonra anahtar tek kez kullanılır (kuşak kayıttakiyle aynı, danışan aktif; `consumeHandoff`) ve oturum anahtardaki
 * kuşakla açılır. Geçersiz, kullanılmış ya da kapatılmış anahtar aynı yanıtı alır: "antrenöründen yeni kare kod iste".
 * GitHub'a ulaşılamazsa 502 (anahtar harcanmamış kalır). Anahtar ne yanıta ne günlüğe yazılır.
 */
export async function handoffRoute(
  deps: {
    /** İsteğin danışan oturumu (yalnız imzayla okunmuş, herhangi bir danışanın); yoksa null. */
    session: ClientSession | null;
    readToken(token: string, clientId: string): Promise<Handoff | null>;
    isKnownClient(id: string): Promise<boolean>;
    consume(handoff: Handoff): ReturnType<typeof consumeHandoff>;
    createSession: CreateSession;
    log: Log;
    /** Yanıt mesajlarının dili (`localeFromRequest`); yoksa Türkçe. */
    locale?: Locale;
  },
  input: unknown,
): Promise<RouteResult> {
  const t = authMessages(deps.locale ?? DEFAULT_LOCALE).routes;
  const body = v.safeParse(handoffBody, input);
  if (!body.success || !v.is(clientIdSchema, body.output.clientId)) return { status: 400, body: { error: t.invalidRequest } };
  const { clientId, token } = body.output;
  if (deps.session) return { status: 200, body: { ok: true } };
  const gone = { status: 410, body: { error: t.handoffGone } };
  const handoff = await deps.readToken(token, clientId);
  if (!handoff) return gone;
  try {
    if (!(await deps.isKnownClient(clientId))) return gone;
    const result = await deps.consume(handoff);
    if (!result.ok) return gone;
    await deps.createSession({ role: 'client', clientId, accessVersion: handoff.accessVersion });
    // `fresh`: uç bir kezlik işaret çerezi yazar, ilk /me "<ad> olarak girdin. Sen değil misin?" der.
    return { status: 200, body: { ok: true, fresh: true } };
  } catch (error) {
    // GitHub'a ulaşılamadı: "yeni kare kod iste" denmez, danışan yeniden dener. Anahtar günlüğe yazılmaz.
    deps.log(`[aktarim] ${clientId}: ${describeError(error)}`);
    return { status: 502, body: { error: t.unavailable } };
  }
}

/* --- /api/giris/baglanti --- */

/**
 * "Safari'de / Chrome'da aç" düğmesinin anahtarı (SPEC §5): uygulama içi tarayıcıdan asıl tarayıcıya geçerken oturum
 * taşınsın diye, dokununca istenir; sayfanın HTML'inde, uzun basılıp kopyalanabilecek bir bağlantıda durmaz. Yalnız
 * oturumu açık danışana, oturumun kendi kimliğinde ve kuşağında, 15 dk geçerli (`mint`). Yanıt giriş yolunu taşır
 * (`/giris?c=<kimlik>&h=<anahtar>`); çağıran onu programla açar (`x-safari-`, `intent:`).
 */
export async function handoffLinkRoute(deps: {
  session: ClientSession | null;
  mint(session: ClientSession): Promise<string>;
  locale?: Locale;
}): Promise<RouteResult> {
  if (!deps.session) return { status: 401, body: { error: authMessages(deps.locale ?? DEFAULT_LOCALE).routes.signedOut } };
  const token = await deps.mint(deps.session);
  return { status: 200, body: { path: clientStartPath(deps.session.clientId, token) } };
}

/* --- geçersiz oturum (erişim kapandı) --- */

/**
 * Danışan ekranının kapısı oturumu kayıtla geçersiz bulunca (erişim kapatıldı, arşiv, silindi) buraya yollar
 * (`/api/auth/erisim-kapandi`, SPEC §5): çerez silinir ki eski kuşaktaki oturum her açılışta yeniden imzalanıp sonsuza
 * dek telefonda kalmasın (kayıt eski bir sürüme döndürülse yeniden açardı). Çerez yalnız kayıt gerçekten geçersizse
 * silinir: başka bir site bu adrese gezdirerek geçerli oturumu kapatamaz (GET). Kayıt okunamazsa (GitHub) silinmez,
 * programa dönülür (orada hata görünür). Dönen değer yönlendirme yolu.
 */
export async function closedSessionRoute(deps: {
  session: ClientSession | null;
  sessionValid(session: ClientSession): Promise<boolean>;
  endSession(): Promise<void>;
  log: Log;
}): Promise<string> {
  const { session } = deps;
  if (!session) return '/join?error=erisim';
  try {
    if (await deps.sessionValid(session)) return '/me';
  } catch (error) {
    deps.log(`[erisim] ${session.clientId}: kayıt okunamadı, çerez silinmedi: ${describeError(error)}`);
    return '/me';
  }
  await deps.endSession();
  return `/join?c=${encodeURIComponent(session.clientId)}&error=erisim`;
}

/* --- çıkış --- */

/**
 * Danışanın çıkışı (`/api/auth/logout`, SPEC §5): önce bekleyen aktarım anahtarları kapanır (`endHandoffs`: o andan önce
 * üretilmiş anahtar açmaz), sonra danışan çerezi silinir. Anahtarlar kapatılamazsa (GitHub) çıkış yine olur, sebep
 * günlüğe yazılır (anahtar değil). O durumda kalan pencere: çıkıştan önce üretilmiş, henüz kullanılmamış anahtar son
 * kullanmasına kadar (manifest'inki 7 gün, görünen bağlantınınki 15 dk) bir kez oturum açabilir.
 */
export async function clientLogout(deps: {
  session: ClientSession | null;
  endHandoffs(id: string): Promise<void>;
  endSession(): Promise<void>;
  log: Log;
}): Promise<void> {
  if (deps.session) {
    try {
      await deps.endHandoffs(deps.session.clientId);
    } catch (error) {
      deps.log(`[cikis] ${deps.session.clientId}: bekleyen aktarım anahtarları kapatılamadı: ${describeError(error)}`);
    }
  }
  await deps.endSession();
}
