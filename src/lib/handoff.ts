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
 */

export const HANDOFF_TTL_DAYS = 7;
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
export type Handoff = { clientId: string; accessVersion: number; digest: string; expiresAt: string };

export function isHandoffToken(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length <= HANDOFF_TOKEN_MAX_LENGTH && HANDOFF_TOKEN_PATTERN.test(value);
}

/** `client-<id>/handoff.json`. */
export const handoffLogSchema = v.object({
  used: v.array(
    v.object({
      digest: v.pipe(v.string(), v.regex(HANDOFF_DIGEST_PATTERN)),
      /** Anahtarın son kullanması: geçince kayıt budanır. */
      expiresAt: v.pipe(v.string(), v.isoTimestamp()),
      /** Anahtarın kuşağı: kayıttakinden eskiyse budanır ("Erişimi kapat"). */
      accessVersion: v.pipe(v.number(), v.integer(), v.minValue(1)),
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

/** Önbellekteki listeyle ön karar: bu anahtar (nonce özeti) daha önce kullanılmış mı. */
export function handoffUsed(log: HandoffLog, digest: string): boolean {
  return log.used.some((entry) => entry.digest === digest);
}

/**
 * Anahtarı kullanılmış sayar: listede varsa `used`; yoksa süresi geçmiş ve `currentVersion`'dan eski kuşaktaki kayıtlar
 * budanır, liste yine doluysa `full`, değilse anahtarın eklendiği liste (çağıran `sha` kilidiyle yazar).
 */
export function spendHandoff(
  log: HandoffLog,
  handoff: Handoff,
  currentVersion: number,
  now: Date,
): { ok: true; log: HandoffLog } | { ok: false; reason: 'used' | 'full' } {
  if (handoffUsed(log, handoff.digest)) return { ok: false, reason: 'used' };
  const live = log.used.filter((entry) => Date.parse(entry.expiresAt) > now.getTime() && entry.accessVersion >= currentVersion);
  if (live.length >= HANDOFF_MAX_USED) return { ok: false, reason: 'full' };
  return { ok: true, log: { used: [...live, { digest: handoff.digest, expiresAt: handoff.expiresAt, accessVersion: handoff.accessVersion }] } };
}
