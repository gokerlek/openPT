import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decodeJwt, SignJWT } from 'jose';
import { deleteClient, issueInvite, redeemInvite, revokeAccess, updateClient } from './clients-core.ts';
import {
  APP_REPO,
  clientStore,
  fakeBrowser,
  fakeClock,
  fakeGithub,
  fakeLoginCodes,
  LOGIN_CODE_PATH,
  seedClient,
  sessionStore,
  TEST_ENV,
} from './fake-github.ts';
import { GithubError } from './github/errors.ts';
import { LOGIN_CODE_MAX_PER_HOUR, LOGIN_CODE_MIN_INTERVAL_SECONDS, LOGIN_CODE_TTL_SECONDS, type LoginCode } from './pt-login.ts';
import {
  CLIENT_COOKIE,
  CLIENT_SESSION_DAYS,
  clientManifestLink,
  consumeOtp,
  createHandoffToken,
  createSession,
  endSession,
  issueLoginCode,
  OTP_COOKIE,
  PT_COOKIE,
  readAnySession,
  readClientSession,
  readHandoffToken,
  readPtSession,
  refreshClientSession,
  refreshesClientSession,
  securityHeaders,
  SESSION_DAYS,
  startOtpChallenge,
} from './session-core.ts';

const PT = TEST_ENV.ptEmail;
const OTHER = 'yabanci@example.com';
const LOGIN_READS = `read ${APP_REPO}/${LOGIN_CODE_PATH}`;
const wrongOf = (code: string) => (code === '000000' ? '111111' : '000000');

/**
 * Sahte GitHub'la yedek e-posta girişi. `requestCode` = POST /api/auth/otp: çerez yanıttan önce,
 * kod üretimi ve gönderim yanıttan sonra (`after`). `verify` = POST /api/auth/verify.
 */
function loginWorld(options: { appRepo?: 'none' | 'private' | 'public-fork' } = {}) {
  const gh = fakeGithub();
  const clock = fakeClock();
  if (options.appRepo !== 'none') {
    gh.addRepo(APP_REPO, options.appRepo === 'public-fork' ? { private: false, fork: true } : undefined);
  }
  const codes = fakeLoginCodes(gh);
  const mails: { to: string; code: string }[] = [];
  const store = (browser: ReturnType<typeof fakeBrowser>) => sessionStore(gh, clock, browser, codes.store);
  return {
    gh,
    clock,
    codes,
    mails,
    async requestCode(browser: ReturnType<typeof fakeBrowser>, email: string) {
      await startOtpChallenge(store(browser), email);
      const code = await issueLoginCode(store(browser), email);
      if (code) mails.push({ to: email, code });
      return code;
    },
    verify: (browser: ReturnType<typeof fakeBrowser>, email: string, code: string) => consumeOtp(store(browser), code, email),
    state: () => gh.get(APP_REPO, LOGIN_CODE_PATH) as LoginCode | undefined,
  };
}

describe('giriş kodu isteği: kimliksiz, yanıt her adreste aynı', () => {
  test('her adrese aynı çerez kurulur; kod yalnız yönetici adresine; dosyada ne kod ne adres var', async () => {
    const w = loginWorld();
    const pt = fakeBrowser();
    const other = fakeBrowser();
    const code = await w.requestCode(pt, PT);
    assert.match(code ?? '', /^\d{6}$/);
    assert.equal(await w.requestCode(other, OTHER), null);

    assert.deepEqual(pt.sets.map((cookie) => cookie.name), [OTP_COOKIE]);
    assert.deepEqual(other.sets.map((cookie) => cookie.name), [OTP_COOKIE]);
    assert.deepEqual(pt.sets[0]?.options, other.sets[0]?.options);
    const text = JSON.stringify(w.state());
    assert.equal(text.includes(code ?? '-'), false);
    assert.equal(text.includes('@'), false);
  });

  test('yönetici adresi değilse GitHub\'a hiç gidilmez', async () => {
    const w = loginWorld();
    for (let i = 0; i < 100; i += 1) await w.requestCode(fakeBrowser(), OTHER);
    assert.deepEqual(w.gh.calls, []);
  });

  test('oran sınırı önbellekten denetlenir: sınırdaki 100 istek GitHub\'dan en çok bir kez okur, repo\'ya bakmaz', async () => {
    const w = loginWorld();
    const browser = fakeBrowser();
    assert.ok(await w.requestCode(browser, PT));
    const reads = w.gh.count(LOGIN_READS);
    const checks = w.gh.count('repos.get');
    for (let i = 0; i < 100; i += 1) assert.equal(await w.requestCode(browser, PT), null);
    assert.ok(w.gh.count(LOGIN_READS) - reads <= 1, `okuma: ${w.gh.count(LOGIN_READS) - reads}`);
    assert.equal(w.gh.count('repos.get'), checks);
    assert.equal(w.gh.count('write '), 1);
    assert.equal(w.mails.length, 1);
  });

  test('saatlik sınır dolunca da GitHub\'a gidilmez; bir saat dolunca yeni kod', async () => {
    const w = loginWorld();
    const browser = fakeBrowser();
    for (let i = 0; i < LOGIN_CODE_MAX_PER_HOUR; i += 1) {
      assert.ok(await w.requestCode(browser, PT), `${i + 1}. kod`);
      w.clock.advance(LOGIN_CODE_MIN_INTERVAL_SECONDS);
    }
    const reads = w.gh.count(LOGIN_READS);
    for (let i = 0; i < 100; i += 1) assert.equal(await w.requestCode(browser, PT), null);
    assert.ok(w.gh.count(LOGIN_READS) - reads <= 1);
    w.clock.advance(3600);
    assert.ok(await w.requestCode(browser, PT));
  });

  test('taze kurulum (APP_REPO yok): repo önce özel açılır, yeni repo\'ya ilk yazma yeniden denenir, PT girer', async () => {
    const w = loginWorld({ appRepo: 'none' });
    w.gh.failNext('write', LOGIN_CODE_PATH, 404);
    w.gh.failNext('write', LOGIN_CODE_PATH, 409);
    const browser = fakeBrowser();
    const code = await w.requestCode(browser, PT);
    assert.ok(code, 'kod üretilip gönderilmeliydi');
    assert.equal(w.gh.hasRepo(APP_REPO), true);
    assert.equal(w.gh.count(`repos.create ${APP_REPO}`), 1);
    assert.deepEqual(w.codes.waits, [600, 1200]);
    assert.deepEqual(await w.verify(browser, PT, code), { ok: true, email: PT });
  });

  test('APP_REPO açık ya da fork: kod yazılmaz ve gönderilmez, sebep hatada; sonraki istekler repo\'ya bakmaz', async () => {
    const w = loginWorld({ appRepo: 'public-fork' });
    for (let i = 0; i < 100; i += 1) {
      await assert.rejects(w.requestCode(fakeBrowser(), PT), (error) => {
        assert.ok(error instanceof GithubError);
        assert.equal(error.status, 409);
        assert.match(error.message, /fork/);
        return true;
      });
    }
    assert.equal(w.gh.count('write '), 0);
    assert.equal(w.gh.count('repos.create'), 0);
    assert.equal(w.mails.length, 0);
    assert.equal(w.gh.count('repos.get'), 1);
  });
});

describe('giriş kodu denemesi: sayaç sunucuda', () => {
  test('eski çerezi yeniden göndermek sayacı atlatamaz: 3. yanlışta kilit, doğru kod da açmaz', async () => {
    const w = loginWorld();
    const browser = fakeBrowser();
    const code = (await w.requestCode(browser, PT)) ?? '';
    const replayed = browser.values.get(OTP_COOKIE) ?? '';
    const results: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      browser.values.set(OTP_COOKIE, replayed);
      const result = await w.verify(browser, PT, wrongOf(code));
      results.push(result.ok ? 'ok' : result.reason);
    }
    assert.deepEqual(results.slice(0, 3), ['invalid', 'invalid', 'too_many']);
    assert.ok(results.slice(3).every((reason) => reason === 'too_many'));
    browser.values.set(OTP_COOKIE, replayed);
    assert.deepEqual(await w.verify(browser, PT, code), { ok: false, reason: 'too_many' });
    assert.deepEqual([w.state()?.attempts, w.state()?.used], [3, false]);
  });

  test('sayaç yazılamazsa kod hiç karşılaştırılmaz: doğru kod bile açmaz', async () => {
    const w = loginWorld();
    const browser = fakeBrowser();
    const code = (await w.requestCode(browser, PT)) ?? '';
    w.gh.failNext('write', LOGIN_CODE_PATH, 403, 'Giriş kodu denendi');
    await assert.rejects(w.verify(browser, PT, code), (error) => error instanceof GithubError && error.status === 403);
    assert.deepEqual([w.state()?.attempts, w.state()?.used], [0, false]);
    assert.equal(browser.values.has(OTP_COOKIE), true);
  });

  test('aynı anda iki yanlış deneme: sayacı yalnız biri yazar, öteki hiç denenmez', async () => {
    const w = loginWorld();
    const first = fakeBrowser();
    const code = (await w.requestCode(first, PT)) ?? '';
    const second = fakeBrowser({ [OTP_COOKIE]: first.values.get(OTP_COOKIE) ?? '' });
    const outcomes = await Promise.allSettled([w.verify(first, PT, wrongOf(code)), w.verify(second, PT, wrongOf(code))]);
    const summary = outcomes
      .map((outcome) =>
        outcome.status === 'fulfilled'
          ? outcome.value.ok ? 'ok' : outcome.value.reason
          : `hata ${(outcome.reason as GithubError).status}`,
      )
      .sort();
    assert.deepEqual(summary, ['hata 409', 'invalid']);
    assert.equal(w.state()?.attempts, 1);
  });

  test('aynı anda iki doğru kod: yalnız biri girer', async () => {
    const w = loginWorld();
    const first = fakeBrowser();
    const code = (await w.requestCode(first, PT)) ?? '';
    const second = fakeBrowser({ [OTP_COOKIE]: first.values.get(OTP_COOKIE) ?? '' });
    const outcomes = await Promise.allSettled([w.verify(first, PT, code), w.verify(second, PT, code)]);
    const opened = outcomes.filter((outcome) => outcome.status === 'fulfilled' && outcome.value.ok);
    assert.equal(opened.length, 1);
    assert.equal(w.state()?.used, true);
  });

  test('doğru kod bir kez açar ve çerezi siler; süresi dolan kod açmaz', async () => {
    const w = loginWorld();
    const browser = fakeBrowser();
    const code = (await w.requestCode(browser, PT)) ?? '';
    assert.deepEqual(await w.verify(browser, PT, code), { ok: true, email: PT });
    assert.equal(browser.values.has(OTP_COOKIE), false);
    assert.equal((await w.verify(browser, PT, code)).ok, false);

    w.clock.advance(LOGIN_CODE_MIN_INTERVAL_SECONDS);
    const late = fakeBrowser();
    const expiring = (await w.requestCode(late, PT)) ?? '';
    const cookie = late.values.get(OTP_COOKIE) ?? '';
    w.clock.advance(LOGIN_CODE_TTL_SECONDS);
    late.values.set(OTP_COOKIE, cookie);
    assert.deepEqual(await w.verify(late, PT, expiring), { ok: false, reason: 'expired' });
  });

  test('kilitli, kullanılmış ya da kodsuz durumda karar önbellekten: GitHub\'a gidilmez', async () => {
    const w = loginWorld();
    const browser = fakeBrowser();
    const code = (await w.requestCode(browser, PT)) ?? '';
    const cookie = browser.values.get(OTP_COOKIE) ?? '';
    for (let i = 0; i < 3; i += 1) await w.verify(browser, PT, wrongOf(code));
    const before = { reads: w.gh.count(LOGIN_READS), writes: w.gh.count('write ') };
    for (let i = 0; i < 100; i += 1) {
      browser.values.set(OTP_COOKIE, cookie);
      assert.deepEqual(await w.verify(browser, PT, code), { ok: false, reason: 'too_many' });
    }
    assert.ok(w.gh.count(LOGIN_READS) - before.reads <= 1, `okuma: ${w.gh.count(LOGIN_READS) - before.reads}`);
    assert.equal(w.gh.count('write '), before.writes);

    // Kod hiç yokken (ör. yalnız çerez kuruldu) de GitHub'a en çok bir kez gidilir.
    const empty = loginWorld();
    const lonely = fakeBrowser();
    await startOtpChallenge(sessionStore(empty.gh, empty.clock, lonely, empty.codes.store), PT);
    for (let i = 0; i < 100; i += 1) assert.deepEqual(await empty.verify(lonely, PT, '123456'), { ok: false, reason: 'expired' });
    assert.ok(empty.gh.count(LOGIN_READS) <= 1);
  });

  test('başka adres ya da başka adresin çerezi: "kod hatalı", GitHub\'a gidilmez', async () => {
    const w = loginWorld();
    const pt = fakeBrowser();
    const code = (await w.requestCode(pt, PT)) ?? '';
    const calls = w.gh.calls.length;
    assert.deepEqual(await w.verify(pt, OTHER, code), { ok: false, reason: 'invalid' });
    const other = fakeBrowser();
    await w.requestCode(other, OTHER);
    assert.deepEqual(await w.verify(other, OTHER, code), { ok: false, reason: 'invalid' });
    assert.equal(w.gh.calls.length, calls);
  });
});

describe('oturumlar', () => {
  test('PT ve danışan ayrı çerezde: biri ötekini ezmez, çıkış yalnız o rolü kapatır', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const client = seedClient(gh, clock);
    const browser = fakeBrowser();
    const store = sessionStore(gh, clock, browser);
    await createSession(store, { role: 'client', clientId: client.id, accessVersion: 1 });
    await createSession(store, { role: 'pt', via: 'github', subject: 'GokerLek' });
    assert.deepEqual(await readPtSession(store), { role: 'pt', via: 'github', subject: 'GokerLek' });
    assert.deepEqual(await readClientSession(store), { role: 'client', clientId: client.id, accessVersion: 1 });
    await endSession(store, 'pt');
    assert.equal(await readPtSession(store), null);
    assert.notEqual(await readClientSession(store), null);
    assert.ok(browser.sets.every((cookie) => cookie.options.httpOnly && cookie.options.secure && cookie.options.sameSite === 'lax'));
  });

  test('eski çerezdeki kare kod anı (şifre düzeninden kalma) okunur ama oturuma taşınmaz', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const at = Math.floor(clock.now().getTime() / 1000);
    const legacy = await new SignJWT({ role: 'client', clientId: 'c_abc12345', accessVersion: 1, joinedAt: clock.now().toISOString() })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(at)
      .setExpirationTime(at + 30 * 24 * 60 * 60)
      .sign(new TextEncoder().encode(TEST_ENV.secret));
    const browser = fakeBrowser({ [CLIENT_COOKIE]: legacy });
    assert.deepEqual(await readClientSession(sessionStore(gh, clock, browser)), { role: 'client', clientId: 'c_abc12345', accessVersion: 1 });
  });

  test('e-postayla açılmış PT oturumu yedek yol kapanınca düşer; GitHub oturumu durur', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const email = fakeBrowser();
    await createSession(sessionStore(gh, clock, email), { role: 'pt', via: 'email', subject: PT });
    const github = fakeBrowser();
    await createSession(sessionStore(gh, clock, github), { role: 'pt', via: 'github', subject: 'gokerlek' });
    const closed = { ...TEST_ENV, emailLogin: false };
    const codes = fakeLoginCodes(gh).store;
    assert.equal(await readPtSession(sessionStore(gh, clock, email, codes, closed)), null);
    assert.notEqual(await readPtSession(sessionStore(gh, clock, github, codes, closed)), null);
    assert.notEqual(await readPtSession(sessionStore(gh, clock, email)), null);
  });

  test('eski düzen: PT çerezindeki danışan oturumu okunur; PT girince kendi çerezine taşınır', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const client = seedClient(gh, clock);
    const legacy = fakeBrowser();
    await createSession(sessionStore(gh, clock, legacy), { role: 'client', clientId: client.id, accessVersion: 1 });
    const browser = fakeBrowser({ [PT_COOKIE]: legacy.values.get(CLIENT_COOKIE) ?? '' });
    const store = sessionStore(gh, clock, browser);
    assert.equal((await readClientSession(store))?.clientId, client.id);
    await createSession(store, { role: 'pt', via: 'github', subject: 'gokerlek' });
    assert.equal(browser.values.get(CLIENT_COOKIE), legacy.values.get(CLIENT_COOKIE));
    assert.equal((await readPtSession(store))?.role, 'pt');
    assert.equal((await readClientSession(store))?.clientId, client.id);
  });
});

describe('kayan danışan oturumu: 400 gün, kullanıldıkça yenilenir (proxy)', () => {
  const DAY = 24 * 60 * 60;
  const key = new TextEncoder().encode(TEST_ENV.secret);
  /** Elle imzalanmış yük (bozuk ya da başka amaçlı çerez denemeleri için). */
  const signed = (payload: Record<string, unknown>, clock: ReturnType<typeof fakeClock>, secret = key) => {
    const at = Math.floor(clock.now().getTime() / 1000);
    return new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt(at).setExpirationTime(at + 30 * DAY).sign(secret);
  };

  test('danışan çerezi 400 gün, PT çerezi 30 gün (PT değişmez)', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const browser = fakeBrowser();
    const store = sessionStore(gh, clock, browser);
    await createSession(store, { role: 'client', clientId: 'c_abc12345', accessVersion: 1 });
    await createSession(store, { role: 'pt', via: 'github', subject: 'gokerlek' });
    assert.equal(CLIENT_SESSION_DAYS, 400);
    assert.equal(SESSION_DAYS, 30);
    assert.equal(browser.sets.find((cookie) => cookie.name === CLIENT_COOKIE)?.options.maxAge, 400 * DAY);
    assert.equal(browser.sets.find((cookie) => cookie.name === PT_COOKIE)?.options.maxAge, 30 * DAY);
  });

  test('bir günden eski oturum aynı kimlik ve kuşakla yeniden imzalanır; süre baştan başlar', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const browser = fakeBrowser();
    const store = () => sessionStore(gh, clock, browser);
    await createSession(store(), { role: 'client', clientId: 'c_abc12345', accessVersion: 3 });
    const first = browser.values.get(CLIENT_COOKIE);

    clock.advance(DAY - 60);
    assert.equal(await refreshClientSession(store()), false, 'bir günden yeni: dokunulmaz');
    assert.equal(browser.sets.length, 1);

    clock.advance(120);
    assert.equal(await refreshClientSession(store()), true);
    assert.equal(browser.sets.length, 2);
    const renewed = browser.sets.at(-1);
    assert.equal(renewed?.name, CLIENT_COOKIE);
    assert.notEqual(renewed?.value, first);
    assert.deepEqual(renewed?.options, { httpOnly: true, sameSite: 'lax', secure: true, path: '/', maxAge: 400 * DAY });
    assert.deepEqual(await readClientSession(store()), { role: 'client', clientId: 'c_abc12345', accessVersion: 3 });
    assert.equal(await refreshClientSession(store()), false, 'yeni yazılan çerez bir gün daha yenilenmez');

    // İlk çerezin 400 günü dolsa da kullanılan oturum açık kalır.
    clock.advance(399 * DAY);
    assert.equal((await readClientSession(store()))?.clientId, 'c_abc12345');
  });

  test('400 gün hiç açılmazsa oturum biter; süresi dolmuş çerez yenilenmez', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const browser = fakeBrowser();
    const store = () => sessionStore(gh, clock, browser);
    await createSession(store(), { role: 'client', clientId: 'c_abc12345', accessVersion: 1 });
    clock.advance(400 * DAY + 1);
    assert.equal(await readClientSession(store()), null);
    assert.equal(await refreshClientSession(store()), false);
    assert.equal(browser.sets.length, 1);
  });

  test('imzası, rolü ya da alanları geçersiz çerez yenilenmez', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const other = new TextEncoder().encode('baska-bir-sir-0123456789abcdef');
    const cookies = [
      'bozuk',
      await signed({ role: 'client', clientId: 'c_abc12345', accessVersion: 1 }, clock, other),
      await signed({ role: 'pt', via: 'github', subject: 'gokerlek' }, clock),
      await signed({ role: 'client', clientId: 'c_abc12345' }, clock),
      await signed({ role: 'client', accessVersion: 1 }, clock),
      await signed({ clientId: 'c_abc12345', accessVersion: 1 }, clock),
    ];
    clock.advance(2 * DAY);
    for (const [index, value] of cookies.entries()) {
      const browser = fakeBrowser({ [CLIENT_COOKIE]: value });
      assert.equal(await refreshClientSession(sessionStore(gh, clock, browser)), false, String(index));
      assert.equal(browser.sets.length, 0, String(index));
    }
  });

  test('yeniden imzalanan oturum yalnız oturumun alanlarını taşır (çerezdeki fazlalık kopyalanmaz)', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const browser = fakeBrowser({
      [CLIENT_COOKIE]: await signed({ role: 'client', clientId: 'c_abc12345', accessVersion: 2, extra: 'x' }, clock),
    });
    clock.advance(2 * DAY);
    assert.equal(await refreshClientSession(sessionStore(gh, clock, browser)), true);
    const payload = decodeJwt(browser.values.get(CLIENT_COOKIE) ?? '');
    assert.deepEqual(
      Object.keys(payload).sort(),
      ['accessVersion', 'aud', 'clientId', 'exp', 'iat', 'role'],
    );
  });

  test('PT oturumu kaymaz ve dokunulmaz', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const browser = fakeBrowser();
    await createSession(sessionStore(gh, clock, browser), { role: 'pt', via: 'github', subject: 'gokerlek' });
    clock.advance(2 * DAY);
    assert.equal(await refreshClientSession(sessionStore(gh, clock, browser)), false);
    assert.equal(browser.sets.length, 1);
    clock.advance(29 * DAY);
    assert.equal(await readPtSession(sessionStore(gh, clock, browser)), null, 'PT oturumu 30 günde biter');
  });

  test('yenileme kuşak denetimini atlamaz: erişimi kapatılmış oturum yenilense de açmaz', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const clients = clientStore(gh, clock);
    const client = seedClient(gh, clock);
    const browser = fakeBrowser();
    await createSession(sessionStore(gh, clock, browser), { role: 'client', clientId: client.id, accessVersion: 1 });
    await revokeAccess(clients.store, client.id);
    clock.advance(2 * DAY);
    assert.equal(await refreshClientSession(sessionStore(gh, clock, browser)), true);
    assert.equal((await readClientSession(sessionStore(gh, clock, browser)))?.accessVersion, 1, 'kuşak aynı kaldı');
    assert.equal(await readAnySession(sessionStore(gh, clock, browser)), null);
  });

  test('/giris yanıtı Referer göndermez (adres aktarım anahtarı taşıyabilir); başka sayfalar varsayılanda', () => {
    assert.deepEqual(securityHeaders('/giris'), { 'Referrer-Policy': 'no-referrer' });
    for (const path of ['/me', '/join', '/giris/x', '/girisler', '/dashboard']) assert.deepEqual(securityHeaders(path), {}, path);
  });

  test('yalnız danışan sayfalarının gerçek gezinmesinde (oturum yazan uçlarla ve yoldaki isteklerle çakışmaz)', () => {
    const navigation = (method: string, path: string, extra: { fetchMode?: string | null; prefetch?: boolean } = {}) =>
      refreshesClientSession({ method, path, fetchMode: 'navigate', prefetch: false, ...extra });
    for (const path of ['/me', '/me/ayarlar', '/me/gecmis/s_1', '/me/antrenman']) assert.equal(navigation('GET', path), true, path);
    for (const [method, path] of [
      ['POST', '/me'],
      ['HEAD', '/me'],
      ['GET', '/meals'],
      ['GET', '/api/me/water'],
      ['GET', '/giris'],
      ['GET', '/join'],
      ['POST', '/api/auth/logout'],
      ['GET', '/dashboard'],
    ] as const) {
      assert.equal(navigation(method, path), false, `${method} ${path}`);
    }
    // RSC isteği ve ön yükleme: çıkışın sildiği çerezi geç gelen yanıt yeniden yazmasın.
    assert.equal(navigation('GET', '/me', { fetchMode: 'cors' }), false, 'RSC isteği');
    assert.equal(navigation('GET', '/me', { fetchMode: 'same-origin' }), false);
    assert.equal(navigation('GET', '/me', { fetchMode: null }), false, 'Sec-Fetch-Mode yok');
    assert.equal(navigation('GET', '/me', { prefetch: true }), false, 'ön yükleme');
  });

  test('oturum çerezi kendi amacını taşır (aud: pc:session); eski çerez okunur ve hemen amaçlı yeniden imzalanır', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const fresh = fakeBrowser();
    await createSession(sessionStore(gh, clock, fresh), { role: 'client', clientId: 'c_abc12345', accessVersion: 1 });
    await createSession(sessionStore(gh, clock, fresh), { role: 'pt', via: 'github', subject: 'gokerlek' });
    assert.equal(decodeJwt(fresh.values.get(CLIENT_COOKIE) ?? '').aud, 'pc:session');
    assert.equal(decodeJwt(fresh.values.get(PT_COOKIE) ?? '').aud, 'pc:session');

    const legacy = fakeBrowser({ [CLIENT_COOKIE]: await signed({ role: 'client', clientId: 'c_abc12345', accessVersion: 1 }, clock) });
    assert.deepEqual(await readClientSession(sessionStore(gh, clock, legacy)), { role: 'client', clientId: 'c_abc12345', accessVersion: 1 });
    clock.advance(60);
    assert.equal(await refreshClientSession(sessionStore(gh, clock, legacy)), true, 'amaçsız çerez bir günü beklemeden yenilenir');
    assert.equal(decodeJwt(legacy.values.get(CLIENT_COOKIE) ?? '').aud, 'pc:session');
    assert.equal(await refreshClientSession(sessionStore(gh, clock, legacy)), false);

    const ptLegacy = fakeBrowser({ [PT_COOKIE]: await signed({ role: 'pt', via: 'github', subject: 'gokerlek' }, clock) });
    assert.equal((await readPtSession(sessionStore(gh, clock, ptLegacy)))?.role, 'pt', 'eski PT çerezi de geçerli');
  });

  test('başka amaçlı imzalı yük oturum değildir (rol taşısa da)', async () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    const key = new TextEncoder().encode(TEST_ENV.secret);
    const at = Math.floor(clock.now().getTime() / 1000);
    const withAudience = (payload: Record<string, unknown>, audience: string) =>
      new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt(at).setExpirationTime(at + DAY).setAudience(audience).sign(key);
    const client = fakeBrowser({ [CLIENT_COOKIE]: await withAudience({ role: 'client', clientId: 'c_abc12345', accessVersion: 1 }, 'pc:handoff') });
    assert.equal(await readClientSession(sessionStore(gh, clock, client)), null);
    clock.advance(2 * DAY - 1);
    assert.equal(await refreshClientSession(sessionStore(gh, clock, client)), false);
    const pt = fakeBrowser({ [PT_COOKIE]: await withAudience({ role: 'pt', via: 'github', subject: 'gokerlek' }, 'baska') });
    assert.equal(await readPtSession(sessionStore(gh, clock, pt)), null);
  });
});

describe('aktarım anahtarı: iPhone ana ekran uygulaması kendiliğinden girer', () => {
  const DAY = 24 * 60 * 60;
  const ID = 'c_abc12345';
  const world = () => {
    const gh = fakeGithub();
    const clock = fakeClock();
    return { gh, clock, store: (browser = fakeBrowser(), env = TEST_ENV) => sessionStore(gh, clock, browser, undefined, env) };
  };

  test('imzalı, amacı "handoff"; kimlik, kuşak, rastgele nonce ve 7 gün taşır', async () => {
    const { clock, store } = world();
    const token = await createHandoffToken(store(), { clientId: ID, accessVersion: 3 });
    assert.match(token, /^[\w-]+\.[\w-]+\.[\w-]+$/);
    const payload = decodeJwt(token);
    assert.equal(payload.purpose, 'handoff');
    assert.equal('role' in payload, false, 'oturum değil');
    assert.equal((payload.exp ?? 0) - (payload.iat ?? 0), 2 * DAY);
    assert.match(String(payload.nonce), /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(await readHandoffToken(store(), token, ID), {
      clientId: ID,
      accessVersion: 3,
      // Nonce'un kendisi dışarı çıkmaz: yalnız özeti (tek kullanım listesi ve önbelleği bununla).
      digest: createHash('sha256').update(String(payload.nonce)).digest('base64url'),
      issuedAt: clock.now().toISOString(),
      expiresAt: new Date(clock.now().getTime() + 2 * DAY * 1000).toISOString(),
    });
    const other = decodeJwt(await createHandoffToken(store(), { clientId: ID, accessVersion: 3 }));
    assert.notEqual(other.nonce, payload.nonce, 'her anahtarın kendi nonce\'u');
  });

  test('ekranda görünen bağlantının anahtarı 15 dk geçerli (manifest\'inki 7 gün)', async () => {
    const { clock, store } = world();
    const token = await createHandoffToken(store(), { clientId: ID, accessVersion: 1 }, 'link');
    const payload = decodeJwt(token);
    assert.equal((payload.exp ?? 0) - (payload.iat ?? 0), 15 * 60);
    clock.advance(15 * 60 - 1);
    assert.notEqual(await readHandoffToken(store(), token, ID), null);
    clock.advance(1);
    assert.equal(await readHandoffToken(store(), token, ID), null, '15 dk doldu');
  });

  test('süresi dolmuş, başka kimliğin, başka sırla imzalanmış ya da bozuk anahtar okunmaz', async () => {
    const { clock, store } = world();
    const token = await createHandoffToken(store(), { clientId: ID, accessVersion: 1 });
    assert.equal(await readHandoffToken(store(), token, 'c_baska123'), null, 'başka kimlik');
    assert.equal(await readHandoffToken(store(fakeBrowser(), { ...TEST_ENV, secret: 'baska-bir-sir-0123456789abcdef' }), token, ID), null, 'başka sır');
    const [head, body, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...decodeJwt(token), clientId: 'c_baska123' })).toString('base64url');
    for (const bad of ['', 'bozuk', `${token}x`, `${head}.${forged}.${signature}`, `${head}.${body}`, `${'a'.repeat(600)}.${body}.${signature}`]) {
      assert.equal(await readHandoffToken(store(), bad, ID), null, bad.slice(0, 20));
    }
    clock.advance(2 * DAY - 1);
    assert.notEqual(await readHandoffToken(store(), token, ID), null, 'son saniye');
    clock.advance(1);
    assert.equal(await readHandoffToken(store(), token, ID), null, '2 gün doldu');
  });

  test('anahtar kendi amacını taşır (aud: pc:handoff); amaçsız ya da başka amaçlı yük anahtar değildir', async () => {
    const { clock, store } = world();
    assert.equal(decodeJwt(await createHandoffToken(store(), { clientId: ID, accessVersion: 1 })).aud, 'pc:handoff');
    const key = new TextEncoder().encode(TEST_ENV.secret);
    const at = Math.floor(clock.now().getTime() / 1000);
    const payload = { purpose: 'handoff', clientId: ID, accessVersion: 1, nonce: 'a'.repeat(22) };
    const build = (audience?: string) => {
      const jwt = new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt(at).setExpirationTime(at + DAY);
      return (audience ? jwt.setAudience(audience) : jwt).sign(key);
    };
    assert.notEqual(await readHandoffToken(store(), await build('pc:handoff'), ID), null);
    assert.equal(await readHandoffToken(store(), await build(), ID), null, 'amaçsız');
    assert.equal(await readHandoffToken(store(), await build('pc:session'), ID), null, 'oturum amaçlı');
  });

  test('amaçlar karışmaz: oturum çerezi anahtar, anahtar oturum çerezi olarak geçmez', async () => {
    const { clock, store } = world();
    const browser = fakeBrowser();
    await createSession(store(browser), { role: 'client', clientId: ID, accessVersion: 1 });
    assert.equal(await readHandoffToken(store(), browser.values.get(CLIENT_COOKIE) ?? '', ID), null);

    const token = await createHandoffToken(store(), { clientId: ID, accessVersion: 1 });
    clock.advance(2 * DAY);
    for (const name of [CLIENT_COOKIE, PT_COOKIE]) {
      const jar = fakeBrowser({ [name]: token });
      assert.equal(await readClientSession(store(jar)), null, name);
      assert.equal(await readPtSession(store(jar)), null, name);
      assert.equal(await refreshClientSession(store(jar)), false, name);
      assert.equal(jar.sets.length, 0, name);
    }
    const key = new TextEncoder().encode(TEST_ENV.secret);
    const at = Math.floor(clock.now().getTime() / 1000);
    const both = await new SignJWT({ purpose: 'handoff', role: 'client', clientId: ID, accessVersion: 1, nonce: 'a'.repeat(22) })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(at)
      .setExpirationTime(at + DAY)
      .sign(key);
    assert.equal(await readHandoffToken(store(), both, ID), null, 'rol taşıyan yük anahtar değildir');
  });

  test('manifest bağlantısı anahtarı yalnız oturumu açık danışana ve yalnız kendi kimliğinde verir', async () => {
    const { store } = world();
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
    const anonymous = store();
    assert.equal(await clientManifestLink(anonymous, undefined, iphone), '/manifest.webmanifest');
    assert.equal(await clientManifestLink(anonymous, ID, iphone), `/manifest.webmanifest?c=${ID}`);

    const pt = fakeBrowser();
    await createSession(store(pt), { role: 'pt', via: 'github', subject: 'gokerlek' });
    assert.equal(await clientManifestLink(store(pt), ID, iphone), `/manifest.webmanifest?c=${ID}`, 'PT oturumu anahtar almaz');

    const browser = fakeBrowser();
    await createSession(store(browser), { role: 'client', clientId: ID, accessVersion: 4 });
    // Android ve masaüstü Chrome'da uygulama tarayıcının çerezini paylaşır: anahtar hiç üretilmez (adrese ve günlüğe girmez).
    const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    assert.equal(await clientManifestLink(store(browser), undefined, android), `/manifest.webmanifest?c=${ID}`);
    assert.equal(await clientManifestLink(store(browser), ID, null), `/manifest.webmanifest?c=${ID}`);
    for (const href of [await clientManifestLink(store(browser), undefined, iphone), await clientManifestLink(store(browser), ID, iphone)]) {
      const match = /^\/manifest\.webmanifest\?c=c_abc12345&h=([\w.-]+)$/.exec(href);
      assert.ok(match, href);
      // Anahtar oturumun kuşağını taşır (kayıttakini değil): eski kuşaktaki oturumun anahtarı da açmaz.
      assert.equal((await readHandoffToken(store(), match[1] ?? '', ID))?.accessVersion, 4);
    }
    assert.equal(await clientManifestLink(store(browser), 'c_baska123', iphone), '/manifest.webmanifest?c=c_baska123', 'başka danışanın sayfası');
    assert.equal(await clientManifestLink(store(browser), '<script>', iphone), '/manifest.webmanifest');
  });
});

describe('iki role açık okuma uçları: danışan çerezi kayıtla doğrulanır (SPEC §5)', () => {
  /** Katılmış danışan: davet → giriş → çerez. */
  async function joinedClient() {
    const gh = fakeGithub();
    const clock = fakeClock();
    const clients = clientStore(gh, clock);
    const client = seedClient(gh, clock);
    const browser = fakeBrowser();
    const join = async () => {
      // Kapatmayla AYNI anda üretilen davet de kapatılmış sayılır (`revokedInvite`); saat ilerler.
      clock.advance(1);
      const { code } = await issueInvite(clients.store, client.id);
      clock.advance(1);
      const joined = await redeemInvite(clients.store, client.id, code);
      assert.ok(joined.ok);
      await createSession(sessionStore(gh, clock, browser), {
        role: 'client',
        clientId: client.id,
        accessVersion: joined.client.access.version,
      });
      clock.advance(1);
    };
    await join();
    return { gh, clock, clients, client, browser, join, session: () => readAnySession(sessionStore(gh, clock, browser)) };
  }

  test('erişim kapatılınca, arşivlenince ya da silinince oturum düşer', async () => {
    const w = await joinedClient();
    assert.deepEqual(await w.session(), { role: 'client', clientId: w.client.id, accessVersion: 1 });

    await revokeAccess(w.clients.store, w.client.id);
    assert.equal(await w.session(), null, 'erişimi kapatılmış');

    await w.join();
    assert.equal((await w.session())?.role, 'client');
    const input = { name: w.client.name, note: '', status: 'archived' as const, healthEnabled: false, healthFields: [] };
    await updateClient(w.clients.store, w.client.id, input);
    assert.equal(await w.session(), null, 'arşivlenmiş');

    await deleteClient(w.clients.store, w.client.id);
    assert.equal(w.gh.hasRepo(`client-${w.client.id}`), false);
    assert.equal(await w.session(), null, 'silinmiş');
  });

  test('PT çerezi geçerliyse danışan kaydı hiç okunmaz', async () => {
    const w = await joinedClient();
    await createSession(sessionStore(w.gh, w.clock, w.browser), { role: 'pt', via: 'github', subject: 'gokerlek' });
    w.gh.failNext('read', 'client.json', 502);
    const calls = w.gh.calls.length;
    assert.equal((await w.session())?.role, 'pt');
    assert.equal(w.gh.calls.length, calls);
  });

  test('kayıt okunamazsa hata fırlar: "erişimin kapandı" denmez, uç hatayı kendisi yanıta çevirir', async () => {
    const w = await joinedClient();
    w.gh.failNext('read', 'client.json', 502);
    await assert.rejects(w.session(), (error) => error instanceof GithubError && error.status === 502);
  });
});
