import * as v from 'valibot';
import type { Locale } from '../i18n/locale.ts';
import { ptClientsMessages } from '../i18n/messages/pt-clients/index.ts';
import { checkInvite, newInvite, type InviteCheck } from './client-access.ts';
import { clientSessionValid, indexWithStatus, INVITE_MAX_ATTEMPTS, inviteStatus, nextHealthModule, revokedInvite } from './client-status.ts';
import { describeError, GithubError } from './github/errors.ts';
import { handoffRejection, parseHandoffLog, signOutHandoffs, spendHandoff, type Handoff, type HandoffLog } from './handoff.ts';
import {
  clientIndexSchema,
  HEALTH_CONSENT_VERSION,
  HEALTH_FIELD_VERSIONS,
  heartRateOf,
  inviteSchema,
  trainingOf,
  type Client,
  type ClientIndexEntry,
  type ClientInput,
  type HealthField,
  type Invite,
} from './schemas/client.ts';

/**
 * Danışan kaydı, davet, aktarım anahtarı ve erişim akışları (SPEC §3, §5) — saf çekirdek. GitHub işleri ve saat
 * dışarıdan verilir (`ClientStore`): `clients.ts` GitHub'a ve Next'e bağlar, testler sahtesini verir.
 * Kararların kendisi (davetin durumu, oturum kuşağı, sağlık onayı, aktarım anahtarının tek kullanımı)
 * `client-status.ts`, `client-access.ts` ve `handoff.ts`'te. Şifre yok: eski kurulumlardan kalan `auth.json` (şifre özeti)
 * hiç okunup kullanılmaz; katılımda, "Erişimi kapat"ta ve arşivde en iyi çabayla silinir (`dropLegacyAuth`).
 */

export const CLIENT_INDEX_PATH = 'data/clients.json';

export type StoredFile = { content: unknown; sha: string };

export type ClientStore = {
  /** `AUTH_SECRET`: davet kodunun özetinin anahtarı. */
  secret: string;
  now(): Date;
  /** Danışan kaydı ve `sha`: yoksa null; okunamazsa ya da bozuksa fırlatır. */
  readClient(id: string): Promise<{ client: Client; sha: string } | null>;
  writeClient(client: Client, sha: string | undefined, message: string): Promise<void>;
  /** `invite.json`, ham: yoksa null. */
  readInvite(id: string): Promise<StoredFile | null>;
  writeInvite(id: string, invite: Invite, sha: string | undefined, message: string): Promise<{ sha: string }>;
  deleteInvite(id: string, sha: string, message: string): Promise<void>;
  /** `handoff.json` (kullanılmış aktarım anahtarları), ham ve taze: yoksa null. */
  readHandoff(id: string): Promise<StoredFile | null>;
  /**
   * Aynısı, ÖNBELLEKLİ: kullanılmış anahtarın tekrarı GitHub'a gitmeden reddedilsin. Dosya her yazıldığında o danışanınki
   * düşer (`clients.ts`: `handoff-<id>` etiketi).
   */
  readHandoffCached(id: string): Promise<StoredFile | null>;
  writeHandoff(id: string, log: HandoffLog, sha: string | undefined, message: string): Promise<void>;
  /** Eski şifre düzeninden kalan `auth.json`: yalnız silmek için (`sha`); yoksa null. İçeriği kullanılmaz. */
  readLegacyAuth(id: string): Promise<StoredFile | null>;
  deleteLegacyAuth(id: string, sha: string, message: string): Promise<void>;
  /** Uygulama repo'sundaki `data/clients.json`, ham ve taze: yoksa null. */
  readIndex(): Promise<StoredFile | null>;
  writeIndex(items: ClientIndexEntry[], sha: string | undefined, message: string): Promise<void>;
  /** Önbellekli kimlik listesini düşürür: liste her yazıldığında. */
  invalidateIndex(): void;
  deleteRepo(id: string): Promise<void>;
  /** Sunucu günlüğü: yutulan hataların sebebi. */
  log(message: string): void;
};

/* --- uygulama repo'sundaki kimlik listesi --- */

export async function readIndex(store: Pick<ClientStore, 'readIndex'>): Promise<{ items: ClientIndexEntry[]; sha: string | null }> {
  const stored = await store.readIndex();
  if (!stored) return { items: [], sha: null };
  const parsed = v.safeParse(clientIndexSchema, stored.content);
  if (!parsed.success) throw new GithubError((l) => ptClientsMessages(l).errors.indexMalformed(CLIENT_INDEX_PATH), 500);
  return { items: parsed.output, sha: stored.sha };
}

/**
 * Listeyi günceller; değişiklik null dönerse (değişecek bir şey yok) yazmaz. Aynı dosyaya iki
 * yazma çakışırsa (409) taze okuyup bir kez yeniden dener: değişiklik kimlik bazında olduğu için
 * yeniden uygulamak güvenli.
 */
export async function updateIndex(
  store: Pick<ClientStore, 'readIndex' | 'writeIndex' | 'invalidateIndex'>,
  change: (items: ClientIndexEntry[]) => ClientIndexEntry[] | null,
  message: string,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const { items, sha } = await readIndex(store);
    const next = change(items);
    if (!next) return;
    try {
      await store.writeIndex(next, sha ?? undefined, message);
      store.invalidateIndex();
      return;
    } catch (error) {
      if (attempt === 0 && error instanceof GithubError && error.status === 409) continue;
      throw error;
    }
  }
}

/** Davet dosyası. Bozuk davet açılmaz ama listeyi de düşürmez: PT yenisini üretir. */
export function parseInvite(stored: StoredFile | null): { invite: Invite; sha: string } | null {
  if (!stored) return null;
  const parsed = v.safeParse(inviteSchema, stored.content);
  return parsed.success ? { invite: parsed.output, sha: stored.sha } : null;
}

/* --- güncelleme, silme --- */

/**
 * PT'nin düzenlemesi. Sağlık modülü kapatılıp açılınca ya da kapsamı genişleyince onay yeniden
 * sorulur (`nextHealthModule`). Kayıttaki durum değiştiyse liste de güncellenir, yazılamazsa hata
 * PT'ye döner. Durum değişmediyse liste yalnız önceki yarım bir kaydı onarmak için yoklanır: bu
 * en iyi çabadır, düşerse düzenleme yine kaydedilmiş sayılır ve sebep günlüğe yazılır.
 *
 * Arşivlemek erişimi kapatır (SPEC §5; `revokeAccess`'teki sırayla): önce bekleyen davet silinir, sonra kayıtla
 * birlikte kuşak artar ve kapatma anı yazılır. Açık oturumlar ve bekleyen aktarım anahtarları düşer; yeniden aktif
 * olan danışan yeni kare kodla girer (eski bir telefon ya da tablet arşivden dönünce kendiliğinden açılmaz).
 */
export async function updateClient(store: ClientStore, id: string, input: ClientInput): Promise<void> {
  const stored = await store.readClient(id);
  if (!stored) throw new GithubError((l) => ptClientsMessages(l).errors.notFound, 404);
  const { client, sha } = stored;
  const archiving = input.status === 'archived' && client.status !== 'archived';
  if (archiving) await deletePendingInvite(store, id);
  const { note: _note, training: _training, heartRate: _heartRate, ...rest } = client;
  const next: Client = {
    ...rest,
    ...(archiving ? { access: closedAccess(client.access, store.now()) } : {}),
    name: input.name,
    ...(input.note ? { note: input.note } : {}),
    // Antrenman geçmişi ve nabız sınırları formda gelmediyse (eski istemci) kayıttaki kalır.
    ...trainingOf(input, client.training),
    ...heartRateOf(input, client.heartRate),
    status: input.status,
    // Yalnız durum gerçekten değiştiyse (duraklatmadan dönüşte kaçan gün penceresi baştan başlar).
    ...(input.status !== client.status ? { statusChangedAt: store.now().toISOString() } : {}),
    modules: {
      ...client.modules,
      ...(input.aiEnabled !== undefined ? { ai: { enabled: input.aiEnabled } } : {}),
      health: nextHealthModule(
        client.modules.health,
        { enabled: input.healthEnabled, fields: input.healthFields },
        store.now().toISOString(),
      ),
    },
  };
  await store.writeClient(next, sha, 'Danışan güncellendi');
  if (archiving) await dropLegacyAuth(store, id);

  // Liste, kayıttaki eski duruma göre değil listedeki satıra göre güncellenir: önceki bir denemede
  // kayıt yazılıp liste yazılamadıysa (ör. 403), aynı formu yeniden kaydetmek listeyi de düzeltir.
  const syncIndex = () => updateIndex(store, (items) => indexWithStatus(items, id, next.status), 'Danışan durumu değişti');
  if (next.status !== client.status) {
    await syncIndex();
    return;
  }
  try {
    await syncIndex();
  } catch (error) {
    store.log(`[danisan] ${CLIENT_INDEX_PATH} düzeltilemedi (${id}): ${describeError(error)}`);
  }
}

/**
 * Danışanı ve bütün verisini kalıcı siler: repo gider (GitHub 90 gün geri alınabilir tutar),
 * listeden kimlik satırı çıkar. Repo zaten yoksa yalnız satır temizlenir.
 */
export async function deleteClient(store: ClientStore, id: string): Promise<void> {
  try {
    await store.deleteRepo(id);
  } catch (error) {
    if (!(error instanceof GithubError && error.status === 404)) throw error;
  }
  await updateIndex(store, (items) => items.filter((item) => item.id !== id), 'Danışan silindi');
}

/* --- davet ve erişim --- */

/** Yeni davet: eskisinin üzerine yazar, yani eski kod anında geçersiz olur. Kod yalnız bu yanıtta var. */
export async function issueInvite(store: ClientStore, id: string): Promise<{ code: string; expiresAt: string }> {
  const stored = await store.readClient(id);
  if (!stored) throw new GithubError((l) => ptClientsMessages(l).errors.notFound, 404);
  if (stored.client.status === 'archived') throw new GithubError((l) => ptClientsMessages(l).errors.archivedInvite, 409);

  const { invite, code } = newInvite(store.secret, id, store.now());
  const current = await store.readInvite(id);
  await store.writeInvite(id, invite, current?.sha, 'Yeni davet kodu');
  return { code, expiresAt: invite.expiresAt };
}

/**
 * Daveti kullanır. Deneme, kod karşılaştırılmadan ÖNCE `sha` kilidiyle sayılır: aynı anda
 * gelen tahminlerden yalnız sayacı yazabilen karşılaştırılır, yazamayan hiç denenmez (hata
 * yukarı çıkar, "biraz sonra tekrar dene"). GitHub istek sınırında da sayaç yazılamadığı
 * için tahmin bedava olmaz. Doğru kodda davet aynı kilitle `used: true` olur — aynı kod iki
 * cihazdan denense de yalnız biri oturum açar. Erişim kapatılmadan önce üretilmiş davet
 * silinmiş sayılır (`revokedInvite`): dosyası silinememiş olsa da yeni kuşakla oturum açmaz.
 */
export async function redeemInvite(
  store: ClientStore,
  id: string,
  code: string,
): Promise<{ ok: true; client: Client } | { ok: false; reason: Exclude<InviteCheck, { ok: true }>['reason'] | 'archived' }> {
  const stored = parseInvite(await store.readInvite(id));
  const now = store.now();
  const status = inviteStatus(stored?.invite ?? null, now);
  if (!stored || status !== 'pending') return { ok: false, reason: stored && status !== 'pending' ? status : 'none' };

  // Dışarıya "davet yok": kapatılmış davet, silinmiş davetten ayırt edilemez (deneme de sayılmaz).
  const record = await store.readClient(id);
  if (!record || revokedInvite(record.client.access, stored.invite)) return { ok: false, reason: 'none' };

  const attempts = stored.invite.attempts + 1;
  const counted = { ...stored.invite, attempts };
  const reserved = await store.writeInvite(id, counted, stored.sha, 'Davet kodu denendi');

  const check = checkInvite(stored.invite, { secret: store.secret, clientId: id, code, now });
  if (!check.ok) return attempts >= INVITE_MAX_ATTEMPTS ? { ok: false, reason: 'locked' } : check;

  if (record.client.status === 'archived') return { ok: false, reason: 'archived' };

  try {
    await store.writeInvite(id, { ...counted, used: true, usedAt: now.toISOString() }, reserved.sha, 'Davet kullanıldı');
  } catch (error) {
    // Başka bir cihaz aynı anda kullandı.
    if (error instanceof GithubError && error.status === 409) return { ok: false, reason: 'used' };
    throw error;
  }

  // Katılım kayda yazılır: davet dosyası bir sonraki kodda ezilir. Yazılamazsa giriş yine
  // geçerli (oturum kuşağı değişmedi); yalnız PT ekranındaki tarih eksik kalır. Sebep günlüğe (kod
  // değil). Eski şifre düzeninin alanları (`passwordSetAt`, `loginLockedAt`) kayıttan düşer.
  const { revokedAt: _revoked, passwordSetAt: _password, loginLockedAt: _locked, ...access } = record.client.access;
  const joined: Client = {
    ...record.client,
    access: { ...access, joinedAt: access.joinedAt ?? now.toISOString(), lastJoinAt: now.toISOString() },
  };
  await store.writeClient(joined, record.sha, 'Danışan giriş yaptı').catch((error: unknown) => {
    store.log(`[katil] ${id}: katılım anı kayda yazılamadı: ${describeError(error)}`);
  });
  await dropLegacyAuth(store, id);
  return { ok: true, client: joined };
}

/**
 * Danışanı her yerden çıkarır: açık bütün oturumlar ve bekleyen aktarım anahtarları düşer (kuşak artar), bekleyen davet
 * iptal olur. Sıra önemli: önce davet silinir, sonra kuşak artar. Davet silinemezse kuşak da artmaz, hata yukarı çıkar
 * ve PT yeniden dener (hiçbir şey değişmemiştir). Ters sırada, arada kalan davet yeni kuşakla oturum açabiliyordu. Eski
 * şifre düzeninin alanları ve `auth.json` düşer. Arşivlemek de aynısını yapar (`updateClient`).
 */
export async function revokeAccess(store: ClientStore, id: string): Promise<void> {
  const stored = await store.readClient(id);
  if (!stored) throw new GithubError((l) => ptClientsMessages(l).errors.notFound, 404);
  await deletePendingInvite(store, id);
  const { client, sha } = stored;
  await store.writeClient({ ...client, access: closedAccess(client.access, store.now()) }, sha, 'Danışanın erişimi kapatıldı');
  await dropLegacyAuth(store, id);
}

/** Bekleyen daveti siler (erişim kapanırken); arada başka bir istek silmişse amaç zaten olmuş. */
async function deletePendingInvite(store: ClientStore, id: string): Promise<void> {
  const invite = await store.readInvite(id);
  if (!invite) return;
  try {
    await store.deleteInvite(id, invite.sha, 'Davet iptal edildi');
  } catch (error) {
    if (!(error instanceof GithubError && error.status === 404)) throw error;
  }
}

/** Kapatılmış erişim: kuşak bir artar, kapatma anı yazılır, eski şifre düzeninin alanları düşer. */
function closedAccess(access: Client['access'], now: Date): Client['access'] {
  const { passwordSetAt: _password, loginLockedAt: _locked, ...rest } = access;
  return { ...rest, version: access.version + 1, revokedAt: now.toISOString() };
}

/**
 * Eski şifre düzeninden kalan `auth.json`'u (tuzlu şifre özeti) en iyi çabayla siler: veri en aza iner ve eski bir
 * sürüme dönülse de şifre yeniden açmaz. Silinemezse katılım ya da kapatma yine geçerli; sebep günlüğe (içerik değil).
 */
async function dropLegacyAuth(store: ClientStore, id: string): Promise<void> {
  try {
    const current = await store.readLegacyAuth(id);
    if (current) await store.deleteLegacyAuth(id, current.sha, 'Eski şifre özeti silindi');
  } catch (error) {
    if (error instanceof GithubError && error.status === 404) return;
    store.log(`[sifre] ${id}: eski auth.json silinemedi: ${describeError(error)}`);
  }
}

/* --- aktarım anahtarı (ana ekran uygulaması) --- */

export type HandoffResult =
  | { ok: true; client: Client }
  /**
   * Nedenler yalnız testler ve sunucu için: uç hepsine aynı "yeni kare kod iste" yanıtını verir.
   * - `closed`: kayıt yok (silindi), arşivde ya da anahtarın kuşağı kayıttakinden farklı ("Erişimi kapat")
   * - `used`: bu anahtar daha önce kullanıldı
   * - `signedOut`: anahtar danışanın son çıkışından önce üretildi
   * - `full`: kullanılmış anahtar listesi dolu (`HANDOFF_MAX_USED`)
   * - `unreadable`: `handoff.json` bozuk; üzerine yazılmaz (sebep günlüğe)
   */
  | { ok: false; reason: 'closed' | 'used' | 'signedOut' | 'full' | 'unreadable' };

/**
 * İmzası, amacı, süresi ve kimliği doğrulanmış aktarım anahtarını (`readHandoffToken`) tek kez kullanır (SPEC §5).
 * Kullanılmış ya da danışanın son çıkışından önce üretilmiş anahtar önce önbellekten reddedilir (aynı anahtarla istek
 * yağdırmak GitHub kotasını tüketemez).
 * Sonra kayıt taze okunur: danışan var, arşivde değil ve anahtarın kuşağı kayıttakiyle aynı olmalı ("Erişimi kapat"
 * bekleyen anahtarları da geçersiz kılar). En son nonce özeti `handoff.json`'a taze okumanın `sha` kilidiyle yazılır: aynı
 * anahtar iki cihazdan aynı anda gelirse yalnız biri yazar, öteki taze okumada "kullanılmış" görür; ayrı bir anahtar
 * çakışırsa bir kez daha denenir. Yazma ile kayıt okuması arasında erişim kapatılırsa açılan oturum eski kuşağı taşır ve
 * ilk okumada düşer. GitHub'a ulaşılamazsa hata fırlar (anahtar harcanmamış kalır). Anahtar, nonce ya da özeti günlüğe
 * yazılmaz.
 */
export async function consumeHandoff(store: ClientStore, handoff: Handoff): Promise<HandoffResult> {
  const id = handoff.clientId;
  const cached = parseHandoffLog(await store.readHandoffCached(id));
  const early = cached ? handoffRejection(cached.log, handoff) : null;
  if (early) return { ok: false, reason: early };

  const record = await store.readClient(id);
  if (!record || !clientSessionValid(record.client, handoff.accessVersion)) return { ok: false, reason: 'closed' };

  for (let attempt = 0; ; attempt += 1) {
    const stored = await store.readHandoff(id);
    const parsed = parseHandoffLog(stored);
    if (!parsed) {
      store.log(`[aktarim] ${id}: handoff.json beklenen biçimde değil; anahtar kullanılmadı`);
      return { ok: false, reason: 'unreadable' };
    }
    const next = spendHandoff(parsed.log, handoff, record.client.access.version, store.now());
    if (!next.ok) return next;
    try {
      await store.writeHandoff(id, next.log, parsed.sha, 'Aktarım anahtarı kullanıldı');
      return { ok: true, client: record.client };
    } catch (error) {
      if (attempt === 0 && error instanceof GithubError && error.status === 409) continue;
      throw error;
    }
  }
}

/**
 * Danışan çıkış yaptı (SPEC §5): o andan önce üretilmiş, henüz kullanılmamış aktarım anahtarları (ana ekran uygulamasının
 * açılış adresi, "Safari'de aç" bağlantısı) artık açmaz. Çıkış anı kullanılmış anahtarlarla aynı dosyaya (`handoff.json`)
 * taze okumanın `sha` kilidiyle yazılır; arada bir anahtar kullanılırsa (409) taze okuyup bir kez daha. Dosya bozuksa
 * yazılmaz (bozuk dosyada hiçbir anahtar zaten açmaz; sebep günlüğe). GitHub'a ulaşılamazsa hata fırlar: çağıran çıkışı
 * yine yapar ve sebebi günlüğe yazar (`clientLogout`). Yalnız henüz kullanılmamış anahtarları kapatır; başka bir
 * tarayıcıda zaten açılmış oturumu kapatmaz (o "Erişimi kapat"ın işi).
 */
export async function endHandoffs(store: ClientStore, id: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const stored = await store.readHandoff(id);
    const parsed = parseHandoffLog(stored);
    if (!parsed) {
      store.log(`[cikis] ${id}: handoff.json beklenen biçimde değil; çıkış anı yazılmadı`);
      return;
    }
    const next = signOutHandoffs(parsed.log, store.now());
    if (next === parsed.log) return;
    try {
      await store.writeHandoff(id, next, parsed.sha, 'Danışan çıkış yaptı: bekleyen aktarım anahtarları kapandı');
      return;
    } catch (error) {
      if (attempt === 0 && error instanceof GithubError && error.status === 409) continue;
      throw error;
    }
  }
}

/**
 * Danışanın sağlık onayı ya da onayı geri çekmesi. Onay, danışanın EKRANDA GÖRDÜĞÜ
 * parçaları ve metin sürümünü taşır; PT bu arada listeyi değiştirdiyse onay reddedilir
 * (409) ve danışan güncel listeyi görüp yeniden karar verir. Görmediği bir parçaya
 * onay yazılmaz. `decision.locale`: onay metninin gösterildiği dil (istek dili); kayda `lang` olarak yazılır,
 * verilmezse yazılmaz.
 */
export async function setHealthConsent(
  store: ClientStore,
  id: string,
  decision: { granted: boolean; fields: HealthField[]; version: string; locale?: Locale },
): Promise<Client> {
  const stored = await store.readClient(id);
  if (!stored) throw new GithubError((l) => ptClientsMessages(l).errors.notFound, 404);
  const { client, sha } = stored;
  const healthModule = client.modules.health;
  if (!healthModule.enabled) throw new GithubError((l) => ptClientsMessages(l).errors.healthOff, 409);
  if (decision.granted) {
    const shown = new Set(decision.fields);
    const same = shown.size === healthModule.fields.length && healthModule.fields.every((field) => shown.has(field));
    if (!same || decision.version !== HEALTH_CONSENT_VERSION) {
      throw new GithubError((l) => ptClientsMessages(l).errors.consentChanged, 409);
    }
  }
  // Onay parça başına o parçanın güncel sürümünü yazar (tasarım `kisit-tarama.md` §5.1).
  const fields = decision.granted ? healthModule.fields : [];
  const next: Client = {
    ...client,
    consents: {
      ...client.consents,
      health: {
        granted: decision.granted,
        version: HEALTH_CONSENT_VERSION,
        ...(fields.length > 0 ? { versions: Object.fromEntries(fields.map((field) => [field, HEALTH_FIELD_VERSIONS[field]])) } : {}),
        fields,
        at: store.now().toISOString(),
        ...(decision.locale ? { lang: decision.locale } : {}),
      },
    },
  };
  await store.writeClient(next, sha, decision.granted ? 'Sağlık verisi onayı verildi' : 'Sağlık verisi onayı geri çekildi');
  return next;
}

/**
 * PT bildirimleri okudu (Genel bakış, "Tümünü okundu say"): `inbox.seenAt` = `at`. Zaman yalnız ileri
 * gider (eski sekmeden gelen istek okunmamış yapmaz). Kayıt yoksa false. Aynı anda başka bir yazma
 * (danışanın onayı, katılım) çakışırsa taze okuyup bir kez daha.
 */
export async function markNoticesSeen(store: Pick<ClientStore, 'readClient' | 'writeClient'>, id: string, at: Date): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    const stored = await store.readClient(id);
    if (!stored) return false;
    const { client, sha } = stored;
    const seenAt = at.toISOString();
    if (client.inbox?.seenAt && Date.parse(client.inbox.seenAt) >= at.getTime()) return true;
    try {
      await store.writeClient({ ...client, inbox: { ...client.inbox, seenAt } }, sha, 'Bildirimler okundu');
      return true;
    } catch (error) {
      if (attempt === 0 && error instanceof GithubError && error.status === 409) continue;
      throw error;
    }
  }
}
