import * as v from 'valibot';
import { DEFAULT_LOCALE, type Locale } from '../i18n/locale.ts';
import { authMessages } from '../i18n/messages/auth/index.ts';
import type { RouteResult } from './client-auth-routes.ts';
import type { signInClient } from './clients-core.ts';
import { tokenHex } from './color.ts';
import { describeError } from './github/errors.ts';
import {
  enabledProviders,
  ID_TOKEN_MAX_LENGTH,
  NONCE_PATTERN,
  PROVIDER_IDS,
  type Audiences,
  type Identity,
  type Provider,
  type VerifyIdToken,
} from './id-token.ts';
import type { Client } from './schemas/client.ts';
import type { AppConfig } from './schemas/config.ts';
import type { ClientSession } from './session-core.ts';

/**
 * Apple uygulamalarının uçları (SPEC §5 "Uygulamadan giriş"): `/api/app/giris`, `/api/app/oturum`, `/api/app/sunucu`.
 * Uygulama kararını `code` ile verir, `error` gösterilecek metindir. Belirteç, nonce ve e-posta ne yanıta ne günlüğe
 * yazılır.
 */

/** Uygulamanın konuştuğu sözleşmenin sürümü; geriye uymayan değişiklikte artar. */
export const APP_API_VERSION = 1;

const signInBody = v.object({
  provider: v.picklist(PROVIDER_IDS),
  idToken: v.pipe(v.string(), v.maxLength(ID_TOKEN_MAX_LENGTH)),
  nonce: v.pipe(v.string(), v.regex(NONCE_PATTERN)),
});

function account(client: Client, locale: Locale): RouteResult {
  return { status: 200, body: { role: 'client', clientId: client.id, name: client.name, locale } };
}

/**
 * Google ya da Apple hesabıyla giriş. Kayıtsız, arşivli, erişimi kapatılmış ve başka hesaba bağlı danışan aynı yanıtı
 * alır (404 `account_not_found`). GitHub'a ya da sağlayıcının anahtarlarına ulaşılamazsa 502: "hesap yok" denmez.
 */
export async function appSignInRoute(
  deps: {
    providers: Provider[];
    verify: VerifyIdToken;
    signIn(identity: Identity): ReturnType<typeof signInClient>;
    createSession(session: ClientSession): Promise<void>;
    log(message: string): void;
    locale?: Locale;
  },
  input: unknown,
): Promise<RouteResult> {
  const locale = deps.locale ?? DEFAULT_LOCALE;
  const t = authMessages(locale).routes;
  const unavailable = { status: 502, body: { error: t.unavailable, code: 'unavailable' } };
  const invalidToken = { status: 401, body: { error: t.app.tokenInvalid, code: 'token_invalid' } };
  const body = v.safeParse(signInBody, input);
  if (!body.success) return { status: 400, body: { error: t.invalidRequest, code: 'invalid_request' } };
  const { provider } = body.output;
  if (!deps.providers.includes(provider)) return { status: 404, body: { error: t.app.providerOff, code: 'provider_off' } };
  try {
    const identity = await deps.verify(body.output);
    if (!identity) return invalidToken;
    const result = await deps.signIn(identity);
    if (!result.ok) {
      if (result.reason === 'unregistered') return { status: 404, body: { error: t.app.accountNotFound, code: 'account_not_found' } };
      return result.reason === 'used' ? invalidToken : unavailable;
    }
    const { client } = result;
    await deps.createSession({ role: 'client', clientId: client.id, accessVersion: client.access.version });
    return account(client, locale);
  } catch (error) {
    deps.log(`[uygulama-giris] ${provider}: ${describeError(error)}`);
    return unavailable;
  }
}

/**
 * Kim girişli; oturumu da kaydırır (uygulama sayfa gezinmesi yapmaz). Önce kayıt denetlenir: erişimi kapanmış oturum
 * yenilenmez, çerezi silinir. Kayıt okunamazsa 502, çerez kalır.
 */
export async function appSessionRoute(deps: {
  session: ClientSession | null;
  client(session: ClientSession): Promise<Client | null>;
  refresh(): Promise<unknown>;
  endSession(): Promise<void>;
  log(message: string): void;
  locale?: Locale;
}): Promise<RouteResult> {
  const locale = deps.locale ?? DEFAULT_LOCALE;
  const t = authMessages(locale).routes;
  const signedOut = { status: 401, body: { error: t.signedOut, code: 'signed_out' } };
  if (!deps.session) return signedOut;
  let client: Client | null;
  try {
    client = await deps.client(deps.session);
  } catch (error) {
    deps.log(`[uygulama-oturum] ${deps.session.clientId}: ${describeError(error)}`);
    return { status: 502, body: { error: t.unavailable, code: 'unavailable' } };
  }
  if (!client) {
    await deps.endSession();
    return signedOut;
  }
  await deps.refresh();
  return account(client, locale);
}

/** Girişten önce gereken, herkese açık bilgi. İstemci kimlikleri sır değildir (uygulamanın paketinde de durur). */
export function serverInfo(config: AppConfig, audiences: Audiences, origin: string) {
  const mode = config.theme === 'light' ? 'light' : 'dark';
  return {
    apiVersion: APP_API_VERSION,
    appName: config.appName,
    // Web'deki öncelik: palet, sonra vurgu rengi, sonra temanın kendi rengi.
    primaryColor: config.palette?.[mode].primary ?? config.accent ?? tokenHex(mode, 'primary'),
    logoUrl: config.logo ? `${origin}/api/brand/logo` : null,
    providers: enabledProviders(audiences).map((id) => ({ id, clientIds: audiences[id] })),
  };
}
