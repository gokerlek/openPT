import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as v from 'valibot';
import { accessState, clientSessionValid } from './client-status.ts';
import {
  assertSignInEmailFree,
  deleteClient,
  issueInvite,
  putInIndex,
  readIndex,
  revokeAccess,
  signInClient,
  SignInEmailTaken,
  updateClient,
} from './clients-core.ts';
import { APP_REPO, clientRepo, clientStore, fakeClock, fakeGithub, INDEX_PATH, seedClient } from './fake-github.ts';
import { GithubError } from './github/errors.ts';
import type { Identity } from './id-token.ts';
import { clientFormSchema, clientSchema, normalizeSignInEmail, type Client, type ClientInput } from './schemas/client.ts';

const EMAIL = 'ayse@example.com';

function world() {
  const gh = fakeGithub();
  const clock = fakeClock();
  gh.addRepo(APP_REPO);
  gh.put(APP_REPO, INDEX_PATH, []);
  const clients = clientStore(gh, clock);
  const { store } = clients;
  const record = async (id: string) => {
    const stored = await store.readClient(id);
    assert.ok(stored);
    return stored.client;
  };
  const save = async (id: string, change: Partial<ClientInput>) => updateClient(store, id, form(await record(id), change));
  let serial = 0;
  const identity = (change: Partial<Identity> = {}): Identity => ({
    provider: 'google',
    subject: 'g-1',
    email: EMAIL,
    digest: String((serial += 1)).padStart(43, 'A'),
    issuedAt: clock.now().toISOString(),
    expiresAt: new Date(clock.now().getTime() + 3_600_000).toISOString(),
    ...change,
  });
  const signIn = async (who: Identity = identity()) => signInClient(store, (await readIndex(store)).items, who);
  const registered = async (email = EMAIL) => {
    const client = seedClient(gh, clock);
    await save(client.id, { signInEmail: email });
    return client;
  };
  const row = (id: string) => (gh.get(APP_REPO, INDEX_PATH) as { id: string; status: string; signIn?: Record<string, string> }[]).find((item) => item.id === id);
  return { gh, clock, ...clients, record, save, identity, signIn, registered, row };
}

function form(client: Client, change: Partial<ClientInput>): ClientInput {
  return {
    name: client.name,
    note: client.note ?? '',
    status: client.status,
    healthEnabled: client.modules.health.enabled,
    healthFields: client.modules.health.fields,
    ...change,
  };
}

const UNREGISTERED = { ok: false, reason: 'unregistered' };

describe('giriş e-postası: yazım', () => {
  test('küçük harf dilden bağımsız: "I" → "i"; noktasız ı, noktalı İ ve benzer harfler e-posta değildir', () => {
    assert.equal(normalizeSignInEmail(' ISIL.Demir@Example.COM '), 'isil.demir@example.com');
    for (const text of ['ışıl@example.com', 'İSİL@example.com', '\u212Aaan@example.com', 'ayse@', '', 'a b@example.com']) {
      assert.equal(normalizeSignInEmail(text), null, text);
    }
  });

  test('form: boş alan "kayıt yok", bozuk adres alan hatası, hiç gelmezse yok; eski kayıt geçerli kalır', () => {
    const base = { name: 'Ayşe', note: '', status: 'active', healthEnabled: false, healthFields: [] };
    assert.equal(v.parse(clientFormSchema, { ...base, signInEmail: '  ' }).signInEmail, '');
    assert.equal(v.parse(clientFormSchema, { ...base, signInEmail: 'AYSE@example.com' }).signInEmail, EMAIL);
    assert.equal(v.parse(clientFormSchema, base).signInEmail, undefined);
    assert.equal(v.safeParse(clientFormSchema, { ...base, signInEmail: 'ayşe@example.com' }).success, false);
    const w = world();
    assert.equal(v.is(clientSchema, seedClient(w.gh, w.clock)), true);
  });
});

describe('kayıt: e-posta danışanın repo\'sunda, listede yalnız anahtarlı özeti', () => {
  test('ilk kez yazmak oturumları kapatmaz; ortak listede okunur e-posta yok; özet sırla değişir', async () => {
    const w = world();
    const client = await w.registered();
    assert.deepEqual((await w.record(client.id)).signIn, { email: EMAIL });
    assert.equal((await w.record(client.id)).access.version, 1);
    assert.match(w.row(client.id)?.signIn?.email ?? '', /^[A-Za-z0-9_-]{43}$/);
    assert.equal(JSON.stringify(w.gh.get(APP_REPO, INDEX_PATH)).includes('ayse'), false);
    assert.equal(w.gh.calls.some((call) => call.includes('@')), false, 'commit iletilerinde e-posta yok');

    const other = clientStore(w.gh, w.clock, 'baska-sir-0123456789abcdef');
    const before = w.row(client.id)?.signIn?.email;
    await updateClient(other.store, client.id, form(await w.record(client.id), {}));
    assert.notEqual(w.row(client.id)?.signIn?.email, before, 'AUTH_SECRET değişince yeniden kaydetmek listeyi onarır');
  });

  test('aynı e-posta iki danışanda olamaz; reddedilen kayıt hiçbir şey değiştirmez', async () => {
    const w = world();
    await w.registered();
    const second = seedClient(w.gh, w.clock);
    const { sha } = (await w.store.readClient(second.id))!;
    await assert.rejects(w.save(second.id, { signInEmail: EMAIL, name: 'Başka Ad' }), SignInEmailTaken);
    assert.equal((await w.store.readClient(second.id))?.sha, sha);
    assert.equal(w.row(second.id)?.signIn, undefined);
    await assert.rejects(assertSignInEmailFree(w.store, EMAIL), (error) => error instanceof GithubError && error.status === 409);
    await assertSignInEmailFree(w.store, 'bos@example.com');
  });

  test('iki danışana aynı anda aynı e-posta: yalnız biri alır (sha kilidi)', async () => {
    const w = world();
    const a = seedClient(w.gh, w.clock);
    const b = seedClient(w.gh, w.clock);
    const results = await Promise.allSettled([w.save(a.id, { signInEmail: EMAIL }), w.save(b.id, { signInEmail: EMAIL })]);
    assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
    assert.equal([a, b].filter((client) => w.row(client.id)?.signIn).length, 1);
  });

  test('yeni danışanın satırı özetle yazılır, çakışırsa yazılmaz', async () => {
    const w = world();
    const first = await w.registered();
    const record = { ...(await w.record(first.id)), id: 'c_yeni1234' };
    await assert.rejects(putInIndex(w.store, record), SignInEmailTaken);
    await putInIndex(w.store, { ...record, signIn: { email: 'yeni@example.com' } });
    assert.ok(w.row('c_yeni1234')?.signIn?.email);
  });
});

describe('kayıtlı hesapla giriş', () => {
  test('ilk giriş hesabı bağlar, katılımı yazar ve kayıttaki kuşağı döner; ikincisi yalnız anahtarı harcar', async () => {
    const w = world();
    const client = await w.registered();
    const first = await w.signIn();
    assert.ok(first.ok);
    assert.equal(first.client.access.version, 1);
    const record = await w.record(client.id);
    assert.deepEqual(record.signIn, { email: EMAIL, google: 'g-1' });
    assert.equal(accessState(record.access, null, w.clock.now()), 'joined');
    const writes = w.gh.count(`write ${clientRepo(client.id)}/client.json`);
    assert.ok((await w.signIn()).ok);
    assert.equal(w.gh.count(`write ${clientRepo(client.id)}/client.json`), writes);
  });

  test('kayıtsız hesap danışan repo\'larına gitmez; doğrulanan e-posta tek ölçüt', async () => {
    const w = world();
    await w.registered();
    const calls = w.gh.calls.length;
    assert.deepEqual(await w.signIn(w.identity({ subject: 'x', email: 'yok@example.com' })), UNREGISTERED);
    assert.equal(w.gh.calls.length, calls + 1, 'yalnız listenin okunması');
  });

  test('bağlandıktan sonra hesap kimliği (sub) belirler: e-postası değişen girer, aynı e-postalı başka hesap giremez', async () => {
    const w = world();
    const client = await w.registered();
    await w.signIn();
    const moved = await w.signIn(w.identity({ email: 'yeni-adres@example.com' }));
    assert.ok(moved.ok && moved.client.id === client.id);
    assert.deepEqual(await w.signIn(w.identity({ subject: 'g-2' })), UNREGISTERED);
    assert.equal((await w.record(client.id)).signIn?.google, 'g-1');
  });

  test('Google ve Apple ayrı bağlanır', async () => {
    const w = world();
    const client = await w.registered();
    await w.signIn();
    assert.ok((await w.signIn(w.identity({ provider: 'apple', subject: 'a-1' }))).ok);
    assert.deepEqual((await w.record(client.id)).signIn, { email: EMAIL, google: 'g-1', apple: 'a-1' });
    assert.deepEqual(await w.signIn(w.identity({ provider: 'apple', subject: 'g-1' })), UNREGISTERED);
  });

  test('aynı anda ilk giriş: aynı hesap ikisinde de girer, farklı hesaplardan yalnız biri bağlanır', async () => {
    const same = world();
    await same.registered();
    const both = await Promise.all([same.signIn(), same.signIn()]);
    assert.deepEqual(both.map((result) => result.ok), [true, true]);

    const w = world();
    const client = await w.registered();
    const results = await Promise.all([w.signIn(w.identity({ subject: 'g-1' })), w.signIn(w.identity({ subject: 'g-2' }))]);
    assert.equal(results.filter((result) => result.ok).length, 1);
    const winner = results[0]?.ok ? 'g-1' : 'g-2';
    assert.equal((await w.record(client.id)).signIn?.google, winner);
  });

  test('aynı belirteç ikinci kez (aynı anda da) açmaz; tekrarı GitHub\'a gitmeden reddedilir', async () => {
    const w = world();
    await w.registered();
    const token = w.identity();
    const results = await Promise.all([w.signIn(token), w.signIn(token)]);
    assert.deepEqual(results.map((result) => (result.ok ? 'ok' : result.reason)).sort(), ['ok', 'used']);
    assert.deepEqual(await w.signIn(token), { ok: false, reason: 'used' });
    const { items } = await readIndex(w.store);
    const calls = w.gh.calls.length;
    assert.deepEqual(await signInClient(w.store, items, token), { ok: false, reason: 'used' });
    assert.equal(w.gh.calls.length, calls);
  });

  test('kuşak artıp e-posta yeniden kaydedilse de kullanılmış belirteç açmaz (kaydı budanmaz)', async () => {
    const w = world();
    const client = await w.registered();
    const old = w.identity();
    assert.ok((await w.signIn(old)).ok);
    await revokeAccess(w.store, client.id);
    await w.save(client.id, { signInEmail: EMAIL });
    assert.ok((await w.signIn()).ok);
    assert.deepEqual(await w.signIn(old), { ok: false, reason: 'used' });
  });

  test('GitHub hatası fırlar ("hesap yok" denmez), belirteç harcanmaz', async () => {
    for (const path of ['client.json', 'handoff.json']) {
      const w = world();
      await w.registered();
      const token = w.identity();
      w.gh.failNext('read', path, 502);
      await assert.rejects(w.signIn(token), (error) => error instanceof GithubError && error.status === 502);
      assert.ok((await w.signIn(token)).ok, path);
    }
  });

  test('liste bağlantı özetini yazamazsa giriş yine olur; sonraki giriş onarır', async () => {
    const w = world();
    const client = await w.registered();
    w.gh.failNext('write', INDEX_PATH, 502);
    assert.ok((await w.signIn()).ok);
    assert.equal(w.row(client.id)?.signIn?.google, undefined);
    assert.equal(w.logs.length, 1);
    assert.equal(/@|g-1/.test(w.logs[0] ?? ''), false);
    assert.ok((await w.signIn()).ok);
    assert.ok(w.row(client.id)?.signIn?.google);
  });
});

describe('kaydın kapanması', () => {
  test('e-posta değişince bağ kopar, kuşak artar, bekleyen davet gider; yeni adres girer, eskisi giremez', async () => {
    const w = world();
    const client = await w.registered();
    await w.signIn();
    await issueInvite(w.store, client.id);
    w.clock.advance(1);
    await w.save(client.id, { signInEmail: 'yeni@example.com' });
    const record = await w.record(client.id);
    assert.deepEqual(record.signIn, { email: 'yeni@example.com' });
    assert.equal(clientSessionValid(record, 1), false);
    assert.equal(w.gh.get(clientRepo(client.id), 'invite.json'), undefined);
    assert.deepEqual(await w.signIn(), UNREGISTERED);
    const next = await w.signIn(w.identity({ subject: 'g-9', email: 'yeni@example.com' }));
    assert.ok(next.ok && next.client.access.version === 2);
    assert.equal((await w.record(client.id)).access.revokedAt, undefined);
  });

  test('giriş sürerken erişim kapanırsa bağın geç yazılması özeti listeye geri koymaz', async () => {
    const w = world();
    const client = await w.registered();
    w.gh.onNext('write', 'handoff.json', () => revokeAccess(w.store, client.id));
    const late = await w.signIn();
    assert.ok(late.ok);
    assert.equal(clientSessionValid(await w.record(client.id), late.client.access.version), false);
    assert.equal(w.row(client.id)?.signIn, undefined);
  });

  test('e-postayı silmek erişimi kapatır; alan hiç gelmezse (eski istemci) kayıt durur', async () => {
    const w = world();
    const client = await w.registered();
    await w.save(client.id, { name: 'Ayşe Yılmaz' });
    assert.equal((await w.record(client.id)).access.version, 1);
    assert.equal((await w.record(client.id)).signIn?.email, EMAIL);
    await w.save(client.id, { signInEmail: '' });
    assert.equal((await w.record(client.id)).signIn, undefined);
    assert.equal((await w.record(client.id)).access.version, 2);
    assert.equal(w.row(client.id)?.signIn, undefined);
    assert.deepEqual(await w.signIn(), UNREGISTERED);
  });

  test('"Erişimi kapat" kaydı da siler: hesap artık bulunmaz, e-posta başka danışana verilebilir', async () => {
    const w = world();
    const client = await w.registered();
    await w.signIn();
    await revokeAccess(w.store, client.id);
    assert.equal((await w.record(client.id)).signIn, undefined);
    assert.equal((await w.record(client.id)).access.version, 2);
    assert.deepEqual(await w.signIn(), UNREGISTERED);
    await w.registered();
  });

  test('arşiv ve silme satırdaki özeti kaldırır; arşivden dönen danışan kayıtlı adresiyle yeniden girer', async () => {
    const w = world();
    const client = await w.registered();
    await w.signIn();
    await w.save(client.id, { status: 'archived' });
    assert.deepEqual(w.row(client.id), { id: client.id, status: 'archived' });
    assert.deepEqual(await w.signIn(), UNREGISTERED);
    await w.save(client.id, { status: 'active' });
    const back = await w.signIn();
    assert.ok(back.ok && back.client.access.version === 2);
    await deleteClient(w.store, client.id);
    assert.equal(w.row(client.id), undefined);
    assert.deepEqual(await w.signIn(), UNREGISTERED);
  });

  test('listede var ama kayıt arşivde, silinmiş ya da başka e-postalı: hesap bulunmaz, oturum yok', async () => {
    const w = world();
    const client = await w.registered();
    const { items } = await readIndex(w.store);
    const original = await w.record(client.id);
    for (const change of [{ status: 'archived' as const }, { signIn: undefined }, { signIn: { email: 'baska@example.com' } }]) {
      w.gh.put(clientRepo(client.id), 'client.json', { ...original, ...change });
      assert.deepEqual(await signInClient(w.store, items, w.identity()), UNREGISTERED);
    }
    await w.gh.deleteRepo(clientRepo(client.id));
    assert.deepEqual(await signInClient(w.store, items, w.identity()), UNREGISTERED);
  });
});

test('sağlayıcının güvence vermediği e-posta: ilk bağı kuramaz, önceden bağlı hesap girer', async () => {
  const w = world();
  const { id } = await w.registered();
  assert.deepEqual(await w.signIn(w.identity({ email: null })), UNREGISTERED);
  assert.equal((await w.record(id)).signIn?.google, undefined);
  assert.equal((await w.signIn()).ok, true);
  assert.equal((await w.signIn(w.identity({ email: null }))).ok, true);
});

test('kullanılmış belirteç hesabı bağlamaz: önbellek eski olsa da taze listeye bakılır', async () => {
  const w = world();
  const { id } = await w.registered();
  await w.store.readHandoffCached(id);
  w.gh.put(clientRepo(id), 'handoff.json', { notBefore: new Date(w.clock.now().getTime() + 60_000).toISOString(), used: [] });
  assert.deepEqual(await w.signIn(), { ok: false, reason: 'used' });
  assert.equal((await w.record(id)).signIn?.google, undefined);
});
