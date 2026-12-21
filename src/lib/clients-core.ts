import * as v from 'valibot';
import type { Locale } from '../i18n/locale.ts';
import { ptClientsMessages } from '../i18n/messages/pt-clients/index.ts';
import { checkInvite, newInvite, type InviteCheck } from './client-access.ts';
import { bindSignIn, emailTaken, findSignIn, indexWithSignIn, signInRow } from './client-sign-in.ts';
import { clientSessionValid, indexWithStatus, INVITE_MAX_ATTEMPTS, inviteStatus, nextHealthModule, revokedInvite } from './client-status.ts';
import { describeError, GithubError } from './github/errors.ts';
import { handoffRejection, parseHandoffLog, signOutHandoffs, spendHandoff, type Handoff, type HandoffLog, type Spendable } from './handoff.ts';
import type { Identity } from './id-token.ts';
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
  /** `AUTH_SECRET`: davet kodunun ve ortak listedeki giriş hesabının özetinin anahtarı. */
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

/** Giriş e-postası başka bir danışanda kayıtlı (409); uç bunu formdaki alana yazar. */
export class SignInEmailTaken extends GithubError {
  constructor() {
    super((l) => ptClientsMessages(l).errors.signInEmailTaken, 409);
  }
}

/** Kaydın giriş özetlerini listeye yazar (ya da kaldırır). Teklik listenin `sha` kilidiyle: aynı anda iki danışandan biri alır. */
async function syncSignIn(store: ClientStore, client: Client, message: string): Promise<void> {
  const row = signInRow(store.secret, client);
  await updateIndex(
    store,
    (items) => {
      if (emailTaken(items, client.id, row)) throw new SignInEmailTaken();
      return indexWithSignIn(items, client.id, row);
    },
    message,
  );
}

/** Yeni danışanın satırı: kimlik, durum ve (e-postası varsa) özeti. */
export async function putInIndex(store: ClientStore, client: Client): Promise<void> {
  const signIn = signInRow(store.secret, client);
  await updateIndex(
    store,
    (items) => {
      if (emailTaken(items, client.id, signIn)) throw new SignInEmailTaken();
      return [...items.filter((item) => item.id !== client.id), { id: client.id, status: client.status, ...(signIn ? { signIn } : {}) }];
    },
    'Danışan eklendi',
  );
}

/** Yeni danışanın repo'su açılmadan önceki ön denetim; asıl kilit `putInIndex`'te. */
export async function assertSignInEmailFree(store: ClientStore, email: string): Promise<void> {
  const { items } = await readIndex(store);
  if (emailTaken(items, null, signInRow(store.secret, { status: 'active', signIn: { email } }))) throw new SignInEmailTaken();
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
 *
 * Kayıtlı giriş e-postasını değiştirmek ya da silmek de erişimi aynı sırayla kapatır ve bağlı hesapları koparır; ilk kez
 * yazmak kapatmaz. Özet listeye kayıttan ÖNCE yazılır: çakışırsa (`SignInEmailTaken`) hiçbir şey değişmemiştir; kayıt
 * yazılamazsa eski ve yeni hesap giremez, PT'nin yeniden kaydetmesi tamamlar.
 */
export async function updateClient(store: ClientStore, id: string, input: ClientInput): Promise<void> {
  const stored = await store.readClient(id);
  if (!stored) throw new GithubError((l) => ptClientsMessages(l).errors.notFound, 404);
  const { client, sha } = stored;
  const archiving = input.status === 'archived' && client.status !== 'archived';
  const email = input.signInEmail === undefined ? client.signIn?.email : input.signInEmail || undefined;
  const closing = archiving || Boolean(client.signIn && client.signIn.email !== email);
  const { signIn: _signIn, note: _note, training: _training, heartRate: _heartRate, ...rest } = client;
  const next: Client = {
    ...rest,
    ...(closing ? { access: closedAccess(client.access, store.now()) } : {}),
    ...(email ? { signIn: client.signIn?.email === email ? client.signIn : { email } } : {}),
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
  if (signInRow(store.secret, next)?.email !== signInRow(store.secret, client)?.email) await syncSignIn(store, next, 'Giriş kaydı değişti');
  if (closing) await deletePendingInvite(store, id);
  await store.writeClient(next, sha, 'Danışan güncellendi');
  if (closing) await dropLegacyAuth(store, id);

  // Liste, kayıttaki eski duruma göre değil listedeki satıra göre güncellenir: önceki bir denemede
  // kayıt yazılıp liste yazılamadıysa (ör. 403), aynı formu yeniden kaydetmek listeyi de düzeltir.
  // Giriş özetleri de öyle (ör. `AUTH_SECRET` değişti); e-posta bu arada başkasına geçtiyse satıra dokunulmaz.
  const row = signInRow(store.secret, next);
  const syncIndex = () =>
    updateIndex(
      store,
      (items) => {
        const withStatus = indexWithStatus(items, id, next.status);
        return (emailTaken(items, id, row) ? null : indexWithSignIn(withStatus ?? items, id, row)) ?? withStatus;
      },
      'Danışan durumu değişti',
    );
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
 * şifre düzeninin alanları ve `auth.json` düşer. Arşivlemek de aynısını yapar (`updateClient`). Kayıtlı giriş e-postası
 * da silinir (önce listeden): yoksa kayıp telefondaki Google hesabı hemen yeniden girerdi.
 */
export async function revokeAccess(store: ClientStore, id: string): Promise<void> {
  const stored = await store.readClient(id);
  if (!stored) throw new GithubError((l) => ptClientsMessages(l).errors.notFound, 404);
  const { signIn, ...client } = stored.client;
  if (signIn) await syncSignIn(store, client, 'Giriş kaydı silindi');
  await deletePendingInvite(store, id);
  await store.writeClient({ ...client, access: closedAccess(client.access, store.now()) }, stored.sha, 'Danışanın erişimi kapatıldı');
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

  const spent = await spend(store, handoff, record.client.access.version);
  return spent.ok ? { ok: true, client: record.client } : spent;
}

/** Tek kullanımı `handoff.json`'a taze okumanın `sha` kilidiyle yazar; çakışırsa bir kez daha dener. */
async function spend(
  store: ClientStore,
  handoff: Spendable,
  currentVersion: number,
): Promise<{ ok: true } | { ok: false; reason: 'used' | 'signedOut' | 'full' | 'unreadable' }> {
  const id = handoff.clientId;
  for (let attempt = 0; ; attempt += 1) {
    const stored = await store.readHandoff(id);
    const parsed = parseHandoffLog(stored);
    if (!parsed) {
      store.log(`[aktarim] ${id}: handoff.json beklenen biçimde değil; anahtar kullanılmadı`);
      return { ok: false, reason: 'unreadable' };
    }
    const next = spendHandoff(parsed.log, handoff, currentVersion, store.now());
    if (!next.ok) return next;
    try {
      await store.writeHandoff(id, next.log, parsed.sha, 'Aktarım anahtarı kullanıldı');
      return { ok: true };
    } catch (error) {
      if (attempt === 0 && error instanceof GithubError && error.status === 409) continue;
      throw error;
    }
  }
}

/* --- uygulamadan giriş (Google, Apple) --- */

export type SignInResult =
  | { ok: true; client: Client }
  /**
   * - `unregistered`: e-posta kayıtlı değil, danışan arşivde, erişimi kapalı ya da başka hesaba bağlı
   * - `used`: belirteç daha önce kullanıldı ya da danışanın son çıkışından önce üretildi
   * - `unavailable`: tek kullanım listesi dolu ya da bozuk (sebep günlükte)
   */
  | { ok: false; reason: 'unregistered' | 'used' | 'unavailable' };

/**
 * Doğrulanmış kimlikle giriş (SPEC §5). Danışan `items`'ta (önbellekli liste) özetle bulunur; kayıtsız hesap ve
 * kullanılmış belirteç danışan repo'suna gitmeden reddedilir. Karar taze kayıtla verilir. İlk girişte hesap kayda `sha`
 * kilidiyle bağlanır: aynı e-postayla aynı anda gelen iki hesaptan ikincisi taze okumada bağı görür ve reddedilir. Sonra
 * belirteç, aktarım anahtarı gibi tek kullanımlık sayılır. GitHub'a ulaşılamazsa hata fırlar.
 */
export async function signInClient(store: ClientStore, items: ClientIndexEntry[], identity: Identity): Promise<SignInResult> {
  const row = findSignIn(store.secret, items, identity);
  if (!row) return { ok: false, reason: 'unregistered' };
  const { id } = row;
  // Önce önbellek (GitHub'a gitmeden), sonra taze liste: reddedilecek belirteç hesabı kayda bağlamasın.
  for (const read of [store.readHandoffCached, store.readHandoff]) {
    const parsed = parseHandoffLog(await read(id));
    if (parsed && handoffRejection(parsed.log, { ...identity, idToken: true })) return { ok: false, reason: 'used' };
  }

  const client = await bindAccount(store, id, identity);
  if (!client) return { ok: false, reason: 'unregistered' };

  const { version } = client.access;
  const { digest, issuedAt, expiresAt } = identity;
  const spent = await spend(store, { clientId: id, accessVersion: version, digest, issuedAt, expiresAt, idToken: true }, version);
  if (!spent.ok) {
    if (spent.reason === 'used' || spent.reason === 'signedOut') return { ok: false, reason: 'used' };
    store.log(`[uygulama-giris] ${id}: belirteç kullanılamadı (${spent.reason})`);
    return { ok: false, reason: 'unavailable' };
  }

  if (!row.signIn?.[identity.provider]) {
    try {
      // Yalnız satır hâlâ bu e-postanınsa: arada erişim kapandıysa özet geri gelmez.
      const bound = signInRow(store.secret, client);
      await updateIndex(
        store,
        (current) => (current.some((item) => item.id === id && item.signIn?.email === bound?.email) ? indexWithSignIn(current, id, bound) : null),
        'Giriş hesabı bağlandı',
      );
    } catch (error) {
      // Giriş geçerli: hesap e-postayla da bulunur; sonraki giriş ya da kayıt onarır.
      store.log(`[uygulama-giris] ${id}: bağ listeye yazılamadı: ${describeError(error)}`);
    }
  }
  return { ok: true, client };
}

/** Hesabı kayda bağlar (`bindSignIn`); giremezse null. Kayıt arada değişirse taze okuyup bir kez daha karar verir. */
async function bindAccount(store: ClientStore, id: string, identity: Identity): Promise<Client | null> {
  for (let attempt = 0; ; attempt += 1) {
    const stored = await store.readClient(id);
    const next = stored && bindSignIn(stored.client, identity, store.now());
    if (!next || next === stored.client) return next;
    try {
      await store.writeClient(next, stored.sha, 'Danışan uygulamadan giriş yaptı');
      return next;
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
