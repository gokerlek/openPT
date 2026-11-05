'use client';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { discardDrafts } from '@/lib/draft-store';
import { Button } from '@/components/ui/button';
import { useMessages } from '@/i18n/client';
import { clientHomeMessages } from '@/i18n/messages/client-home';
import { ownDraftPrefix } from '@/lib/unsaved-changes';

/**
 * Çıkış onayı (SPEC §5): avatar menüsündeki "Çıkış yap" açar; yanlış dokunuşla oturum kapanmasın
 * diye sorulur. Yalnız bu uygulamadan (bu tarayıcıdan) çıkılır; her yerden çıkarmak antrenörün "Erişimi kapat"ıdır.
 * Şifre yok: tekrar girmek için antrenörden yeni kare kod gerekeceği söylenir. Çıkış
 * POST'tur (bağlantı önizlemesi tetiklemesin) ve yalnız danışan çerezini siler; `/giris` "Çıkış yaptın" der.
 */
export function LogoutDialog({
  open,
  onOpenChange,
  clientId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Kendi programların yerel taslakları çıkışta silinir (aynı telefonu başkası kullanabilir). */
  clientId?: string;
}) {
  const t = useMessages(clientHomeMessages).menu;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t.signOutQuestion}</AlertDialogTitle>
          <AlertDialogDescription>{t.signOutBody}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-11">{t.cancel}</AlertDialogCancel>
          <form
            action="/api/auth/logout"
            method="post"
            className="contents"
            onSubmit={() => {
              if (clientId) discardDrafts(ownDraftPrefix(clientId));
            }}>
            <input type="hidden" name="rol" value="danisan" />
            <Button type="submit" variant="destructive" className="h-11">
              {t.signOut}
            </Button>
          </form>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
