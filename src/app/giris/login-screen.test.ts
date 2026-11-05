import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshSignInName, handoffStart, loginScreen, logoutPath } from './login-screen.ts';

const ID = 'c_abc12345';
const OTHER = 'c_baska123';

describe('/giris: oturumu programa geçirir, aktarım anahtarını kullanır, yoksa yeni kare kod ister', () => {
  test('oturum açıksa doğrudan /me; anahtar harcanmaz (Android uygulaması tarayıcının çerezini paylaşır)', () => {
    assert.deepEqual(loginScreen({ clientId: ID, session: { clientId: ID }, handoff: true, loggedOut: false }), { kind: 'me' });
    assert.deepEqual(loginScreen({ clientId: ID, session: { clientId: ID }, handoff: false, loggedOut: false }), { kind: 'me' });
    assert.deepEqual(loginScreen({ clientId: null, session: { clientId: ID }, handoff: false, loggedOut: false }), { kind: 'me' });
    // Eski yüklemelerin açılış adresi (`/giris?c=<kimlik>`, anahtarsız) çalışmaya devam eder.
    assert.deepEqual(loginScreen({ clientId: OTHER, session: { clientId: ID }, handoff: false, loggedOut: false }), { kind: 'me' });
  });

  test('yalnız hiç oturum yokken geçerli anahtar kullanılır: uç harcar ve oturum açar', () => {
    assert.deepEqual(loginScreen({ clientId: ID, session: null, handoff: true, loggedOut: false }), { kind: 'handoff', clientId: ID });
  });

  test('başka danışanın açık oturumu anahtarla ezilmez (giriş CSRF\'si): /me, anahtar harcanmaz', () => {
    assert.deepEqual(loginScreen({ clientId: ID, session: { clientId: OTHER }, handoff: true, loggedOut: false }), { kind: 'me' });
  });

  test('anahtar yalnız POST\'la harcanır: ana ekran uygulamasında kendiliğinden, tarayıcı sekmesinde "Devam"la', () => {
    assert.equal(handoffStart({ standalone: true }), 'auto');
    assert.equal(handoffStart({ standalone: false }), 'confirm');
  });

  test('anahtar yok ya da geçersizse yeni kare kod ekranı (kodu elle girme bağlantısı kimlikle)', () => {
    assert.deepEqual(loginScreen({ clientId: ID, session: null, handoff: false, loggedOut: false }), { kind: 'new-code', clientId: ID, loggedOut: false });
    assert.deepEqual(loginScreen({ clientId: null, session: null, handoff: false, loggedOut: false }), { kind: 'new-code', clientId: null, loggedOut: false });
    assert.deepEqual(loginScreen({ clientId: null, session: null, handoff: true, loggedOut: false }), { kind: 'new-code', clientId: null, loggedOut: false });
  });

  test('çıkıştan hemen sonra ne programa geçilir ne anahtar kullanılır: "çıkış yaptın" ekranı', () => {
    for (const session of [null, { clientId: ID }]) {
      assert.deepEqual(loginScreen({ clientId: ID, session, handoff: true, loggedOut: true }), { kind: 'new-code', clientId: ID, loggedOut: true });
    }
  });

  test('aktarımla girişten sonraki ilk /me "<ad> olarak girdin" der: yalnız işaret varsa, adın ilk sözcüğüyle', () => {
    assert.equal(freshSignInName('1', 'Ayşe Nur Demir'), 'Ayşe');
    assert.equal(freshSignInName(undefined, 'Ayşe Demir'), null);
    assert.equal(freshSignInName('0', 'Ayşe Demir'), null);
    assert.equal(freshSignInName('1', '  '), null);
  });

  test('çıkış adresi yalnız kimliği taşır', () => {
    assert.equal(logoutPath(ID), `/giris?c=${ID}&cikis=1`);
    assert.equal(logoutPath(null), '/giris?cikis=1');
  });
});
