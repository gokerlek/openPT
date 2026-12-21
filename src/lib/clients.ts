import 'server-only';
import { cache } from 'react';
import type { Locale } from '../i18n/locale';
import { getLocale } from '../i18n/server';
import { ptClientsMessages } from '../i18n/messages/pt-clients';
import { revalidateTag, unstable_cache } from 'next/cache';
import { newClientId } from './client-access';
import { readClient, writeClient } from './client-record';
import { nextHealthModule } from './client-status';
import * as core from './clients-core';
import { CLIENT_INDEX_PATH, type ClientStore } from './clients-core';
import { serverEnv } from './env';
import { appRepo, clientRepoName, GithubError } from './github/client';
import type { Handoff } from './handoff';
import type { Identity } from './id-token';
import { refreshInstallationToken } from './github/app-auth';
import { sleep, writeToFreshRepo } from './github/errors';
import { deleteFile, readJson, writeJson } from './github/files';
import { clientRepoExists, createClientRepo, deleteClientRepo } from './github/repos';
import { dropNotices } from './notices-store';
import { commitMessage } from './program-diff';
import type { ProgramState } from './program-plan';
import { writeProgramFile } from './programs';
import { heartRateOf, trainingOf, type Client, type ClientIndexEntry, type ClientInput, type ClientStatus, type HealthField, type Invite } from './schemas/client';

/**
 * Danışanlar (SPEC §3, §5) — GitHub'a ve Next'e bağlama. Akışlar (düzenleme, davet, aktarım anahtarı, erişim, onay)
 * `clients-core.ts`'te, orada test edilir.
 *
 * Her danışan kendi özel repo'sunda: `client.json` kaydın kendisi (`client-record.ts`), `invite.json`
 * davetin özeti, `handoff.json` kullanılmış aktarım anahtarlarının nonce özeti (`handoff.ts`; yalnız burada,
 * uygulama repo'suna hiç yazılmaz), `program.json` danışana özel program (`src/lib/programs.ts`). Eski
 * kurulumlarda kalan `auth.json` (şifrenin özeti) kullanılmaz; katılımda, kapatmada ve arşivde silinir. Uygulama
 * repo'sundaki `data/clients.json` yalnız kimlik, durum ve giriş hesabının anahtarlı özetini tutar; liste
 * önce oradan, sonra her danışanın kendi repo'sundan okunur (30 danışan → 30 istek).
 */

export { CLIENT_INDEX_PATH, readClient };
export { SignInEmailTaken } from './clients-core';

const INVITE_PATH = 'invite.json';
const HANDOFF_PATH = 'handoff.json';
/** Eski şifre düzeninden kalan dosya: yalnız silinir (`clients-core.ts` → `dropLegacyAuth`). */
const LEGACY_AUTH_PATH = 'auth.json';
const CLIENT_INDEX_TAG = 'client-index';

/** Kullanılmış aktarım anahtarlarının önbellek etiketi: `handoff.json` yazılınca ya da repo silinince düşer. */
const handoffTag = (id: string) => `handoff-${id}`;
const dropHandoff = (id: string) => revalidateTag(handoffTag(id), { expire: 0 });

/**
 * Kullanılmış aktarım anahtarları, Next'in veri önbelleğinde (sunucu örnekleri arasında ortak): kullanılmış anahtarın
 * tekrarı GitHub'a gitmez. Her yazmada düşer; 60 sn üst sınır. Karar yine taze okumayla verilir (`consumeHandoff`).
 */
function readHandoffCached(id: string) {
  return unstable_cache(() => readJson<unknown>(clientRepoName(id), HANDOFF_PATH), ['client-handoff', id], {
    tags: [handoffTag(id)],
    revalidate: 60,
  })();
}

function store(): ClientStore {
  return {
    secret: serverEnv().authSecret,
    now: () => new Date(),
    readClient,
    writeClient: async (client, sha, message) => {
      await writeClient(client, sha, message);
      // Bildirim özetinde ad ve okundu bilgisi var (Genel bakış).
      dropNotices(client.id);
    },
    readInvite: (id) => readJson<unknown>(clientRepoName(id), INVITE_PATH),
    writeInvite: async (id, invite, sha, message) => {
      const written = await writeJson(clientRepoName(id), INVITE_PATH, invite, { sha, message });
      // "Dikkat gerektirenler"deki davet maddesi.
      dropNotices(id);
      return written;
    },
    deleteInvite: async (id, sha, message) => {
      await deleteFile(clientRepoName(id), INVITE_PATH, { sha, message });
      dropNotices(id);
    },
    readHandoff: (id) => readJson<unknown>(clientRepoName(id), HANDOFF_PATH),
    readHandoffCached,
    writeHandoff: async (id, log, sha, message) => {
      await writeJson(clientRepoName(id), HANDOFF_PATH, log, { sha, message });
      dropHandoff(id);
    },
    readLegacyAuth: (id) => readJson<unknown>(clientRepoName(id), LEGACY_AUTH_PATH),
    deleteLegacyAuth: (id, sha, message) => deleteFile(clientRepoName(id), LEGACY_AUTH_PATH, { sha, message }),
    readIndex: () => readJson<unknown>(appRepo(), CLIENT_INDEX_PATH),
    writeIndex: async (items, sha, message) => {
      await writeJson(appRepo(), CLIENT_INDEX_PATH, items, { sha, message });
    },
    invalidateIndex: () => revalidateTag(CLIENT_INDEX_TAG, { expire: 0 }),
    deleteRepo: async (id) => {
      await deleteClientRepo(id);
      dropHandoff(id);
    },
    log: (message) => console.error(message),
  };
}

/* --- uygulama repo'sundaki kimlik listesi --- */

/**
 * Listedeki kimlikler, önbellekli. Herkese açık giriş ucu bilinmeyen kimlikleri GitHub'a
 * gitmeden reddeder: rastgele kimlikle gelen istekler saatlik istek sınırını tüketemez.
 * Liste her yazıldığında önbellek düşer.
 */
const knownIds = unstable_cache(async () => (await core.readIndex(store())).items.map((item) => item.id), ['client-index'], {
  tags: [CLIENT_INDEX_TAG],
  revalidate: 300,
});

export async function isKnownClient(id: string): Promise<boolean> {
  return (await knownIds()).includes(id);
}

/** Listedeki kimlikler ve durumları, önbellekli (Genel bakış'ın bildirimleri; liste her yazıldığında düşer). */
export const cachedClientIndex: () => Promise<ClientIndexEntry[]> = unstable_cache(async () => (await core.readIndex(store())).items, ['client-index-items'], {
  tags: [CLIENT_INDEX_TAG],
  revalidate: 300,
});

/* --- danışanın kendi repo'su --- */

/**
 * PT ekranları için (istek başına bir kez okunur: danışan çatısı ve sayfa aynı kaydı paylaşır):
 * kayıt, ya da listede olup okunamayan danışanın sorunu (repo dışarıdan
 * silinmiş, kayıt bozuk). İkincisinde sayfa 404 vermez; PT kimliği yazarak listeden siler.
 * Listede de yoksa null (gerçekten yok).
 */
export const loadClient = cache(async function loadClient(
  id: string,
): Promise<{ ok: true; client: Client } | { ok: false; problem: string } | null> {
  const locale = await getLocale();
  let problem = ptClientsMessages(locale).errors.repoOrRecordNotFound;
  try {
    const stored = await readClient(id);
    if (stored) return { ok: true, client: stored.client };
  } catch (error) {
    if (!(error instanceof GithubError && error.status === 500)) throw error;
    problem = error.localized(locale);
  }
  return (await isKnownClient(id)) ? { ok: false, problem } : null;
});

export async function readInvite(id: string): Promise<{ invite: Invite; sha: string } | null> {
  return core.parseInvite(await readJson<unknown>(clientRepoName(id), INVITE_PATH));
}

export type ClientSummary =
  | { id: string; status: ClientStatus; ok: true; client: Client }
  /** Kimlik listede ama repo'su okunamadı (silinmiş ya da bozuk). */
  | { id: string; status: ClientStatus; ok: false; problem: string };

export async function listClients(): Promise<ClientSummary[]> {
  const locale = await getLocale();
  const t = ptClientsMessages(locale).errors;
  const { items } = await core.readIndex(store());
  const summaries = await Promise.all(
    items.map(async ({ id, status }): Promise<ClientSummary> => {
      const entry = { id, status };
      try {
        const stored = await readClient(entry.id);
        if (stored) return { ...entry, ok: true, client: stored.client };
        return { ...entry, ok: false, problem: t.recordNotFound };
      } catch (error) {
        return { ...entry, ok: false, problem: error instanceof GithubError ? error.localized(locale) : t.recordUnreadable };
      }
    }),
  );
  return summaries.sort((a, b) =>
    a.ok && b.ok ? a.client.name.localeCompare(b.client.name, 'tr') : Number(b.ok) - Number(a.ok),
  );
}

/* --- oluşturma, güncelleme, silme --- */

/**
 * Yeni danışan: özel repo açılır, kayıt yazılır; başlangıç şablonu seçildiyse program da
 * aynı adımda yazılır. Herhangi biri yazılamazsa repo silinir — ya hepsi ya hiçbiri.
 */
export async function createClient(input: ClientInput, options: { program?: ProgramState } = {}): Promise<string> {
  // Çakışan e-posta repo açılmadan reddedilir.
  if (input.signInEmail) await core.assertSignInEmailFree(store(), input.signInEmail);
  let id = newClientId();
  // 36⁸ uzayında çakışma pratikte olmaz; yine de var olan bir repo'nun üzerine gidilmez.
  if (await clientRepoExists(id)) id = newClientId();

  await createClientRepo(id);
  const now = new Date().toISOString();
  const client: Client = {
    id,
    name: input.name,
    ...(input.note ? { note: input.note } : {}),
    ...trainingOf(input),
    ...heartRateOf(input),
    createdAt: now,
    status: 'active',
    modules: { ...(input.aiEnabled !== undefined ? { ai: { enabled: input.aiEnabled } } : {}), health: nextHealthModule(null, { enabled: input.healthEnabled, fields: input.healthFields }, now) },
    consents: {},
    access: { version: 1 },
    ...(input.signInEmail ? { signIn: { email: input.signInEmail } } : {}),
    visibleTo: [],
  };

  try {
    // Repo yeni açıldı: içerik ucu kısa bir süre 404/409 verebilir, ilk yazma birkaç kez denenir. 404'te
    // kurulum anahtarı (uygulama modu) bir kez yenilenir: repo açılmadan alınmış anahtar onu görmeyebilir.
    await writeToFreshRepo(() => writeClient(client, undefined, 'Danışan kaydı oluşturuldu'), sleep, refreshInstallationToken);
    if (options.program) {
      await writeProgramFile(id, options.program, { message: commitMessage('create', options.program.log[0]?.changes ?? []) });
    }
    // Listeye YALNIZ kimlik, durum ve giriş hesabının anahtarlı özeti girer (SPEC §3).
    await core.putInIndex(store(), client);
  } catch (error) {
    // Yarım kalan kayıt öksüz repo bırakmasın: repo'da henüz yalnız bu kayıt (ve program) var.
    await deleteClientRepo(id).catch(() => undefined);
    throw error;
  }
  return id;
}

/** PT'nin düzenlemesi (ad, not, durum, nabız sınırları, sağlık modülü); bkz. `clients-core.ts`. */
export async function updateClient(id: string, input: ClientInput): Promise<void> {
  await core.updateClient(store(), id, input);
}

/** Danışanı ve bütün verisini kalıcı siler (repo dahil). */
export async function deleteClient(id: string): Promise<void> {
  await core.deleteClient(store(), id);
}

/* --- davet ve erişim --- */

/** Yeni davet kodu; eskisi anında geçersiz olur. Kod yalnız bu yanıtta var. */
export async function issueInvite(id: string): Promise<{ code: string; expiresAt: string }> {
  return core.issueInvite(store(), id);
}

/** Daveti kullanır (deneme sayılır, sonra karşılaştırılır); bkz. `clients-core.ts`. */
export async function redeemInvite(id: string, code: string): ReturnType<typeof core.redeemInvite> {
  return core.redeemInvite(store(), id, code);
}

/** Danışanı her yerden çıkarır: açık oturumlar ve bekleyen aktarım anahtarları düşer, bekleyen davet iptal olur. */
export async function revokeAccess(id: string): Promise<void> {
  await core.revokeAccess(store(), id);
}

/** Aktarım anahtarını tek kez kullanır (ana ekran uygulamasının ilk açılışı); bkz. `clients-core.ts`. */
export async function consumeHandoff(handoff: Handoff): ReturnType<typeof core.consumeHandoff> {
  return core.consumeHandoff(store(), handoff);
}

/** Doğrulanmış Google / Apple kimliğiyle giriş; bkz. `clients-core.ts`. Kayıtsız hesap önbellekli listeden reddedilir. */
export async function signInClient(identity: Identity): ReturnType<typeof core.signInClient> {
  return core.signInClient(store(), await cachedClientIndex(), identity);
}

/** Danışan çıkış yaptı: bekleyen aktarım anahtarları kapanır; bkz. `clients-core.ts`. GitHub'a ulaşılamazsa fırlatır. */
export async function endHandoffs(id: string): Promise<void> {
  await core.endHandoffs(store(), id);
}

/** PT bildirimleri okudu: `inbox.seenAt` (Genel bakış, "Tümünü okundu say"). Kayıt yoksa false. */
export async function markNoticesSeen(id: string, at: Date): Promise<boolean> {
  return core.markNoticesSeen(store(), id, at);
}

/** Danışanın sağlık onayı ya da onayı geri çekmesi. */
export async function setHealthConsent(
  id: string,
  decision: { granted: boolean; fields: HealthField[]; version: string; locale?: Locale },
): Promise<Client> {
  return core.setHealthConsent(store(), id, decision);
}
