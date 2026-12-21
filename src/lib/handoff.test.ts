import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HANDOFF_LINK_TTL_MINUTES,
  HANDOFF_MAX_USED,
  HANDOFF_TTL_DAYS,
  handoffRejection,
  isHandoffToken,
  mintsHandoff,
  parseHandoffLog,
  signOutHandoffs,
  spendHandoff,
  type Handoff,
  type HandoffLog,
} from './handoff.ts';

const now = new Date('2026-11-06T10:00:00.000Z');
const later = (days: number): string => new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
const digest = (n: number) => `digest-${String(n).padStart(36, '0')}`;
const handoff = (n: number, accessVersion = 1, expiresAt = later(7), issuedAt = now.toISOString()): Handoff => ({
  clientId: 'c_abc12345',
  accessVersion,
  digest: digest(n),
  issuedAt,
  expiresAt,
});
const empty: HandoffLog = { used: [] };

describe('kullanılmış aktarım anahtarları (handoff.json): tek kullanım, sınırlı liste', () => {
  test('ilk kullanım listeye nonce özeti, son kullanma ve kuşağı ekler; aynı anahtar ikinci kez açmaz', () => {
    const first = spendHandoff(empty, handoff(1), 1, now);
    assert.ok(first.ok);
    assert.deepEqual(first.log, { used: [{ digest: digest(1), expiresAt: later(7), accessVersion: 1 }] });
    assert.deepEqual(spendHandoff(first.log, handoff(1), 1, now), { ok: false, reason: 'used' });
    assert.equal(handoffRejection(first.log, handoff(1)), 'used');
    assert.equal(handoffRejection(first.log, handoff(2)), null);
    assert.ok(spendHandoff(first.log, handoff(2), 1, now).ok, 'başka anahtar açar');
  });

  test('süresi geçmiş ve eski kuşaktaki kayıtlar budanır: o anahtarlar zaten açmaz', () => {
    const log: HandoffLog = {
      used: [
        { digest: digest(1), expiresAt: later(-1), accessVersion: 2 },
        { digest: digest(2), expiresAt: now.toISOString(), accessVersion: 2 },
        { digest: digest(3), expiresAt: later(3), accessVersion: 1 },
        { digest: digest(4), expiresAt: later(3), accessVersion: 2 },
      ],
    };
    const next = spendHandoff(log, handoff(5, 2), 2, now);
    assert.ok(next.ok);
    assert.deepEqual(next.log.used.map((entry) => entry.digest), [digest(4), digest(5)]);
  });

  test(`liste ${HANDOFF_MAX_USED} canlı kayıtla doluysa yeni anahtar açmaz (eskisi atılıp yeniden açılabilir olmasın)`, () => {
    const full: HandoffLog = { used: Array.from({ length: HANDOFF_MAX_USED }, (_, index) => ({ digest: digest(index), expiresAt: later(5), accessVersion: 1 })) };
    assert.deepEqual(spendHandoff(full, handoff(999), 1, now), { ok: false, reason: 'full' });
    // Kuşak artınca (erişimi kapat) liste boşalır.
    assert.ok(spendHandoff(full, handoff(999, 2), 2, now).ok);
  });

  test('dosya yoksa boş liste; bozuk dosya okunmaz (null): üzerine yazılıp kullanılmış anahtarlar unutulmasın', () => {
    assert.deepEqual(parseHandoffLog(null), { log: empty, sha: undefined });
    const stored = { content: { used: [{ digest: digest(1), expiresAt: later(1), accessVersion: 1 }] }, sha: 'abc' };
    assert.deepEqual(parseHandoffLog(stored), { log: stored.content, sha: 'abc' });
    for (const content of [null, [], { used: 'x' }, { used: [{ digest: 'kisa', expiresAt: later(1), accessVersion: 1 }] }, { used: [{ digest: digest(1), expiresAt: 'dun', accessVersion: 1 }] }]) {
      assert.equal(parseHandoffLog({ content, sha: 'abc' }), null, JSON.stringify(content));
    }
  });

  test('çıkış anı: ondan önce üretilmiş anahtar açmaz, sonra üretilen açar; an yalnız ileri gider', () => {
    const out = signOutHandoffs(empty, new Date(later(1)));
    assert.equal(out.notBefore, later(1));
    assert.deepEqual(spendHandoff(out, handoff(1, 1, later(7), now.toISOString()), 1, new Date(later(2))), { ok: false, reason: 'signedOut' });
    assert.equal(handoffRejection(out, handoff(1, 1, later(7), now.toISOString())), 'signedOut');
    // Google'ın saati biraz geride olabilir ve saniyeye yuvarlar: çıkıştan hemen sonraki giriş reddedilmez, eskisi reddedilir.
    const issued = (seconds: number) => ({ ...handoff(3, 1, later(8), new Date(Date.parse(later(1)) - seconds * 1000).toISOString()), idToken: true as const });
    assert.equal(handoffRejection(out, issued(3)), null);
    assert.ok(spendHandoff(out, issued(3), 1, new Date(later(2))).ok);
    assert.equal(handoffRejection(out, issued(30)), 'signedOut');
    const after = spendHandoff(out, handoff(2, 1, later(8), later(1.5)), 1, new Date(later(2)));
    assert.ok(after.ok);
    assert.equal(after.log.notBefore, later(1), 'çıkış anı budanmaz');
    assert.equal(signOutHandoffs(out, now).notBefore, later(1), 'eski sekmeden gelen çıkış anı geri almaz');
    assert.deepEqual(parseHandoffLog({ content: { notBefore: 'dun', used: [] }, sha: 'x' }), null);
  });

  test('iki süre: manifest anahtarı 2 gün, başka tarayıcıda açma bağlantısınınki 15 dk', () => {
    assert.equal(HANDOFF_TTL_DAYS, 2);
    assert.equal(HANDOFF_LINK_TTL_MINUTES, 15);
  });

  test('manifest anahtarı yalnız ana ekran uygulaması çerezi paylaşmayan Apple WebKit tarayıcılarına', () => {
    const UA = {
      iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      criOS: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
      fxiOS: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
      edgiOS: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15',
      android: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
      macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      macEdge: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70',
      windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
    };
    for (const name of ['iphone', 'ipadDesktop', 'criOS', 'fxiOS', 'edgiOS'] as const) assert.equal(mintsHandoff(UA[name]), true, name);
    for (const name of ['android', 'samsung', 'macChrome', 'macEdge', 'windowsChrome', 'firefoxMac'] as const) assert.equal(mintsHandoff(UA[name]), false, name);
    assert.equal(mintsHandoff(null), false);
    assert.equal(mintsHandoff(''), false);
  });

  test('adresten gelen anahtar yalnız JWT biçiminde ve üst sınırın altındaysa', () => {
    assert.equal(isHandoffToken('aaa.bbb.ccc'), true);
    assert.equal(isHandoffToken('eyJhbGciOiJIUzI1NiJ9.eyJ4IjoxfQ.c2lnbmF0dXJl-_'), true);
    for (const bad of [null, undefined, '', 'abc', 'a.b', 'a.b.c.d', 'a.b.c ', 'a.b.c&x=1', 'a.b.<c>', `${'a'.repeat(600)}.b.c`]) {
      assert.equal(isHandoffToken(bad), false, String(bad));
    }
  });
});
