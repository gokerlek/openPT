import { Badge } from '@/components/ui/badge';
import { accessState, hasNewDeviceCode, type AccessState } from '@/lib/client-status';
import { DEFAULT_LOCALE, type Locale } from '@/i18n/locale';
import { ptClientsMessages } from '@/i18n/messages/pt-clients';
import { getFormat } from '@/lib/format';
import type { Client, Invite } from '@/lib/schemas/client';

/**
 * Danışanın giriş durumu: listede, detayda ve davet ekranında aynı adla. Şifre yok (SPEC §5): katılan danışan
 * "Katıldı", henüz katılmayan davetin durumunu ("Davet bekliyor", "Davetin süresi doldu"…) görür. `locale`: rozetin
 * dili (sunucu sayfası `getLocale()`, istemci `useLocale()` verir); yoksa Türkçe.
 */
export function AccessBadge({ state, locale = DEFAULT_LOCALE }: { state: AccessState; locale?: Locale }) {
  const t = ptClientsMessages(locale).access;
  const joined = state === 'joined' || state === 'used';
  const variant = joined ? 'secondary' : state === 'pending' || state === 'none' ? 'outline' : 'destructive';
  return <Badge variant={variant}>{t[state]}</Badge>;
}

export function accessOf(client: Client, invite: Invite | null, now = new Date()): AccessState {
  return accessState(client.access, invite, now);
}

export function accessDetail(client: Client, invite: Invite | null, timeZone: string, now = new Date(), locale: Locale = DEFAULT_LOCALE): string {
  const t = ptClientsMessages(locale).access;
  const { dateTime } = getFormat(locale);
  const { access } = client;
  const state = accessState(access, invite, now);
  switch (state) {
    case 'joined':
      return t.joinedDetail(
        dateTime(access.joinedAt ?? access.lastJoinAt!, timeZone),
        hasNewDeviceCode(access, invite, now) ? dateTime(invite!.expiresAt, timeZone) : null,
      );
    case 'revoked':
      return t.revokedDetail(dateTime(access.revokedAt!, timeZone));
    case 'used':
      return t.usedDetail(invite?.usedAt ? dateTime(invite.usedAt, timeZone) : null);
    case 'none':
      return t.noneDetail;
    case 'pending':
      return t.pendingDetail(dateTime(invite!.expiresAt, timeZone));
    case 'expired':
      return t.expiredDetail;
    case 'locked':
      return t.lockedDetail;
  }
}
