'use client';

import { useEffect, useState } from 'react';
import { UserCircle } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useMessages } from '@/i18n/client';
import { clientHomeMessages } from '@/i18n/messages/client-home';
import { FRESH_SIGN_IN_COOKIE } from '@/app/giris/login-screen';
import { LogoutDialog } from './logout-dialog';

/**
 * Aktarım anahtarıyla girişten sonraki ilk Bugün (SPEC §5): "<ad> olarak girdin. Sen değil misin? Çıkış yap". Yanlış
 * kişinin hesabıyla açıldıysa danışan hemen görür ve çıkar. İşaret bir kezlik: çizilince çerez silinir (yetki değil,
 * yalnız "1"); sayfa yenilenince ya da başka sekmede satır bir daha çıkmaz.
 */
export function SignedInBanner({ name, clientId }: { name: string; clientId: string }) {
  const t = useMessages(clientHomeMessages).menu;
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${FRESH_SIGN_IN_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
  }, []);

  return (
    <>
      <Alert>
        <UserCircle weight="fill" />
        <AlertDescription className="flex flex-wrap items-center gap-x-2">
          <span>
            {t.signedInAs(name)} {t.notYou}
          </span>
          <Button variant="link" className="h-11 px-0" onClick={() => setLeaving(true)}>
            {t.signOut}
          </Button>
        </AlertDescription>
      </Alert>
      <LogoutDialog open={leaving} onOpenChange={setLeaving} clientId={clientId} />
    </>
  );
}
