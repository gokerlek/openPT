import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { accessState, canRecordHealth, clientSessionValid, healthConsentState, inviteStatus } from './client-status.ts';
import {
  consumeHandoff,
  deleteClient,
  endHandoffs,
  issueInvite,
  markNoticesSeen,
  parseInvite,
  redeemInvite,
  revokeAccess,
  setHealthConsent,
  updateClient,
} from './clients-core.ts';
import { APP_REPO, clientRepo, clientStore, fakeClock, fakeGithub, INDEX_PATH, seedClient } from './fake-github.ts';
import { GithubError } from './github/errors.ts';
import type { Handoff } from './handoff.ts';
import { measurementLock } from './measurement-log.ts';
import { HEALTH_CONSENT_VERSION, type Client, type ClientInput, type HealthField } from './schemas/client.ts';

function world() {
  const gh = fakeGithub();
  const clock = fakeClock();
  gh.addRepo(APP_REPO);
  gh.put(APP_REPO, INDEX_PATH, []);
  const clients = clientStore(gh, clock);
  const record = async (id: string) => {
    const stored = await clients.store.readClient(id);
    assert.ok(stored, 'kayıt olmalıydı');
    return stored.client;
  };
  const invite = async (id: string) => parseInvite(await clients.store.readInvite(id))?.invite ?? null;
  return {
    gh,
    clock,
    ...clients,
    record,
    invite,
    /** PT ekranındaki giriş rozeti. */
    badge: async (id: string) => accessState((await record(id)).access, await invite(id), clock.now()),
    indexStatus: (id: string) => (gh.get(APP_REPO, INDEX_PATH) as { id: string; status: string }[]).find((row) => row.id === id)?.status,
  };
}

/** PT'nin formu, kayıttaki değerlerle; değişenler üstüne yazılır. */
function form(client: Client, change: Partial<ClientInput> = {}): ClientInput {
  return {
    name: client.name,
    note: client.note ?? '',
    status: client.status,
    healthEnabled: client.modules.health.enabled,
    healthFields: client.modules.health.fields,
    ...change,
  };
}

describe('davet: erişim kapatılmadan önce üretilmiş kod (SPEC §5)', () => {
  test('dosyası silinememiş olsa da oturum açmaz, deneme de sayılmaz; kapatmadan sonra üretilen kod açar', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const { code } = await issueInvite(w.store, client.id);
    w.clock.advance(1);
    // Eski sıradan kalmış yarım kapatma: kuşak arttı ve an yazıldı, davet dosyası duruyor.
    const stored = await w.store.readClient(client.id);
    assert.ok(stored);
    const access = { ...stored.client.access, version: 2, revokedAt: w.clock.now().toISOString() };
    await w.store.writeClient({ ...stored.client, access }, stored.sha, 'yarım kapatma');
    assert.equal(inviteStatus(await w.invite(client.id), w.clock.now()), 'pending');

    assert.deepEqual(await redeemInvite(w.store, client.id, code), { ok: false, reason: 'none' });
    assert.equal((await w.invite(client.id))?.attempts, 0);
    assert.equal(await w.badge(client.id), 'revoked');

    w.clock.advance(1);
    const fresh = await issueInvite(w.store, client.id);
    const joined = await redeemInvite(w.store, client.id, fresh.code);
    assert.ok(joined.ok);
    assert.equal(joined.client.access.version, 2);
    assert.equal(await w.badge(client.id), 'joined');
  });
});

describe('erişimi kapat: önce davet silinir, sonra kuşak artar', () => {
  test('(A) davet silindi, kuşak henüz artmadı: aradaki giriş "davet yok" alır', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const { code } = await issueInvite(w.store, client.id);
    w.clock.advance(1);
    let window: Awaited<ReturnType<typeof redeemInvite>> | null = null;
    w.gh.onNext('write', 'client.json', async () => {
      window = await redeemInvite(w.store, client.id, code);
    }, 'Danışanın erişimi kapatıldı');

    await revokeAccess(w.store, client.id);
    assert.deepEqual(window, { ok: false, reason: 'none' });
    assert.equal((await w.record(client.id)).access.version, 2);
    assert.equal(await w.badge(client.id), 'revoked');
  });

  test('(B) davet okundu, silinmeden kod kullanıldı: kapatma düşer, yeniden denenince açılan oturum da düşer', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const { code } = await issueInvite(w.store, client.id);
    w.clock.advance(1);
    let window: Awaited<ReturnType<typeof redeemInvite>> | null = null;
    w.gh.onNext('delete', 'invite.json', async () => {
      window = await redeemInvite(w.store, client.id, code);
    });

    await assert.rejects(revokeAccess(w.store, client.id), (error) => error instanceof GithubError && error.status === 409);
    const joined = window as Awaited<ReturnType<typeof redeemInvite>> | null;
    assert.ok(joined?.ok, 'pencerede giriş');
    // Kapatma hiçbir şey değiştirmedi: rozet ile sunucu aynı şeyi söyler (danışan içeride).
    assert.equal(await w.badge(client.id), 'joined');
    assert.equal(clientSessionValid(await w.record(client.id), joined.client.access.version), true);

    w.clock.advance(1);
    await revokeAccess(w.store, client.id);
    assert.equal(clientSessionValid(await w.record(client.id), joined.client.access.version), false);
    assert.equal(await w.badge(client.id), 'revoked');
  });

  for (const status of [409, 403, 502]) {
    test(`davet silme ${status} alırsa kuşak artmaz, rozet "bekliyor" kalır; yeniden deneme tamamlar`, async () => {
      const w = world();
      const client = seedClient(w.gh, w.clock);
      const { code } = await issueInvite(w.store, client.id);
      w.clock.advance(1);
      w.gh.failNext('delete', 'invite.json', status);

      await assert.rejects(revokeAccess(w.store, client.id), (error) => error instanceof GithubError && error.status === status);
      assert.equal((await w.record(client.id)).access.version, 1);
      assert.equal(await w.badge(client.id), 'pending');

      w.clock.advance(1);
      await revokeAccess(w.store, client.id);
      assert.equal((await w.record(client.id)).access.version, 2);
      assert.equal(await w.invite(client.id), null);
      assert.equal(await w.badge(client.id), 'revoked');
      assert.deepEqual(await redeemInvite(w.store, client.id, code), { ok: false, reason: 'none' });
    });
  }
});

describe('aktarım anahtarı tek kullanımlık (handoff.json, sha kilidi)', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  let counter = 0;
  const handoffOf = (w: ReturnType<typeof world>, clientId: string, accessVersion = 1): Handoff => ({
    clientId,
    accessVersion,
    digest: `d${String((counter += 1)).padStart(42, '0')}`,
    issuedAt: w.clock.now().toISOString(),
    expiresAt: new Date(w.clock.now().getTime() + 7 * DAY_MS).toISOString(),
  });
  const log = (w: ReturnType<typeof world>, id: string) => w.gh.get(clientRepo(id), 'handoff.json') as { used: { digest: string }[] } | undefined;

  test('ilk kullanım açar ve yalnız nonce özetini yazar; ikinci kullanım açmaz', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const handoff = handoffOf(w, client.id);
    const first = await consumeHandoff(w.store, handoff);
    assert.ok(first.ok);
    assert.equal(first.client.id, client.id);
    assert.deepEqual(log(w, client.id), { used: [{ digest: handoff.digest, expiresAt: handoff.expiresAt, accessVersion: 1 }] });
    assert.deepEqual(await consumeHandoff(w.store, handoff), { ok: false, reason: 'used' });
    assert.equal(log(w, client.id)?.used.length, 1);
    assert.ok(w.gh.calls.some((call) => call === `write ${clientRepo(client.id)}/handoff.json Aktarım anahtarı kullanıldı`));
  });

  test('"Erişimi kapat" bekleyen anahtarı geçersiz kılar; arşivdeki ve silinmiş danışan da açmaz', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const pending = handoffOf(w, client.id);
    await revokeAccess(w.store, client.id);
    assert.deepEqual(await consumeHandoff(w.store, pending), { ok: false, reason: 'closed' });
    assert.equal(log(w, client.id), undefined, 'hiçbir şey yazılmaz');
    assert.ok((await consumeHandoff(w.store, handoffOf(w, client.id, 2))).ok, 'yeni kuşağın anahtarı açar');

    await updateClient(w.store, client.id, form(await w.record(client.id), { status: 'archived' }));
    assert.deepEqual(await consumeHandoff(w.store, handoffOf(w, client.id, 2)), { ok: false, reason: 'closed' });
    await deleteClient(w.store, client.id);
    assert.deepEqual(await consumeHandoff(w.store, handoffOf(w, client.id, 2)), { ok: false, reason: 'closed' });
  });

  test('aynı anahtar iki cihazdan aynı anda: yalnız biri açar', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const handoff = handoffOf(w, client.id);
    const results = await Promise.all([consumeHandoff(w.store, handoff), consumeHandoff(w.store, handoff)]);
    assert.equal(results.filter((result) => result.ok).length, 1, JSON.stringify(results));
    assert.deepEqual(results.find((result) => !result.ok), { ok: false, reason: 'used' });
    assert.equal(log(w, client.id)?.used.length, 1);
  });

  test('iki ayrı anahtar aynı anda: çakışan taze okuyup bir kez daha yazar, ikisi de açar', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const results = await Promise.all([consumeHandoff(w.store, handoffOf(w, client.id)), consumeHandoff(w.store, handoffOf(w, client.id))]);
    assert.deepEqual(results.map((result) => result.ok), [true, true]);
    assert.equal(log(w, client.id)?.used.length, 2);
  });

  test('kullanılmış anahtarın tekrarı önbellekten reddedilir: GitHub\'a gitmez', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const handoff = handoffOf(w, client.id);
    assert.ok((await consumeHandoff(w.store, handoff)).ok);
    assert.deepEqual(await consumeHandoff(w.store, handoff), { ok: false, reason: 'used' }, 'önbelleği doldurur');
    const calls = w.gh.calls.length;
    for (let index = 0; index < 50; index += 1) assert.deepEqual(await consumeHandoff(w.store, handoff), { ok: false, reason: 'used' });
    assert.equal(w.gh.calls.length, calls);
  });

  test('bozuk handoff.json üzerine yazılmaz: anahtar açmaz, sebep günlüğe (özet yazılmaz)', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    w.gh.put(clientRepo(client.id), 'handoff.json', { used: 'bozuk' });
    const handoff = handoffOf(w, client.id);
    assert.deepEqual(await consumeHandoff(w.store, handoff), { ok: false, reason: 'unreadable' });
    assert.deepEqual(log(w, client.id), { used: 'bozuk' });
    assert.equal(w.logs.length, 1);
    assert.match(w.logs[0] ?? '', /handoff\.json/);
    assert.equal(w.logs[0]?.includes(handoff.digest), false);
  });

  test('çıkış bekleyen anahtarları kapatır (sha kilidiyle, kullanılmış listesi korunur); sonra üretilen açar', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const used = handoffOf(w, client.id);
    assert.ok((await consumeHandoff(w.store, used)).ok);
    const pending = handoffOf(w, client.id);
    w.clock.advance(1);
    await endHandoffs(w.store, client.id);
    assert.deepEqual(log(w, client.id), {
      used: [{ digest: used.digest, expiresAt: used.expiresAt, accessVersion: 1 }],
      notBefore: w.clock.now().toISOString(),
    });
    assert.deepEqual(await consumeHandoff(w.store, pending), { ok: false, reason: 'signedOut' });
    w.clock.advance(1);
    assert.ok((await consumeHandoff(w.store, handoffOf(w, client.id))).ok);
  });

  test('çıkış ile anahtarın kullanımı yarışırsa çıkış taze okuyup yeniden yazar; çıkış anı kaybolmaz', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    w.clock.advance(1);
    let spent: Awaited<ReturnType<typeof consumeHandoff>> | null = null;
    const racing = handoffOf(w, client.id);
    w.gh.onNext('write', 'handoff.json', async () => {
      spent = await consumeHandoff(w.store, racing);
    }, 'Danışan çıkış yaptı: bekleyen aktarım anahtarları kapandı');
    await endHandoffs(w.store, client.id);
    assert.ok((spent as Awaited<ReturnType<typeof consumeHandoff>> | null)?.ok, 'yarışta önce yazan anahtar açtı');
    assert.equal((log(w, client.id) as { notBefore?: string }).notBefore, w.clock.now().toISOString());
    assert.equal(log(w, client.id)?.used.length, 1);
  });

  test('GitHub hatası yukarı çıkar ("yeni kare kod iste" denmez); anahtar harcanmamış kalır', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const handoff = handoffOf(w, client.id);
    w.gh.failNext('write', 'handoff.json', 502);
    await assert.rejects(consumeHandoff(w.store, handoff), (error) => error instanceof GithubError && error.status === 502);
    assert.ok((await consumeHandoff(w.store, handoff)).ok, 'yeniden denenince açar');
  });
});

describe('danışan listesi: durum kayıtla aynı kalır', () => {
  test('liste yazılamazsa hata PT\'ye döner; aynı formu yeniden kaydetmek listeyi düzeltir', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    w.gh.failNext('write', INDEX_PATH, 403);
    await assert.rejects(updateClient(w.store, client.id, form(client, { status: 'archived' })), (error) => error instanceof GithubError && error.status === 403);
    assert.equal((await w.record(client.id)).status, 'archived');
    assert.equal(w.indexStatus(client.id), 'active');

    await updateClient(w.store, client.id, form(client, { status: 'archived' }));
    assert.equal(w.indexStatus(client.id), 'archived');
    assert.equal(w.invalidations(), 1);
  });

  test('durum değişmediyse liste okunamasa da düzenleme kaydedilir; sebep günlüğe, kişisel veri yazılmaz', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    w.gh.failNext('read', INDEX_PATH, 502);
    await updateClient(w.store, client.id, form(client, { name: 'Ayşe Demir-Kaya' }));
    assert.equal((await w.record(client.id)).name, 'Ayşe Demir-Kaya');
    assert.equal(w.logs.length, 1);
    assert.match(w.logs[0] ?? '', /data\/clients\.json.*502/);
    assert.equal(w.logs[0]?.includes('Ayşe'), false);
  });

  test('durum değiştiyse liste hatası PT\'ye döner (kayıt yazılmış olsa da)', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    w.gh.failNext('read', INDEX_PATH, 502);
    await assert.rejects(updateClient(w.store, client.id, form(client, { status: 'paused' })), (error) => error instanceof GithubError && error.status === 502);
    assert.equal((await w.record(client.id)).status, 'paused');
    assert.deepEqual(w.logs, []);
  });

  test('durum ve liste aynıysa liste yazılmaz', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    await updateClient(w.store, client.id, form(client, { note: 'Hedef: 5 km' }));
    assert.equal(w.gh.count(`write ${APP_REPO}/${INDEX_PATH}`), 0);
  });

  test('durumun anı yalnız durum değişince yazılır (duraklatmadan dönüşte kaçan gün penceresi)', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    await updateClient(w.store, client.id, form(client, { note: 'Hedef: 5 km' }));
    assert.equal((await w.record(client.id)).statusChangedAt, undefined);
    w.clock.advance(1);
    await updateClient(w.store, client.id, form(client, { status: 'paused' }));
    const paused = w.clock.now().toISOString();
    assert.equal((await w.record(client.id)).statusChangedAt, paused);
    w.clock.advance(1);
    await updateClient(w.store, client.id, form(client, { status: 'paused', name: 'Ayşe Demir-Kaya' }));
    assert.equal((await w.record(client.id)).statusChangedAt, paused);
    w.clock.advance(1);
    await updateClient(w.store, client.id, form(client, { status: 'active' }));
    assert.equal((await w.record(client.id)).statusChangedAt, w.clock.now().toISOString());
  });

  test('antrenman geçmişi kayda yazılır; formda gelmezse kayıttaki kalır (öneri tabanı, açık soru 4)', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    await updateClient(w.store, client.id, form(client, { trainingExperience: 'six_months' }));
    assert.deepEqual((await w.record(client.id)).training, { experience: 'six_months' });
    await updateClient(w.store, client.id, form(client, { name: 'Ayşe Demir-Kaya' }));
    assert.deepEqual((await w.record(client.id)).training, { experience: 'six_months' });
    await updateClient(w.store, client.id, form(client, { trainingExperience: 'new' }));
    assert.deepEqual((await w.record(client.id)).training, { experience: 'new' });
  });

  test('nabız sınırları kayda yazılır; boşaltılınca otomatiğe döner, formda gelmezse kayıttaki kalır (eski kayıt etkilenmez)', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    await updateClient(w.store, client.id, form(client, { name: 'Ayşe Demir-Kaya' }));
    assert.equal('heartRate' in (await w.record(client.id)), false);
    await updateClient(w.store, client.id, form(client, { heartRecovery: 115, heartAlert: 165 }));
    assert.deepEqual((await w.record(client.id)).heartRate, { recovery: 115, alert: 165 });
    await updateClient(w.store, client.id, form(client, { note: 'Tansiyon' }));
    assert.deepEqual((await w.record(client.id)).heartRate, { recovery: 115, alert: 165 });
    await updateClient(w.store, client.id, form(client, { heartRecovery: null, heartAlert: null }));
    assert.equal('heartRate' in (await w.record(client.id)), false);
  });
});

describe('sağlık onayı: modül kapatılıp açılınca yeniden sorulur (SPEC §4, §9.4)', () => {
  const FIELDS: HealthField[] = ['conditions', 'measurements'];

  async function consented() {
    const w = world();
    const client = seedClient(w.gh, w.clock, {
      modules: { health: { enabled: true, fields: FIELDS, enabledAt: w.clock.now().toISOString() } },
    });
    w.clock.advance(60);
    await setHealthConsent(w.store, client.id, { granted: true, fields: FIELDS, version: HEALTH_CONSENT_VERSION });
    assert.equal(healthConsentState(await w.record(client.id)), 'granted');
    w.clock.advance(60);
    return { w, client };
  }

  test('kapat → aç: onay silinmez ama "yenilenecek", kayıt tutulmaz; danışan onaylayınca yeniden açılır', async () => {
    const { w, client } = await consented();
    await updateClient(w.store, client.id, form(client, { healthEnabled: false, healthFields: [] }));
    const off = await w.record(client.id);
    assert.equal(healthConsentState(off), 'off');
    assert.equal(off.consents.health?.granted, true, 'geçmiş kalır');

    w.clock.advance(60);
    await updateClient(w.store, client.id, form(client, { healthEnabled: true, healthFields: FIELDS }));
    const on = await w.record(client.id);
    // PT rozeti (dashboard/clients), danışanın /me kartı ve ölçüm kilidi aynı hesaptan okur.
    assert.equal(healthConsentState(on), 'outdated');
    assert.equal(canRecordHealth(on, 'measurements'), false);
    assert.equal(measurementLock(on), 'outdated');

    w.clock.advance(60);
    await setHealthConsent(w.store, client.id, { granted: true, fields: FIELDS, version: HEALTH_CONSENT_VERSION });
    const renewed = await w.record(client.id);
    assert.equal(healthConsentState(renewed), 'granted');
    assert.equal(canRecordHealth(renewed, 'measurements'), true);
  });

  test('parça çıkarmak onayı bozmaz; çıkarılan parça geri eklenince yeniden sorulur', async () => {
    const { w, client } = await consented();
    await updateClient(w.store, client.id, form(client, { healthFields: ['conditions'] }));
    assert.equal(healthConsentState(await w.record(client.id)), 'granted');

    w.clock.advance(60);
    await updateClient(w.store, client.id, form(client, { healthFields: FIELDS }));
    const readded = await w.record(client.id);
    assert.equal(healthConsentState(readded), 'outdated');
    assert.equal(canRecordHealth(readded, 'conditions'), false);
  });

  test('kapsamı değiştirmeyen kayıt (ad, durum) onayı bozmaz', async () => {
    const { w, client } = await consented();
    await updateClient(w.store, client.id, form(client, { name: 'Ayşe Kaya', status: 'paused' }));
    assert.equal(healthConsentState(await w.record(client.id)), 'granted');
  });

  test('reddetmiş danışan kapatıp açınca da "onay verilmedi" kalır', async () => {
    const { w, client } = await consented();
    await setHealthConsent(w.store, client.id, { granted: false, fields: [], version: HEALTH_CONSENT_VERSION });
    await updateClient(w.store, client.id, form(client, { healthEnabled: false, healthFields: [] }));
    w.clock.advance(60);
    await updateClient(w.store, client.id, form(client, { healthEnabled: true, healthFields: FIELDS }));
    assert.equal(healthConsentState(await w.record(client.id)), 'declined');
  });
});

describe('katılım: kare kod tek başına açar; eski şifre düzeninin alanları kayıttan düşer (SPEC §5)', () => {
  test('katılım anı yazılamazsa giriş yine geçerli, sebep günlüğe (kod yazılmaz)', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const { code } = await issueInvite(w.store, client.id);
    w.gh.failNext('write', 'client.json', 502, 'Danışan giriş yaptı');
    const joined = await redeemInvite(w.store, client.id, code);
    assert.ok(joined.ok);
    assert.equal(clientSessionValid(await w.record(client.id), joined.client.access.version), true);
    assert.equal(w.logs.length, 1);
    assert.match(w.logs[0] ?? '', /client\.json.*502/);
    assert.equal(w.logs[0]?.includes(code), false);
  });

  test('eski kayıttaki şifre alanları okunur, katılımda ve "Erişimi kapat"ta kayıttan düşer', async () => {
    const w = world();
    const legacy = { passwordSetAt: '2026-09-01T10:00:00.000Z', loginLockedAt: '2026-09-02T10:00:00.000Z' };
    const client = seedClient(w.gh, w.clock, { access: { version: 1, lastJoinAt: '2026-08-01T10:00:00.000Z', ...legacy } });
    assert.equal((await w.record(client.id)).access.passwordSetAt, legacy.passwordSetAt, 'eski kayıt hata vermez');

    const { code } = await issueInvite(w.store, client.id);
    assert.ok((await redeemInvite(w.store, client.id, code)).ok);
    const joined = (await w.record(client.id)).access;
    assert.equal('passwordSetAt' in joined || 'loginLockedAt' in joined, false);

    w.gh.put(clientRepo(client.id), 'client.json', { ...(await w.record(client.id)), access: { ...joined, ...legacy } });
    await revokeAccess(w.store, client.id);
    const revoked = (await w.record(client.id)).access;
    assert.equal('passwordSetAt' in revoked || 'loginLockedAt' in revoked, false);
  });

  test('eski auth.json (şifre özeti) katılımda, "Erişimi kapat"ta ve arşivde silinir; hiç okunup kullanılmaz', async () => {
    const legacyAuth = { kdf: 2, passwordHash: 'x', salt: 'y' };
    for (const step of ['join', 'revoke', 'archive'] as const) {
      const w = world();
      const client = seedClient(w.gh, w.clock);
      w.gh.put(clientRepo(client.id), 'auth.json', legacyAuth);
      if (step === 'join') {
        const { code } = await issueInvite(w.store, client.id);
        assert.ok((await redeemInvite(w.store, client.id, code)).ok);
      } else if (step === 'revoke') {
        await revokeAccess(w.store, client.id);
      } else {
        await updateClient(w.store, client.id, form(client, { status: 'archived' }));
      }
      assert.equal(w.gh.get(clientRepo(client.id), 'auth.json'), undefined, step);
      assert.ok(w.gh.calls.includes(`delete ${clientRepo(client.id)}/auth.json Eski şifre özeti silindi`), step);
    }
  });

  test('eski auth.json silinemezse katılım ve "Erişimi kapat" yine olur; sebep günlüğe', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    w.gh.put(clientRepo(client.id), 'auth.json', { kdf: 2 });
    const { code } = await issueInvite(w.store, client.id);
    w.gh.failNext('delete', 'auth.json', 502);
    assert.ok((await redeemInvite(w.store, client.id, code)).ok);
    w.gh.failNext('delete', 'auth.json', 502);
    await revokeAccess(w.store, client.id);
    assert.equal((await w.record(client.id)).access.version, 2);
    assert.equal(w.logs.length, 2);
    for (const line of w.logs) assert.match(line, /auth\.json.*502/);
  });
});

describe('arşivlemek erişimi kapatır: yeniden aktif olan danışan yeni kare kodla girer (SPEC §5)', () => {
  test('arşivde kuşak artar, an yazılır, bekleyen davet silinir; aktife dönünce eski oturum açmaz', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const { code } = await issueInvite(w.store, client.id);
    w.clock.advance(1);
    await updateClient(w.store, client.id, form(client, { status: 'archived' }));
    const archived = await w.record(client.id);
    assert.equal(archived.access.version, 2);
    assert.equal(archived.access.revokedAt, w.clock.now().toISOString());
    assert.equal(await w.invite(client.id), null, 'bekleyen davet silindi');
    assert.equal(await w.badge(client.id), 'revoked');

    w.clock.advance(1);
    await updateClient(w.store, client.id, form(archived, { status: 'active' }));
    const active = await w.record(client.id);
    assert.equal(active.access.version, 2, 'aktife dönmek kuşağı geri almaz');
    assert.equal(clientSessionValid(active, 1), false, 'arşivden önceki oturum açmaz');
    assert.deepEqual(await redeemInvite(w.store, client.id, code), { ok: false, reason: 'none' });
    const fresh = await issueInvite(w.store, client.id);
    const joined = await redeemInvite(w.store, client.id, fresh.code);
    assert.ok(joined.ok);
    assert.equal(clientSessionValid(await w.record(client.id), 2), true);
  });

  test('zaten arşivdeki danışanı yeniden kaydetmek kuşağı bir daha artırmaz; davet silinemezse hiçbir şey değişmez', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    await updateClient(w.store, client.id, form(client, { status: 'archived' }));
    await updateClient(w.store, client.id, form(await w.record(client.id), { name: 'Yeni Ad' }));
    assert.equal((await w.record(client.id)).access.version, 2);

    const other = seedClient(w.gh, w.clock);
    await issueInvite(w.store, other.id);
    w.gh.failNext('delete', 'invite.json', 502);
    await assert.rejects(updateClient(w.store, other.id, form(other, { status: 'archived' })), (error) => error instanceof GithubError && error.status === 502);
    const unchanged = await w.record(other.id);
    assert.equal(unchanged.status, 'active');
    assert.equal(unchanged.access.version, 1);
  });
});

describe('bildirimler okundu (Genel bakış, tasarım §4.6)', () => {
  test('inbox.seenAt yazılır, yalnız ileri gider; öteki alanlar değişmez; kayıt yoksa false', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const first = new Date('2026-09-26T10:00:00.000Z');
    assert.equal(await markNoticesSeen(w.store, client.id, first), true);
    const seen = await w.record(client.id);
    assert.deepEqual(seen.inbox, { seenAt: first.toISOString() });
    assert.deepEqual({ ...seen, inbox: undefined }, { ...client, inbox: undefined });
    const writes = w.gh.count(`write ${clientRepo(client.id)}/client.json`);
    // Eski sekmeden gelen daha eski an okunmamış yapmaz, yazmaz da.
    assert.equal(await markNoticesSeen(w.store, client.id, new Date('2026-09-25T10:00:00.000Z')), true);
    assert.equal(w.gh.count(`write ${clientRepo(client.id)}/client.json`), writes);
    assert.deepEqual((await w.record(client.id)).inbox, { seenAt: first.toISOString() });
    assert.equal(await markNoticesSeen(w.store, 'c_yokyokyok', first), false);
  });

  test('aynı anda başka yazma (danışanın onayı) çakışırsa taze okuyup bir kez daha', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    w.gh.failNext('write', 'client.json', 409, 'Bildirimler okundu');
    assert.equal(await markNoticesSeen(w.store, client.id, new Date('2026-09-26T10:00:00.000Z')), true);
    assert.equal((await w.record(client.id)).inbox?.seenAt, '2026-09-26T10:00:00.000Z');
  });
});
