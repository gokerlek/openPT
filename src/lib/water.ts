import { DEFAULT_LOCALE, type Locale } from '../i18n/locale.ts';
import { clientHomeMessages } from '../i18n/messages/client-home/index.ts';
import { msg } from '../i18n/valibot.ts';
import * as v from 'valibot';
import { todayIn } from './format.ts';
import { waterTapSchema } from './schemas/session.ts';

/**
 * Antrenman dışı su (tasarım §0, §4.1) — saf. Bugün'deki "+1" bardakları danışan repo'sunda
 * `water.json`'a yazar: `{ "version": 1, "taps": [ { "id": "wt_…", "d": 1, "at": "…" } ] }`. Antrenman
 * sırasındaki su seans dosyasında kalır (`waterTaps`); günün toplamı ikisinin toplamıdır, çift sayılmaz.
 *
 * Seanstaki gibi bir dokunuş listesi: telefon dokunuşları 10 sn biriktirip tek istekte gönderir,
 * sunucu kimlikle birleştirir (aynı dokunuşu yeniden göndermek zararsız). "Geri al" bir −1
 * dokunuşudur; toplam gün başına en az 0. Liste sınırı aşınca en eski dokunuşlar düşer (yalnız çok
 * eski günlerin toplamı etkilenir).
 *
 * Apple uygulaması yudum yazar: `{ "id": "wt_…", "d": 4, "at": "…", "u": "sip" }`. `u` yoksa bardaktır; bir bardak
 * `SIPS_PER_GLASS` yudum. Seans dosyasında yudum yoktur.
 */

export const WATER_PATH = 'water.json';

export const WATER_LIMITS = {
  /** Dosyada tutulan dokunuş: günde 10 bardakla ~1,5 yıl. */
  taps: 5000,
  /** Bir istekte (10 sn'lik birikim). */
  perRequest: 50,
} as const;

/** Telefonun dokunuşları biriktirdiği süre (tasarım §0). */
export const WATER_BATCH_MS = 10_000;

/** Bir bardak kaç yudum: iki arayüz aynı günü aynı görür. */
export const SIPS_PER_GLASS = 10;

/** Bir kayıtta art arda en çok 50 yudum (eksi: geri alma). */
const sipTapSchema = v.object({
  id: waterTapSchema.entries.id,
  d: v.pipe(v.number(), v.integer(), v.minValue(-50), v.maxValue(50), v.check((d) => d !== 0)),
  at: waterTapSchema.entries.at,
  u: v.literal('sip'),
});
/** `u` taşıyan kayıt bardak şemasına düşmez: bilinmeyen birim bardak sayılmaz. */
const fileTapSchema = v.union([sipTapSchema, v.object({ ...waterTapSchema.entries, u: v.optional(v.undefined()) })]);

export type FileTap = { id: string; d: number; at: string; u?: 'sip' };
type Amount = Pick<FileTap, 'd' | 'u'>;
export type WaterAmount = Amount & Pick<FileTap, 'at'>;

export type WaterFile = { version: 1; taps: FileTap[] };

/** Dosyaya yazılan hâl: `u` yalnız yudumda. */
const stored = ({ id, d, at, u }: v.InferOutput<typeof fileTapSchema> | FileTap): FileTap => ({ id, d, at, ...(u ? { u } : {}) });

export const waterPostSchema = v.object({
  taps: v.pipe(
    v.array(fileTapSchema),
    v.minLength(1, msg((locale) => clientHomeMessages(locale).water.noChange)),
    v.maxLength(WATER_LIMITS.perRequest),
  ),
});
export type WaterPost = v.InferOutput<typeof waterPostSchema>;

export function emptyWaterFile(): WaterFile {
  return { version: 1, taps: [] };
}

function time(iso: string): number {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? 0 : at;
}

function byTime(a: FileTap, b: FileTap): number {
  return time(a.at) - time(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Dosya dokunuş dokunuş okunur: uymayan dokunuş düşer (sayısı döner), dosyanın kendisi okunamıyorsa
 * boş liste. Aynı kimlik iki kez varsa ilki kalır.
 */
export function parseWaterFile(raw: unknown): { file: WaterFile; dropped: number } {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const rows = Array.isArray(record.taps) ? record.taps : [];
  const seen = new Set<string>();
  const taps: FileTap[] = [];
  let dropped = 0;
  for (const row of rows) {
    const parsed = v.safeParse(fileTapSchema, row);
    if (!parsed.success || seen.has(parsed.output.id)) {
      dropped += 1;
      continue;
    }
    seen.add(parsed.output.id);
    taps.push(stored(parsed.output));
  }
  return { file: { version: 1, taps: taps.sort(byTime) }, dropped };
}

/**
 * Gelen dokunuşları kimlikle ekler (kayıttaki dokunuş değişmez). `changed` false ise yazılmaz.
 * Sınır aşılınca en eskiler düşer.
 */
export function mergeWaterTaps(file: WaterFile, incoming: readonly v.InferOutput<typeof fileTapSchema>[] | readonly FileTap[]): { file: WaterFile; added: FileTap[]; changed: boolean } {
  const known = new Set(file.taps.map((tap) => tap.id));
  const added: FileTap[] = [];
  for (const tap of incoming) {
    if (known.has(tap.id)) continue;
    known.add(tap.id);
    added.push(stored(tap));
  }
  if (added.length === 0) return { file, added, changed: false };
  const taps = [...file.taps, ...added].sort(byTime).slice(-WATER_LIMITS.taps);
  return { file: { version: 1, taps }, added, changed: true };
}

/** O günün yudum sayısı (uygulamanın saat diliminde), en az 0. */
export function sipsOnDay(taps: readonly WaterAmount[], day: string, timeZone: string): number {
  let total = 0;
  for (const tap of taps) {
    const at = time(tap.at);
    if (at > 0 && todayIn(timeZone, new Date(at)) === day) total += tap.u ? tap.d : tap.d * SIPS_PER_GLASS;
  }
  return Math.max(0, total);
}

/** O günün dolan bardak sayısı. */
export function waterOnDay(taps: Parameters<typeof sipsOnDay>[0], day: string, timeZone: string): number {
  return Math.floor(sipsOnDay(taps, day, timeZone) / SIPS_PER_GLASS);
}

/** Yanıtlardaki bugün: dolan bardak ve yudum. */
export function waterTotals(...at: Parameters<typeof sipsOnDay>): { file: number; sips: number } {
  return { file: waterOnDay(...at), sips: sipsOnDay(...at) };
}

/** Commit mesajı: "Su · +2", geri almada "Su · +1 · −1", yudumda "Su · 4 yudum". Değer olarak yalnız sayı. */
export function waterMessage(added: readonly Amount[], locale: Locale = DEFAULT_LOCALE): string {
  const t = clientHomeMessages(locale).water;
  const glasses = added.filter((tap) => !tap.u);
  const plus = glasses.filter((tap) => tap.d > 0).length;
  const minus = glasses.length - plus;
  const sips = added.length > glasses.length ? t.sips(added.reduce((sum, tap) => sum + (tap.u ? tap.d : 0), 0)) : null;
  return [t.commit, plus > 0 ? `+${plus}` : null, minus > 0 ? `−${minus}` : null, sips].filter(Boolean).join(' · ');
}
