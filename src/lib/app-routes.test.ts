import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appSessionRoute, appSignInRoute, serverInfo } from './app-routes.ts';
import { GithubError } from './github/errors.ts';
import type { Identity } from './id-token.ts';
import type { Client } from './schemas/client.ts';
import { defaultConfig } from './schemas/config.ts';
import type { ClientSession } from './session-core.ts';

const identity: Identity = { provider: 'google', subject: 'g-1', email: 'ayse@example.com', digest: 'd', issuedAt: '', expiresAt: '' };
const client = { id: 'c_abc12345', name: 'Ayşe Demir', access: { version: 3 } } as Client;
const BODY = { provider: 'google', idToken: 'gizli.belirtec.imza', nonce: 'rastgele-nonce-0123456789abcdef' };

function deps(change: Partial<Parameters<typeof appSignInRoute>[0]> = {}) {
  const sessions: ClientSession[] = [];
  const logs: string[] = [];
  return {
    sessions,
    logs,
    deps: {
      providers: ['google' as const],
      verify: async () => identity,
      signIn: async () => ({ ok: true as const, client }),
      createSession: async (session: ClientSession) => {
        sessions.push(session);
      },
      log: (message: string) => {
        logs.push(message);
      },
      ...change,
    },
  };
}

describe('POST /api/app/giris', () => {
  test('kayıtlı hesap: oturum kayıttaki kuşakla açılır; yanıt kim olduğunu söyler', async () => {
    const w = deps({ locale: 'en' });
    assert.deepEqual(await appSignInRoute(w.deps, BODY), {
      status: 200,
      body: { role: 'client', clientId: 'c_abc12345', name: 'Ayşe Demir', locale: 'en' },
    });
    assert.deepEqual(w.sessions, [{ role: 'client', clientId: 'c_abc12345', accessVersion: 3 }]);
  });

  test('kayıtsız hesap 404 account_not_found; iki dilde metin', async () => {
    const w = deps({ signIn: async () => ({ ok: false, reason: 'unregistered' }) });
    assert.deepEqual(await appSignInRoute(w.deps, BODY), {
      status: 404,
      body: { error: 'Hesap bulunamadı. Antrenöründen bu e-postayı kaydetmesini iste.', code: 'account_not_found' },
    });
    const en = await appSignInRoute({ ...w.deps, locale: 'en' }, BODY);
    assert.match(String(en.body.error), /^Account not found\./);
    assert.equal(w.sessions.length, 0);
  });

  test('kapalı sağlayıcı 404 provider_off (doğrulama hiç denenmez); bozuk gövde 400', async () => {
    let verified = 0;
    const w = deps({
      verify: async () => {
        verified += 1;
        return identity;
      },
    });
    const off = await appSignInRoute(w.deps, { ...BODY, provider: 'apple' });
    assert.equal(off.status, 404);
    assert.equal(off.body.code, 'provider_off');
    for (const body of [null, 'x', {}, { ...BODY, provider: 'github' }, { ...BODY, nonce: 'kisa' }, { ...BODY, idToken: 5 }, { ...BODY, idToken: 'x'.repeat(9000) }]) {
      const result = await appSignInRoute(w.deps, body);
      assert.equal(result.status, 400);
      assert.equal(result.body.code, 'invalid_request');
    }
    assert.equal(verified, 0);
  });

  test('geçersiz ya da kullanılmış belirteç aynı 401', async () => {
    const invalid = await appSignInRoute(deps({ verify: async () => null }).deps, BODY);
    const used = await appSignInRoute(deps({ signIn: async () => ({ ok: false, reason: 'used' }) }).deps, BODY);
    assert.equal(invalid.status, 401);
    assert.equal(invalid.body.code, 'token_invalid');
    assert.deepEqual(used, invalid);
  });

  test('GitHub ya da sağlayıcının anahtarları kapalıysa 502, "hesap bulunamadı" değil; günlükte belirteç ve e-posta yok', async () => {
    const down = async () => {
      throw new GithubError('data/clients.json: sahte GitHub hatası.', 502);
    };
    for (const change of [{ signIn: down }, { verify: down }, { signIn: async () => ({ ok: false as const, reason: 'unavailable' as const }) }]) {
      const w = deps(change);
      const result = await appSignInRoute(w.deps, BODY);
      assert.equal(result.status, 502);
      assert.equal(result.body.code, 'unavailable');
      assert.equal(w.sessions.length, 0);
      assert.equal(/belirtec|nonce|@/.test(w.logs.join()), false);
    }
  });
});

describe('GET /api/app/oturum', () => {
  const session: ClientSession = { role: 'client', clientId: client.id, accessVersion: 3 };
  function world(change: Partial<Parameters<typeof appSessionRoute>[0]> = {}) {
    const calls: string[] = [];
    return {
      calls,
      deps: {
        session,
        client: async () => client,
        refresh: async () => {
          calls.push('refresh');
        },
        endSession: async () => {
          calls.push('end');
        },
        log: () => {
          calls.push('log');
        },
        ...change,
      },
    };
  }

  test('geçerli oturum: girişle aynı yanıt, oturum yenilenir', async () => {
    const w = world();
    assert.deepEqual(await appSessionRoute(w.deps), {
      status: 200,
      body: { role: 'client', clientId: client.id, name: client.name, locale: 'tr' },
    });
    assert.deepEqual(w.calls, ['refresh']);
  });

  test('oturum yoksa 401; erişim kapandıysa 401 ve çerez silinir, yenilenmez', async () => {
    const none = world({ session: null });
    assert.equal((await appSessionRoute(none.deps)).body.code, 'signed_out');
    assert.deepEqual(none.calls, []);
    const closed = world({ client: async () => null });
    assert.equal((await appSessionRoute(closed.deps)).status, 401);
    assert.deepEqual(closed.calls, ['end']);
  });

  test('GitHub kapalıysa 502; çerez silinmez', async () => {
    const w = world({
      client: async () => {
        throw new GithubError('client.json: sahte GitHub hatası.', 502);
      },
    });
    assert.equal((await appSessionRoute(w.deps)).status, 502);
    assert.deepEqual(w.calls, ['log']);
  });
});

describe('GET /api/app/sunucu', () => {
  const audiences = { google: ['ios.apps.example'], apple: [] };
  test('yalnız herkese açık bilgi: ad, renk, logo, açık sağlayıcılar, sürüm', () => {
    const config = { ...defaultConfig, appName: 'Stüdyo', accent: '#ff5500', logo: 'media/brand/logo.png' };
    assert.deepEqual(serverInfo(config, audiences, 'https://pt.example.com'), {
      apiVersion: 1,
      appName: 'Stüdyo',
      primaryColor: '#ff5500',
      logoUrl: 'https://pt.example.com/api/brand/logo',
      providers: [{ id: 'google', clientIds: ['ios.apps.example'] }],
    });
  });

  test('ayarsız kurulum: varsayılan renk hex, logo null; hazır paletin rengi vurgudan önce gelir', () => {
    const info = serverInfo(defaultConfig, audiences, 'https://pt.example.com');
    assert.match(info.primaryColor, /^#[0-9a-f]{6}$/i);
    assert.equal(info.logoUrl, null);
    const palette = { name: 'ocean', light: { primary: '#1d4ed8' }, dark: { primary: '#60a5fa' } };
    const themed = { ...defaultConfig, accent: '#ff5500', palette } as typeof defaultConfig;
    assert.equal(serverInfo(themed, audiences, '').primaryColor, '#60a5fa');
    assert.equal(serverInfo({ ...themed, theme: 'light' }, audiences, '').primaryColor, '#1d4ed8');
  });
});

test('giriş ucu yalnız POST ve web\'deki köken denetimiyle: uygulama kendi sunucusunun kökenini Origin olarak yollar', () => {
  const route = readFileSync(join(import.meta.dirname, '..', 'app/api/app/giris/route.ts'), 'utf8');
  assert.match(route, /export async function POST\(/);
  assert.doesNotMatch(route, /export (async )?function (GET|PUT|PATCH|DELETE)\b/);
  assert.match(route, /postGuard\(request\.headers, origin\(request\), locale\)/);
});
