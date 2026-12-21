import { createHash } from 'node:crypto';
import { errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import * as v from 'valibot';
import { normalizeSignInEmail } from './schemas/client.ts';

/**
 * Google ve Apple'ın kimlik belirteci (OpenID Connect ID token; SPEC §5 "Uygulamadan giriş") — saf: anahtarlar, izinli
 * istemci kimlikleri ve saat dışarıdan verilir. Yeni sağlayıcı bu tabloya bir satırdır.
 */
export const PROVIDER_IDS = ['google', 'apple'] as const;
export type Provider = (typeof PROVIDER_IDS)[number];

export const PROVIDERS: Record<Provider, { issuers: string[]; jwks: string }> = {
  google: { issuers: ['https://accounts.google.com', 'accounts.google.com'], jwks: 'https://www.googleapis.com/oauth2/v3/certs' },
  apple: { issuers: ['https://appleid.apple.com'], jwks: 'https://appleid.apple.com/auth/keys' },
};

/** Sağlayıcı başına kabul edilen istemci kimlikleri (`aud`). Boşsa o sağlayıcı kapalıdır. */
export type Audiences = Record<Provider, string[]>;

/** Ortam değişkeni: virgül ya da boşlukla ayrılmış istemci kimlikleri. */
export function parseAudiences(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(/[\s,]+/).filter(Boolean))];
}

export function enabledProviders(audiences: Audiences): Provider[] {
  return PROVIDER_IDS.filter((id) => audiences[id].length > 0);
}

/** Uygulamanın her girişte ürettiği rastgele değer; belirteçte SHA-256 özeti (hex) durur. */
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
export const ID_TOKEN_MAX_LENGTH = 8192;

/** Doğrulanmış kimlik. Nonce'un kendisi buradan öteye geçmez: `digest` tek kullanım listesindeki özetidir. */
export type Identity = {
  provider: Provider;
  subject: string;
  /** Yalnız sağlayıcı adresin bugün de bu hesapta olduğuna güvence veriyorsa; yoksa null (`emailVouched`). */
  email: string | null;
  digest: string;
  issuedAt: string;
  expiresAt: string;
};

const claimsSchema = v.object({
  sub: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
  // Tek kitle: birden çok uygulamaya kesilmiş belirteç kabul edilmez.
  aud: v.string(),
  nonce: v.string(),
  email: v.string(),
  // Apple metin olarak da gönderebilir.
  email_verified: v.union([v.literal(true), v.literal('true')]),
  /** Google Workspace alan adı. */
  hd: v.optional(v.string()),
  iat: v.number(),
  exp: v.number(),
});

/** Belirtecin kendisinin kusuru olan hatalar; ötekiler (anahtar listesine ulaşılamadı) yukarı çıkar. */
const INVALID = [
  errors.JWTClaimValidationFailed,
  errors.JWTExpired,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
];

/**
 * Google yalnız Gmail ve Workspace (`hd`) adreslerinde yetkilidir; başka bir adres hesap açılırken doğrulanmış, sonra
 * el değiştirmiş olabilir. Öyle bir hesap e-postayla eşleşmez, yalnız önceden bağlıysa girer.
 */
function emailVouched(provider: Provider, email: string, hd: string | undefined): boolean {
  return provider !== 'google' || email.endsWith('@gmail.com') || Boolean(hd);
}

export type VerifyIdToken = (input: { provider: Provider; idToken: string; nonce: string }) => Promise<Identity | null>;

/**
 * Belirteci doğrular: imza (sağlayıcının anahtarları, yalnız RS256), yayıncı, izinli kitle, süre, nonce, doğrulanmış
 * e-posta. Nonce'un belirteçteki hâli özetidir: belirteci tek başına ele geçiren, isteğin istediği asıl değeri bilemez.
 * Geçersizse null; anahtarlar alınamazsa fırlatır ("belirteç geçersiz" denmez).
 */
export function idTokenVerifier(deps: { audiences: Audiences; keys: Record<Provider, JWTVerifyGetKey>; now(): Date }): VerifyIdToken {
  return async ({ provider, idToken, nonce }) => {
    const audience = deps.audiences[provider];
    if (audience.length === 0) return null;
    let payload: unknown;
    try {
      ({ payload } = await jwtVerify(idToken, deps.keys[provider], {
        algorithms: ['RS256'],
        issuer: PROVIDERS[provider].issuers,
        audience,
        currentDate: deps.now(),
      }));
    } catch (error) {
      if (INVALID.some((type) => error instanceof type)) return null;
      throw error;
    }
    const claims = v.safeParse(claimsSchema, payload);
    if (!claims.success || claims.output.nonce !== createHash('sha256').update(nonce).digest('hex')) return null;
    const email = normalizeSignInEmail(claims.output.email);
    if (!email) return null;
    return {
      provider,
      subject: claims.output.sub,
      email: emailVouched(provider, email, claims.output.hd) ? email : null,
      digest: createHash('sha256').update(`${provider}:${nonce}`).digest('base64url'),
      issuedAt: new Date(claims.output.iat * 1000).toISOString(),
      expiresAt: new Date(claims.output.exp * 1000).toISOString(),
    };
  };
}
