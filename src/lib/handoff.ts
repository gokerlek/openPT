import * as v from 'valibot';

/**
 * Aktarım anahtarı (SPEC §5): iPhone'da ana ekrana eklenen uygulama Safari'nin çerezini görmez; oturumu açık danışanın
 * sayfaları manifest'in açılış adresine (`/giris?c=<kimlik>&h=<anahtar>`) tek kullanımlık bir anahtar koyar, uygulama ilk
 * açılışta onunla oturum açar. Bu dosya saf kurallar: biçim ve tek kullanım. Anahtarı imzalayan ve doğrulayan
 * `session-core.ts` (`AUTH_SECRET`, amaç "handoff", 7 gün), kullanılmış sayan `clients-core.ts` (`consumeHandoff`).
 *
 * Tek kullanım sunucuda, danışan repo'sundaki `handoff.json`'da: kullanılmış anahtarların nonce özeti (SHA-256), son
 * kullanması ve kuşağı. Anahtar da nonce da hiçbir yere (dosya, önbellek, günlük) yazılmaz: nonce doğrulamadan hemen
 * sonra özete çevrilir (`readHandoffToken`). Liste sınırlıdır: süresi geçmiş ve eski kuşaktaki kayıtlar her yazmada budanır (o
 * anahtarlar zaten açmaz); yine de dolarsa yeni anahtar açmaz (kayıt atılıp eski anahtar yeniden açılamasın).
 *
 * Aynı dosya danışanın son çıkış anını da tutar (`notBefore`): o andan önce üretilmiş anahtar açmaz, çıkış ana ekran
 * uygulamasının henüz kullanılmamış anahtarını da kapatır. "Erişimi kapat" bunu kuşakla yapar.
 *
 * İki süre: manifest'in açılış adresindeki anahtar (kullanıcı görmez) 2 gün; "Safari'de / Chrome'da aç" düğmesinin
 * dokununca istediği anahtar 15 dk (`/api/giris/baglanti`; sayfanın HTML'inde durmaz).
 *
 * Manifest anahtarı yalnız ana ekran uygulaması tarayıcının çerezini paylaşmayan Apple WebKit tarayıcılarına üretilir
 * (`mintsHandoff`): iPhone, iPad (masaüstü kullanıcı aracısıyla), Mac Safari "Dock'a Ekle". Android ve masaüstü
 * Chrome/Edge'de uygulama çerezi paylaşır, anahtar gereksizdir; üretilmez ki adrese, sunucu günlüğüne ve (Android'de)
 * Google'ın WebAPK sunucusuna girmesin.
 */

/** Manifest anahtarı (ana ekran uygulamasının açılış adresi; görünmez). */
export const HANDOFF_TTL_DAYS = 2;
/** "Safari'de / Chrome'da aç"ın anahtarı (dokununca istenir; kopyalanan adreste yok). */
export const HANDOFF_LINK_TTL_MINUTES = 15;
export type HandoffUse = 'manifest' | 'link';

export function handoffSeconds(use: HandoffUse): number {
  return use === 'link' ? HANDOFF_LINK_TTL_MINUTES * 60 : HANDOFF_TTL_DAYS * 24 * 60 * 60;
}

/** `handoff.json`'daki canlı (süresi geçmemiş, güncel kuşakta) kayıtların üst sınırı. */
export const HANDOFF_MAX_USED = 50;
/** Rastgele 16 baytın base64url hâli (anahtarın içinde). */
export const HANDOFF_NONCE_PATTERN = /^[A-Za-z0-9_-]{22}$/;
/** Nonce'un SHA-256 özeti, base64url (dosyada ve önbellekte yalnız bu). */
const HANDOFF_DIGEST_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Adresten gelen anahtarın biçimi (JWT: üç base64url parça) ve uzunluk sınırı; doğrulama değil, süzgeç. */
const HANDOFF_TOKEN_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const HANDOFF_TOKEN_MAX_LENGTH = 512;

/** İmzası, amacı, süresi ve kimliği doğrulanmış anahtarın içi (`readHandoffToken`); nonce yerine özeti. */
export type Handoff = { clientId: string; accessVersion: number; digest: string; issuedAt: string; expiresAt: string };

/** Listeye yazılan kullanım: aktarım anahtarı ya da (`idToken`) uygulamadan girişin kimlik belirteci. */
export type Spendable = Handoff & { idToken?: true };

/**
 * Bu tarayıcıya manifest anahtarı gerekir mi: kullanıcı aracısında `AppleWebKit` ve `iPhone|iPad|iPod|Macintosh` var,
 * `Android`, `Chrome/` ve `Edg/` yok. iPadOS Safari masaüstü (Macintosh) aracısı gönderir, Mac Safari "Dock'a Ekle"
 * de çerezi paylaşmaz: ikisi de anahtar alır. iOS'taki Chrome/Firefox/Edge (`CriOS`, `FxiOS`, `EdgiOS`) WebKit'tir,
 * `Chrome/` içermez: anahtar alır. Masaüstü Chrome ve Edge (Mac'te de) almaz.
 */
export function mintsHandoff(userAgent: string | null | undefined): boolean {
  const ua = userAgent ?? '';
  if (/Android/i.test(ua) || ua.includes('Chrome/') || ua.includes('Edg/')) return false;
  return ua.includes('AppleWebKit') && /iPhone|iPad|iPod|Macintosh/.test(ua);
}

export function isHandoffToken(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length <= HANDOFF_TOKEN_MAX_LENGTH && HANDOFF_TOKEN_PATTERN.test(value);
}

/** `client-<id>/handoff.json`. */
export const handoffLogSchema = v.object({
  /** Danışanın son çıkışı: bundan önce üretilmiş anahtar açmaz. */
  notBefore: v.optional(v.pipe(v.string(), v.isoTimestamp())),
  used: v.array(
    v.object({
      digest: v.pipe(v.string(), v.regex(HANDOFF_DIGEST_PATTERN)),
      /** Anahtarın son kullanması: geçince kayıt budanır. */
      expiresAt: v.pipe(v.string(), v.isoTimestamp()),
      /** Anahtarın kuşağı: kayıttakinden eskiyse budanır ("Erişimi kapat"). */
      accessVersion: v.pipe(v.number(), v.integer(), v.minValue(1)),
      /** Kimlik belirteci kuşak taşımaz: kuşak artsa da son kullanmasına kadar listede kalır, yoksa yeniden açardı. */
      idToken: v.optional(v.literal(true)),
    }),
  ),
});
export type HandoffLog = v.InferOutput<typeof handoffLogSchema>;

/**
 * Dosya: yoksa boş liste (`sha` yok, ilk yazma oluşturur). Bozuksa null: üzerine boş liste yazılırsa kullanılmış
 * anahtarlar yeniden açardı; çağıran açmaz ve sebebi günlüğe yazar.
 */
export function parseHandoffLog(stored: { content: unknown; sha: string } | null): { log: HandoffLog; sha: string | undefined } | null {
  if (!stored) return { log: { used: [] }, sha: undefined };
  const parsed = v.safeParse(handoffLogSchema, stored.content);
  return parsed.success ? { log: parsed.output, sha: stored.sha } : null;
}

/** Kimlik belirtecinin anı sağlayıcının saatidir, saniyeye yuvarlanır: çıkıştan hemen sonraki giriş reddedilmesin. */
const ID_TOKEN_CLOCK_SKEW_MS = 10_000;

/**
 * Anahtarı listeyle reddetmenin sebebi ya da null: daha önce kullanıldı (`used`) ya da danışanın son çıkışından önce
 * üretildi (`signedOut`). Önbellekteki listeyle ön karar için de (GitHub'a gitmeden).
 */
export function handoffRejection(log: HandoffLog, handoff: Pick<Spendable, 'digest' | 'issuedAt' | 'idToken'>): 'used' | 'signedOut' | null {
  const issued = Date.parse(handoff.issuedAt) + (handoff.idToken ? ID_TOKEN_CLOCK_SKEW_MS : 0);
  if (log.notBefore && issued < Date.parse(log.notBefore)) return 'signedOut';
  return log.used.some((entry) => entry.digest === handoff.digest) ? 'used' : null;
}

/** Çıkış: bu andan önce üretilmiş anahtarlar açmaz. An yalnız ileri gider (eski sekmeden gelen çıkış geri almaz). */
export function signOutHandoffs(log: HandoffLog, at: Date): HandoffLog {
  if (log.notBefore && Date.parse(log.notBefore) >= at.getTime()) return log;
  return { ...log, notBefore: at.toISOString() };
}

/**
 * Anahtarı kullanılmış sayar: kullanılmışsa `used`, son çıkıştan önce üretildiyse `signedOut`; değilse süresi geçmiş ve
 * `currentVersion`'dan eski kuşaktaki kayıtlar budanır, liste yine doluysa `full`, değilse anahtarın eklendiği liste
 * (çıkış anı korunur; çağıran `sha` kilidiyle yazar).
 */
export function spendHandoff(
  log: HandoffLog,
  handoff: Spendable,
  currentVersion: number,
  now: Date,
): { ok: true; log: HandoffLog } | { ok: false; reason: 'used' | 'signedOut' | 'full' } {
  const rejected = handoffRejection(log, handoff);
  if (rejected) return { ok: false, reason: rejected };
  const live = log.used.filter((entry) => Date.parse(entry.expiresAt) > now.getTime() && (entry.idToken || entry.accessVersion >= currentVersion));
  if (live.length >= HANDOFF_MAX_USED) return { ok: false, reason: 'full' };
  const entry = { digest: handoff.digest, expiresAt: handoff.expiresAt, accessVersion: handoff.accessVersion, ...(handoff.idToken ? { idToken: handoff.idToken } : {}) };
  return { ok: true, log: { ...(log.notBefore ? { notBefore: log.notBefore } : {}), used: [...live, entry] } };
}
