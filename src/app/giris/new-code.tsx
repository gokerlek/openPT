'use client';

import Link from 'next/link';
import { QrCode } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useMessages } from '@/i18n/client';
import { authMessages } from '@/i18n/messages/auth';

/**
 * "Antrenöründen yeni kare kod iste" (SPEC §5): bu telefonda oturum yok ve kullanılabilir aktarım anahtarı da yok. Şifre
 * yok; tek yol antrenörün ürettiği yeni kare kod. Kimlik biliniyorsa kodu elle girme bağlantısı da çıkar (`/join?c=`):
 * ana ekran uygulamasında kamera bağlantısı Safari'de açılır, kod uygulamanın içinde yazılabilsin. Çıkıştan sonra
 * (`loggedOut`) başlık "Çıkış yaptın".
 */
export function NewCodeNotice({ clientId, loggedOut }: { clientId: string | null; loggedOut: boolean }) {
  const t = useMessages(authMessages).loginScreen;
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <QrCode weight="fill" />
        </EmptyMedia>
        <EmptyTitle>{loggedOut ? t.loggedOutTitle : t.newCodeTitle}</EmptyTitle>
        <EmptyDescription>{loggedOut ? t.loggedOutBody : t.newCodeBody}</EmptyDescription>
      </EmptyHeader>
      {clientId ? (
        <EmptyContent>
          <Button
            variant="outline"
            className="h-11 w-full"
            nativeButton={false}
            render={<Link href={`/join?c=${encodeURIComponent(clientId)}`} />}>
            {t.enterCode}
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
