import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { handoffRoute, joinRoute, postGuard, type RouteResult } from './client-auth-routes.ts';
import { consumeHandoff, issueInvite, redeemInvite, revokeAccess } from './clients-core.ts';
import { APP_REPO, clientRepo, clientStore, fakeBrowser, fakeClock, fakeGithub, INDEX_PATH, seedClient, sessionStore } from './fake-github.ts';
import { createHandoffToken, readHandoffToken, type ClientSession } from './session-core.ts';

function world() {
  const gh = fakeGithub();
  const clock = fakeClock();
  gh.addRepo(APP_REPO);
  gh.put(APP_REPO, INDEX_PATH, []);
  const clients = clientStore(gh, clock);
  const sessions: ClientSession[] = [];
  const logs: string[] = [];
  const known = async (id: string) => ((gh.get(APP_REPO, INDEX_PATH) as { id: string }[]) ?? []).some((row) => row.id === id);
  const deps = {
    isKnownClient: known,
    createSession: async (session: ClientSession) => {
      sessions.push(session);
    },
    log: (message: string) => {
      logs.push(message);
    },
  };
  return {
    gh,
    clock,
    ...clients,
    sessions,
    routeLogs: logs,
    join: (body: unknown) => joinRoute({ ...deps, redeem: (id, code) => redeemInvite(clients.store, id, code) }, body),
  };
}

describe('/api/join çekirdeği', () => {
  test('doğru kod: oturum kayıttaki kuşakla açılır (başka alan yok); yanlış kod 401, oturum yok', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const { code } = await issueInvite(w.store, client.id);
    const wrong = code === '00000000' ? '11111111' : '00000000';
    assert.equal((await w.join({ clientId: client.id, code: wrong })).status, 401);
    assert.equal(w.sessions.length, 0);
    assert.equal((await w.join({ clientId: client.id, code })).status, 200);
    assert.deepEqual(w.sessions[0], { role: 'client', clientId: client.id, accessVersion: 1 });
  });
});

describe('/api/giris/aktarim çekirdeği: ana ekran uygulamasının ilk açılışı', () => {
  function handoffWorld() {
    const w = world();
    const tokens = sessionStore(w.gh, w.clock, fakeBrowser());
    let consumed = 0;
    const known = async (id: string) => ((w.gh.get(APP_REPO, INDEX_PATH) as { id: string }[]) ?? []).some((row) => row.id === id);
    const route = (session: ClientSession | null, body: unknown) =>
      handoffRoute(
        {
          session,
          readToken: (token, clientId) => readHandoffToken(tokens, token, clientId),
          isKnownClient: known,
          consume: (handoff) => {
            consumed += 1;
            return consumeHandoff(w.store, handoff);
          },
          createSession: async (created) => {
            w.sessions.push(created);
          },
          log: (message) => {
            w.routeLogs.push(message);
          },
        },
        body,
      );
    return {
      ...w,
      route,
      consumed: () => consumed,
      tokenFor: (clientId: string, accessVersion = 1) => createHandoffToken(tokens, { clientId, accessVersion }),
    };
  }
  const gone = (result: RouteResult) => {
    assert.equal(result.status, 410);
    assert.match(String(result.body.error), /yeni bir kare kod/);
  };

  test('aynı danışanın oturumu açıksa anahtar harcanmaz (Android: uygulama tarayıcının çerezini paylaşır)', async () => {
    const w = handoffWorld();
    const client = seedClient(w.gh, w.clock);
    const token = await w.tokenFor(client.id);
    const result = await w.route({ role: 'client', clientId: client.id, accessVersion: 1 }, { clientId: client.id, token });
    assert.deepEqual(result, { status: 200, body: { ok: true } });
    assert.equal(w.consumed(), 0);
    assert.equal(w.sessions.length, 0);
    assert.equal(w.gh.get(clientRepo(client.id), 'handoff.json'), undefined);
  });

  test('geçerli anahtar harcanır ve anahtardaki kuşakla oturum açılır; aynı anahtar ikinci kez açmaz', async () => {
    const w = handoffWorld();
    const client = seedClient(w.gh, w.clock);
    const other = seedClient(w.gh, w.clock);
    const token = await w.tokenFor(client.id);
    // Başka danışanın oturumu engel değil: uygulama bu danışanınki.
    assert.deepEqual(await w.route({ role: 'client', clientId: other.id, accessVersion: 1 }, { clientId: client.id, token }), { status: 200, body: { ok: true } });
    assert.deepEqual(w.sessions, [{ role: 'client', clientId: client.id, accessVersion: 1 }]);
    gone(await w.route(null, { clientId: client.id, token }));
    assert.equal(w.sessions.length, 1);
  });

  test('bozuk, süresi dolmuş ya da başka kimliğin anahtarı ve listede olmayan kimlik: 410, GitHub\'a gitmez', async () => {
    const w = handoffWorld();
    const client = seedClient(w.gh, w.clock);
    const other = seedClient(w.gh, w.clock);
    const token = await w.tokenFor(client.id);
    const unknown = await w.tokenFor('c_yok12345');
    const calls = w.gh.calls.length;
    gone(await w.route(null, { clientId: client.id, token: 'bozuk' }));
    gone(await w.route(null, { clientId: other.id, token }));
    gone(await w.route(null, { clientId: 'c_yok12345', token: unknown }));
    w.clock.advance(7 * 24 * 60 * 60);
    gone(await w.route(null, { clientId: client.id, token }));
    assert.equal(w.gh.calls.length, calls);
    assert.equal(w.consumed(), 0);
    assert.equal(w.sessions.length, 0);
  });

  test('"Erişimi kapat"tan önce üretilmiş anahtar 410: oturum açılmaz, hiçbir şey yazılmaz', async () => {
    const w = handoffWorld();
    const client = seedClient(w.gh, w.clock);
    const token = await w.tokenFor(client.id);
    await revokeAccess(w.store, client.id);
    gone(await w.route(null, { clientId: client.id, token }));
    assert.equal(w.sessions.length, 0);
    assert.equal(w.gh.get(clientRepo(client.id), 'handoff.json'), undefined);
  });

  test('GitHub hatası 502 ("yeni kare kod" denmez); anahtar günlüğe yazılmaz; bozuk gövde 400', async () => {
    const w = handoffWorld();
    const client = seedClient(w.gh, w.clock);
    const token = await w.tokenFor(client.id);
    w.gh.failNext('read', 'client.json', 502);
    const result = await w.route(null, { clientId: client.id, token });
    assert.equal(result.status, 502);
    assert.equal(w.routeLogs.length, 1);
    assert.match(w.routeLogs[0] ?? '', /502/);
    assert.equal(w.routeLogs[0]?.includes(token), false);
    assert.equal((await w.route(null, { clientId: client.id, token })).status, 200, 'anahtar harcanmamıştı');
    for (const body of [null, 'x', {}, { clientId: client.id }, { clientId: '../app', token }, { clientId: client.id, token: 5 }]) {
      assert.equal((await w.route(null, body)).status, 400, JSON.stringify(body));
    }
  });
});

describe('durum değiştiren POST\'lar: yalnız aynı köken ve JSON (giriş CSRF\'si)', () => {
  const site = 'https://pt.example.com';
  const headers = (entries: Record<string, string>) => new Headers(entries);
  test('başka köken 403, köken yoksa Referer; ikisi de yoksa 403; JSON değilse 415', () => {
    const json = { 'content-type': 'application/json' };
    assert.equal(postGuard(headers({ ...json, origin: site }), site), null);
    assert.equal(postGuard(headers({ ...json, referer: `${site}/giris?c=c_abc123` }), site), null);
    assert.equal(postGuard(headers({ ...json, origin: 'https://kotu.example' }), site)?.status, 403);
    assert.equal(postGuard(headers({ ...json, origin: 'null' }), site)?.status, 403);
    assert.equal(postGuard(headers(json), site)?.status, 403);
    assert.equal(postGuard(headers({ origin: site, 'content-type': 'text/plain' }), site)?.status, 415);
    assert.equal(postGuard(headers({ origin: site, 'content-type': 'application/x-www-form-urlencoded' }), site)?.status, 415);
  });
});
