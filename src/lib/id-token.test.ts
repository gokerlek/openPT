import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalJWKSet, errors, exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from 'jose';
import { enabledProviders, idTokenVerifier, parseAudiences, type Provider } from './id-token.ts';

const NOW = new Date('2026-12-22T10:00:00.000Z');
const SECONDS = NOW.getTime() / 1000;
const NONCE = 'rastgele-nonce-0123456789abcdef';
const hashed = (nonce: string) => createHash('sha256').update(nonce).digest('hex');
const AUDIENCES = { google: ['ios.apps.example', 'mac.apps.example'], apple: ['com.example.app'] };

const pair = await generateKeyPair('RS256', { extractable: true });
const stranger = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
const keys = createLocalJWKSet({ keys: [jwk] });

function verifier(audiences: Record<Provider, string[]> = AUDIENCES, getKey: Parameters<typeof idTokenVerifier>[0]['keys']['google'] = keys) {
  return idTokenVerifier({ audiences, keys: { google: getKey, apple: getKey }, now: () => NOW });
}

const CLAIMS: Record<string, unknown> = {
  iss: 'https://accounts.google.com',
  aud: 'ios.apps.example',
  sub: '1234567890',
  email: 'Ayse@Example.com',
  email_verified: true,
  hd: 'example.com',
  nonce: hashed(NONCE),
  iat: SECONDS - 5,
  exp: SECONDS + 3600,
};
const sign = (change: Record<string, unknown> = {}, key = pair.privateKey, kid = 'k1') =>
  new SignJWT({ ...CLAIMS, ...change }).setProtectedHeader({ alg: 'RS256', kid }).sign(key);

describe('kimlik belirteci (Google, Apple)', () => {
  test('geçerli belirteç: konu, küçük harfli e-posta, zamanlar ve nonce özeti; nonce\'un kendisi dönmez', async () => {
    const identity = await verifier()({ provider: 'google', idToken: await sign(), nonce: NONCE });
    assert.ok(identity);
    assert.equal(identity.provider, 'google');
    assert.equal(identity.subject, '1234567890');
    assert.equal(identity.email, 'ayse@example.com');
    assert.equal(identity.expiresAt, '2026-12-22T11:00:00.000Z');
    assert.equal(identity.issuedAt, '2026-12-22T09:59:55.000Z');
    assert.match(identity.digest, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(JSON.stringify(identity).includes(NONCE), false);
  });

  test('Google\'ın ikinci yayıncı yazımı ve listedeki öteki istemci de geçer', async () => {
    const idToken = await sign({ iss: 'accounts.google.com', aud: 'mac.apps.example' });
    assert.ok(await verifier()({ provider: 'google', idToken, nonce: NONCE }));
  });

  test('Apple aynı kodla: kendi yayıncısı ve kitlesi; email_verified metin de olabilir', async () => {
    const apple = { iss: 'https://appleid.apple.com', aud: 'com.example.app', sub: '001.abc.002', email_verified: 'true' };
    assert.equal((await verifier()({ provider: 'apple', idToken: await sign(apple), nonce: NONCE }))?.subject, '001.abc.002');
    assert.equal(await verifier()({ provider: 'google', idToken: await sign(apple), nonce: NONCE }), null);
    assert.equal(await verifier()({ provider: 'apple', idToken: await sign(), nonce: NONCE }), null);
  });

  test('Google: Gmail ya da Workspace dışındaki adres e-postayla eşleşmez, yalnız hesap kimliği döner', async () => {
    const email = async (change: Record<string, unknown>) =>
      (await verifier()({ provider: 'google', idToken: await sign(change), nonce: NONCE }))?.email;
    assert.equal(await email({ hd: undefined }), null);
    assert.equal(await email({ hd: '' }), null);
    assert.equal(await email({ hd: undefined, email: 'ayse@gmail.com.evil.example' }), null);
    assert.equal(await email({ hd: undefined, email: 'Ayse@Gmail.com' }), 'ayse@gmail.com');
    assert.equal(await email({}), 'ayse@example.com');
  });

  const bad: [string, Record<string, unknown>][] = [
    ['süresi dolmuş', { exp: SECONDS - 1 }],
    ['son kullanması yok', { exp: undefined }],
    ['başka uygulamanın kitlesi', { aud: 'baska.apps.example' }],
    ['birden çok kitle', { aud: ['ios.apps.example', 'baska.apps.example'] }],
    ['başka yayıncı', { iss: 'https://accounts.google.com.evil.example' }],
    ['yayıncı yok', { iss: undefined }],
    ['nonce yok', { nonce: undefined }],
    ['başka nonce', { nonce: hashed('baska-nonce-0123456789abcdef') }],
    ['özetlenmemiş nonce', { nonce: NONCE }],
    ['doğrulanmamış e-posta', { email_verified: false }],
    ['doğrulama bilgisi yok', { email_verified: undefined }],
    ['e-posta yok', { email: undefined }],
    ['konu yok', { sub: undefined }],
    ['boş konu', { sub: '' }],
  ];
  for (const [name, change] of bad) {
    test(`reddedilir: ${name}`, async () => {
      assert.equal(await verifier()({ provider: 'google', idToken: await sign(change), nonce: NONCE }), null);
    });
  }

  test('reddedilir: alg none, HS256 karışıklığı (açık anahtar sır gibi), başkasının anahtarı, bilinmeyen kid, bozuk metin', async () => {
    const none = new UnsecuredJWT(CLAIMS).encode();
    const secret = new TextEncoder().encode(JSON.stringify(jwk));
    const hs256 = await new SignJWT(CLAIMS).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).sign(secret);
    for (const idToken of [none, hs256, await sign({}, stranger.privateKey), await sign({}, pair.privateKey, 'k2'), 'bozuk', '']) {
      assert.equal(await verifier()({ provider: 'google', idToken, nonce: NONCE }), null);
    }
  });

  test('yalnız RS256: anahtar çözücü açık anahtarı sır olarak verse de HS256 geçmez', async () => {
    const secret = new TextEncoder().encode(JSON.stringify(jwk));
    const idToken = await new SignJWT(CLAIMS).setProtectedHeader({ alg: 'HS256' }).sign(secret);
    assert.equal(await verifier(AUDIENCES, async () => secret)({ provider: 'google', idToken, nonce: NONCE }), null);
  });

  test('anahtar listesine ulaşılamazsa "geçersiz" denmez, hata fırlar', async () => {
    for (const failure of [new TypeError('fetch failed'), new errors.JWKSTimeout(), new errors.JOSEError('Expected 200 OK')]) {
      const broken = verifier(AUDIENCES, async () => {
        throw failure;
      });
      const idToken = await sign();
      await assert.rejects(broken({ provider: 'google', idToken, nonce: NONCE }), failure);
    }
  });

  test('kitlesi tanımlı olmayan sağlayıcı kapalıdır: hiçbir belirteci kabul etmez', async () => {
    const audiences = { google: [], apple: ['com.example.app'] };
    assert.deepEqual(enabledProviders(audiences), ['apple']);
    assert.equal(await verifier(audiences)({ provider: 'google', idToken: await sign(), nonce: NONCE }), null);
  });

  test('ortam değişkeni: virgül ve boşlukla ayrılır, boşlar ve yinelenenler atılır', () => {
    assert.deepEqual(parseAudiences(' a.example, b.example,,a.example '), ['a.example', 'b.example']);
    assert.deepEqual(parseAudiences(undefined), []);
    assert.deepEqual(parseAudiences(' , '), []);
  });
});
