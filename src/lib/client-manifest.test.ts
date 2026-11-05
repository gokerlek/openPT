import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { clientIdParam, clientManifest, clientManifestHref, clientStartPath } from './client-manifest.ts';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJwdXJwb3NlIjoiaGFuZG9mZiJ9.c2lnbmF0dXJl';

describe('danışan manifest’i danışanı tanır', () => {
  test('kimlik yalnız geçerliyse alınır; değilse yok sayılır', () => {
    assert.equal(clientIdParam('c_abc123'), 'c_abc123');
    for (const bad of [null, undefined, '', 'C_ABC123', 'c_ab', 'c_abc123&x=1', '../c_abc123', 'c_abc123 ']) {
      assert.equal(clientIdParam(bad), null, String(bad));
    }
  });

  test('sayfanın bağlayacağı adres: kimlik varsa ?c= ile, yoksa yalın', () => {
    assert.equal(clientManifestHref('c_abc123'), '/manifest.webmanifest?c=c_abc123');
    assert.equal(clientManifestHref(null), '/manifest.webmanifest');
    assert.equal(clientManifestHref(undefined), '/manifest.webmanifest');
    // Geçersiz kimlik adrese hiç girmez.
    assert.equal(clientManifestHref('<script>'), '/manifest.webmanifest');
  });

  test('kimlik (id) her durumda "/": eski yüklemeler aynı uygulama sayılır', () => {
    assert.equal(clientManifest({ appName: 'openPT', clientId: 'c_abc123' }).id, '/');
    assert.equal(clientManifest({ appName: 'openPT', clientId: null }).id, '/');
  });

  test('başlangıç: kimlik varsa kimlikli giriş (oturum varsa oradan programa), yoksa /me', () => {
    assert.equal(clientManifest({ appName: 'openPT', clientId: 'c_abc123' }).start_url, '/giris?c=c_abc123');
    assert.equal(clientManifest({ appName: 'openPT', clientId: null }).start_url, '/me');
  });

  test('aktarım anahtarı yalnız kimlikle ve biçimi geçerliyse bağlantıya ve açılış adresine girer', () => {
    assert.equal(clientManifestHref('c_abc123', TOKEN), `/manifest.webmanifest?c=c_abc123&h=${TOKEN}`);
    assert.equal(clientManifestHref('c_abc123', null), '/manifest.webmanifest?c=c_abc123');
    assert.equal(clientManifestHref(null, TOKEN), '/manifest.webmanifest', 'kimliksiz anahtar yok');
    assert.equal(clientManifestHref('c_abc123', 'a.b.c&x=1'), '/manifest.webmanifest?c=c_abc123');
    assert.equal(clientStartPath('c_abc123', TOKEN), `/giris?c=c_abc123&h=${TOKEN}`);
    assert.equal(clientStartPath('c_abc123'), '/giris?c=c_abc123');
    const withToken = clientManifest({ appName: 'openPT', clientId: 'c_abc123', handoff: TOKEN });
    assert.equal(withToken.start_url, `/giris?c=c_abc123&h=${TOKEN}`);
    assert.equal(withToken.id, '/', 'eski yüklemeler aynı uygulama sayılır');
    assert.equal(clientManifest({ appName: 'openPT', clientId: null, handoff: TOKEN }).start_url, '/me');
    assert.equal(clientManifest({ appName: 'openPT', clientId: 'c_abc123', handoff: '<x>' }).start_url, '/giris?c=c_abc123');
  });

  test('ad, kapsam ve simgeler kimlikten bağımsız; başka kişisel veri yok', () => {
    const withId = clientManifest({ appName: 'openPT', clientId: 'c_abc123' });
    const withoutId = clientManifest({ appName: 'openPT', clientId: null });
    assert.deepEqual({ ...withId, start_url: undefined }, { ...withoutId, start_url: undefined });
    assert.equal(withId.name, 'openPT');
    assert.equal(withId.short_name, 'openPT');
    assert.equal(withId.scope, '/');
    assert.equal(withId.display, 'standalone');
    assert.equal(JSON.stringify(withId).split('c_abc123').length - 1, 1);
  });
});
