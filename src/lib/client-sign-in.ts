import { createHmac, hkdfSync } from 'node:crypto';
import type { Identity } from './id-token.ts';
import type { Client, ClientIndexEntry } from './schemas/client.ts';

/**
 * Danışanın giriş hesabı (SPEC §5 "Uygulamadan giriş") — saf kurallar. E-posta ve sağlayıcının hesap kimliği (`sub`)
 * yalnız danışanın kendi kaydındadır; ortak listede (`data/clients.json`) danışanı bulmaya yarayan anahtarlı özetleri
 * durur. Karar her zaman kayıtla verilir, liste yalnız hangi kayda bakılacağını söyler.
 */

type SignInRow = NonNullable<ClientIndexEntry['signIn']>;

/** Anahtar `AUTH_SECRET`'tan bu iş için türetilir; tür (`email`, `google`, `apple`) özete karışır. */
function digest(secret: string, kind: keyof SignInRow, value: string): string {
  const key = new Uint8Array(hkdfSync('sha256', secret, '', 'pc:sign-in-index', 32));
  return createHmac('sha256', key).update(`${kind}:${value}`).digest('base64url');
}

/** Kaydın listede durması gereken özetleri; e-postası yoksa ya da arşivdeyse null. */
export function signInRow(secret: string, client: Pick<Client, 'status' | 'signIn'>): SignInRow | null {
  const { signIn } = client;
  if (!signIn || client.status === 'archived') return null;
  return {
    email: digest(secret, 'email', signIn.email),
    ...(signIn.google ? { google: digest(secret, 'google', signIn.google) } : {}),
    ...(signIn.apple ? { apple: digest(secret, 'apple', signIn.apple) } : {}),
  };
}

/** Bu e-posta listede başka bir danışanın mı. */
export function emailTaken(items: ClientIndexEntry[], id: string | null, row: SignInRow | null): boolean {
  return Boolean(row && items.some((item) => item.id !== id && item.signIn?.email === row.email));
}

/** Satırın özetleri `row` olmuş liste; zaten öyleyse ya da satır yoksa null (yazmaya gerek yok). */
export function indexWithSignIn(items: ClientIndexEntry[], id: string, row: SignInRow | null): ClientIndexEntry[] | null {
  const current = items.find((item) => item.id === id);
  if (!current) return null;
  const { signIn, ...rest } = current;
  if (signIn?.email === row?.email && signIn?.google === row?.google && signIn?.apple === row?.apple) return null;
  return items.map((item) => (item.id === id ? { ...rest, ...(row ? { signIn: row } : {}) } : item));
}

/** Kimliğin satırı: önce bağlı hesap kimliği, yoksa e-posta. */
export function findSignIn(secret: string, items: ClientIndexEntry[], identity: Identity): ClientIndexEntry | null {
  const subject = digest(secret, identity.provider, identity.subject);
  const email = identity.email && digest(secret, 'email', identity.email);
  return (
    items.find((item) => item.signIn?.[identity.provider] === subject) ?? (email ? items.find((item) => item.signIn?.email === email) : undefined) ?? null
  );
}

/**
 * Kimlik bu kayda girebilir mi: arşivde olmayan, e-postası kayıtlı danışan; bağlı hesap varsa yalnız o hesap (e-postası
 * değişmiş olsa da), yoksa kayıtlı e-posta. Giremezse null. İlk girişte hesap bağlanır ve katılım yazılır; yazacak bir
 * şey yoksa kayıt aynen döner.
 */
export function bindSignIn(client: Client, identity: Identity, now: Date): Client | null {
  const { signIn } = client;
  if (!signIn || client.status === 'archived') return null;
  const bound = signIn[identity.provider];
  if (bound ? bound !== identity.subject : signIn.email !== identity.email) return null;
  if (bound && client.access.lastJoinAt && !client.access.revokedAt) return client;
  const at = now.toISOString();
  const { revokedAt: _revoked, ...access } = client.access;
  return {
    ...client,
    signIn: { ...signIn, [identity.provider]: identity.subject },
    access: { ...access, joinedAt: access.joinedAt ?? at, lastJoinAt: at },
  };
}
