import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientLogout, closedSessionRoute, handoffLinkRoute, handoffRoute, joinRoute, postGuard, type RouteResult } from './client-auth-routes.ts';
import { consumeHandoff, endHandoffs, issueInvite, redeemInvite, revokeAccess } from './clients-core.ts';
import { GithubError } from './github/errors.ts';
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
    join: (body: unknown, session: ClientSession | null = null) =>
      joinRoute({ ...deps, session, redeem: (id, code) => redeemInvite(clients.store, id, code) }, body),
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

  test('başka danışanın oturumu açıksa açık onay ister (428); kod denenmez, GitHub\'a gidilmez; onayla girer', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const other: ClientSession = { role: 'client', clientId: 'c_baska123', accessVersion: 1 };
    const { code } = await issueInvite(w.store, client.id);
    const calls = w.gh.calls.length;
    const asked = await w.join({ clientId: client.id, code }, other);
    assert.equal(asked.status, 428);
    assert.equal(asked.body.confirm, 'switch');
    assert.match(String(asked.body.error), /başka biri olarak girişlisin/);
    assert.equal(w.gh.calls.length, calls, 'kod denenmedi');
    assert.equal(w.sessions.length, 0);
    assert.equal((await w.join({ clientId: client.id, code, switch: true }, other)).status, 200);
    assert.deepEqual(w.sessions, [{ role: 'client', clientId: client.id, accessVersion: 1 }]);
  });

  test('aynı danışanın oturumu (yeni telefon kodu aynı tarayıcıda) onay istemez', async () => {
    const w = world();
    const client = seedClient(w.gh, w.clock);
    const { code } = await issueInvite(w.store, client.id);
    assert.equal((await w.join({ clientId: client.id, code }, { role: 'client', clientId: client.id, accessVersion: 1 })).status, 200);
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
    const token = await w.tokenFor(client.id);
    // `fresh`: ilk /me "<ad> olarak girdin. Sen değil misin?" der (bir kezlik işaret, anahtar değil).
    assert.deepEqual(await w.route(null, { clientId: client.id, token }), { status: 200, body: { ok: true, fresh: true } });
    assert.deepEqual(w.sessions, [{ role: 'client', clientId: client.id, accessVersion: 1 }]);
    gone(await w.route(null, { clientId: client.id, token }));
    assert.equal(w.sessions.length, 1);
  });

  test('başka danışanın açık oturumu varken anahtar harcanmaz ve oturum değişmez (giriş CSRF\'si)', async () => {
    const w = handoffWorld();
    const client = seedClient(w.gh, w.clock);
    const other = seedClient(w.gh, w.clock);
    const token = await w.tokenFor(client.id);
    const calls = w.gh.calls.length;
    assert.deepEqual(await w.route({ role: 'client', clientId: other.id, accessVersion: 1 }, { clientId: client.id, token }), { status: 200, body: { ok: true } });
    assert.equal(w.consumed(), 0);
    assert.equal(w.sessions.length, 0, 'oturum yazılmaz: tarayıcıdaki danışan kalır');
    assert.equal(w.gh.calls.length, calls);
    assert.ok((await w.route(null, { clientId: client.id, token })).status === 200, 'anahtar harcanmamıştı');
  });

  test('uç yalnız POST, köken ve JSON denetimiyle; /giris sayfası anahtarı harcamaz', () => {
    const root = join(import.meta.dirname, '..', '..');
    const route = readFileSync(join(root, 'src/app/api/giris/aktarim/route.ts'), 'utf8');
    assert.match(route, /export async function POST\(/);
    assert.doesNotMatch(route, /export (async )?function (GET|PUT|PATCH|DELETE)\b/);
    assert.match(route, /postGuard\(request\.headers, origin\(request\), locale\)/);
    const page = readFileSync(join(root, 'src/app/giris/page.tsx'), 'utf8');
    assert.doesNotMatch(page, /consumeHandoff|createSession/);
  });

  test('çıkış ucu başka siteden gelen isteği reddeder (çıkış CSRF\'si): köken denetimi formdan önce', () => {
    const route = readFileSync(join(import.meta.dirname, '..', '..', 'src/app/api/auth/logout/route.ts'), 'utf8');
    const guard = route.indexOf('originGuard(request.headers, origin(request)');
    assert.ok(guard > 0, 'köken denetimi yok');
    assert.ok(guard < route.indexOf('request.formData()'), 'köken formdan önce denetlenmeli');
  });

  test('çıkıştan önce üretilmiş anahtar harcanmaz; çıkıştan sonra üretilen açar', async () => {
    const w = handoffWorld();
    const client = seedClient(w.gh, w.clock);
    const before = await w.tokenFor(client.id);
    w.clock.advance(1);
    await endHandoffs(w.store, client.id);
    gone(await w.route(null, { clientId: client.id, token: before }));
    w.clock.advance(1);
    assert.equal((await w.route(null, { clientId: client.id, token: await w.tokenFor(client.id) })).status, 200);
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

describe('/api/giris/baglanti: "Safari\'de / Chrome\'da aç" anahtarı sayfada durmaz, dokununca istenir', () => {
  test('oturum yoksa 401; varsa 15 dk\'lık anahtarlı giriş yolu (yanıt önbelleğe girmez)', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const tokens = sessionStore(gh, clock, fakeBrowser());
    const mint = (session: ClientSession) => createHandoffToken(tokens, session, 'link');
    assert.equal((await handoffLinkRoute({ session: null, mint })).status, 401);
    const result = await handoffLinkRoute({ session: { role: 'client', clientId: 'c_abc12345', accessVersion: 3 }, mint });
    assert.equal(result.status, 200);
    const match = /^\/giris\?c=c_abc12345&h=([\w.-]+)$/.exec(String(result.body.path));
    assert.ok(match, String(result.body.path));
    const handoff = await readHandoffToken(tokens, match[1] ?? '', 'c_abc12345');
    assert.equal(handoff?.accessVersion, 3);
    assert.equal(Date.parse(handoff?.expiresAt ?? '') - Date.parse(handoff?.issuedAt ?? ''), 15 * 60 * 1000);
  });

  test('sayfalar ekranda görünen bağlantıya anahtar koymaz; uç yalnız POST ve köken denetimli', () => {
    const root = join(import.meta.dirname, '..', '..');
    for (const file of ['src/app/me/(sekmeler)/page.tsx', 'src/app/join/page.tsx', 'src/app/join/install-step.tsx']) {
      const source = readFileSync(join(root, file), 'utf8');
      assert.doesNotMatch(source, /createHandoffToken|handoffPath/, file);
    }
    const helper = readFileSync(join(root, 'src/components/install/install-helper.tsx'), 'utf8');
    assert.match(helper, /fetchJson<\{ path: string \}>\('\/api\/giris\/baglanti', \{ method: 'POST'/);
    assert.doesNotMatch(helper, /handoffPath=\{|createHandoffToken/);
    const route = readFileSync(join(root, 'src/app/api/giris/baglanti/route.ts'), 'utf8');
    assert.match(route, /export async function POST\(/);
    assert.doesNotMatch(route, /export (async )?function (GET|PUT|PATCH|DELETE)\b/);
    assert.match(route, /postGuard\(request\.headers, origin\(request\), locale\)/);
  });
});

describe('geçersiz oturum çerezi silinir (erişim kapandı, arşiv, silindi): sonsuza dek yeniden imzalanmaz', () => {
  const session: ClientSession = { role: 'client', clientId: 'c_abc12345', accessVersion: 1 };
  function deps(valid: () => Promise<boolean>) {
    const calls = { ended: 0, logs: [] as string[] };
    return {
      calls,
      deps: {
        session,
        sessionValid: valid,
        endSession: async () => {
          calls.ended += 1;
        },
        log: (message: string) => {
          calls.logs.push(message);
        },
      },
    };
  }

  test('kayıtla geçersizse çerez silinir ve kodu elle girme sayfasına', async () => {
    const { calls, deps: d } = deps(async () => false);
    assert.equal(await closedSessionRoute(d), '/join?c=c_abc12345&error=erisim');
    assert.equal(calls.ended, 1);
  });

  test('geçerliyse çerez silinmez, programa döner: başka site bu adresle danışanı çıkaramaz', async () => {
    const { calls, deps: d } = deps(async () => true);
    assert.equal(await closedSessionRoute(d), '/me');
    assert.equal(calls.ended, 0);
  });

  test('kayıt okunamazsa (GitHub) çerez silinmez, sebep günlüğe; oturum yoksa yalnız katılıma', async () => {
    const { calls, deps: d } = deps(async () => {
      throw new GithubError('client.json: sahte GitHub hatası.', 502);
    });
    assert.equal(await closedSessionRoute(d), '/me');
    assert.equal(calls.ended, 0);
    assert.equal(calls.logs.length, 1);
    const none = deps(async () => false);
    assert.equal(await closedSessionRoute({ ...none.deps, session: null }), '/join?error=erisim');
    assert.equal(none.calls.ended, 0);
  });

  test('danışan ekranlarının kapısı geçersiz oturumu bu uca yollar', () => {
    const guards = readFileSync(join(import.meta.dirname, 'guards.ts'), 'utf8');
    assert.match(guards, /redirect\('\/api\/auth\/erisim-kapandi'\)/);
    const route = readFileSync(join(import.meta.dirname, '..', 'app/api/auth/erisim-kapandi/route.ts'), 'utf8');
    assert.match(route, /closedSessionRoute\(/);
  });
});

describe('danışanın çıkışı: bekleyen aktarım anahtarları kapanır, yazılamazsa çıkış yine olur', () => {
  test('önce anahtarlar kapanır, sonra oturum silinir', async () => {
    const order: string[] = [];
    await clientLogout({
      session: { role: 'client', clientId: 'c_abc12345', accessVersion: 1 },
      endHandoffs: async (id) => {
        order.push(`handoff ${id}`);
      },
      endSession: async () => {
        order.push('session');
      },
      log: () => order.push('log'),
    });
    assert.deepEqual(order, ['handoff c_abc12345', 'session']);
  });

  test('anahtarlar kapatılamazsa (GitHub) çıkış yine olur; sebep günlüğe, anahtar yazılmaz', async () => {
    const logs: string[] = [];
    let ended = false;
    await clientLogout({
      session: { role: 'client', clientId: 'c_abc12345', accessVersion: 1 },
      endHandoffs: async () => {
        throw new GithubError('handoff.json: sahte GitHub hatası.', 502);
      },
      endSession: async () => {
        ended = true;
      },
      log: (message) => logs.push(message),
    });
    assert.equal(ended, true);
    assert.equal(logs.length, 1);
    assert.match(logs[0] ?? '', /c_abc12345.*502|502.*c_abc12345/);
  });

  test('oturum yoksa yalnız çerez silinir, GitHub\'a gidilmez', async () => {
    let handoffs = 0;
    let ended = false;
    await clientLogout({
      session: null,
      endHandoffs: async () => {
        handoffs += 1;
      },
      endSession: async () => {
        ended = true;
      },
      log: () => {},
    });
    assert.equal(handoffs, 0);
    assert.equal(ended, true);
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
