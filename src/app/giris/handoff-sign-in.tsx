'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { WarningCircle } from '@phosphor-icons/react';
import { isStandalone } from '@/components/install/install-state';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useMessages } from '@/i18n/client';
import { authMessages } from '@/i18n/messages/auth';
import { ApiError, fetchJson } from '@/lib/query/errors';
import { handoffStart } from './login-screen';
import { NewCodeNotice } from './new-code';

type State = { kind: 'idle' } | { kind: 'working' } | { kind: 'gone' } | { kind: 'failed'; message: string };

const noSubscription = () => () => {};

/**
 * Aktarım anahtarıyla giriş (SPEC §5). Anahtar adresten (`?h=`) bir kez okunur ve adresten silinir (geçmişte ve sonraki
 * isteklerin `Referer`'ında kalmasın); yalnız POST'la `/api/giris/aktarim`'a yollanır, sayfanın GET'i harcamaz.
 * Ana ekran uygulaması olarak açıksa yollama kendiliğinden (uygulama danışana sormadan girer); sıradan tarayıcı
 * sekmesinde kısa bir açıklama ve "Devam" (`handoffStart`): başkasının gönderdiği bağlantı sorulmadan oturum açmasın.
 * Açılırsa `/me`'ye tam sayfa geçilir. Geçersiz, kullanılmış ya da kapatılmışsa "yeni kare kod iste"; sunucuya
 * ulaşılamadıysa "Tekrar dene" (anahtar harcanmamıştır).
 */
export function HandoffSignIn({ clientId }: { clientId: string }) {
  const t = useMessages(authMessages).loginScreen;
  const standalone = useSyncExternalStore(noSubscription, isStandalone, () => null);
  const mode = standalone === null ? null : handoffStart({ standalone });
  const [state, setState] = useState<State>({ kind: 'idle' });
  const token = useRef<string | null>(null);

  const send = async () => {
    try {
      await fetchJson<{ ok: true }>('/api/giris/aktarim', {
        method: 'POST',
        body: JSON.stringify({ clientId, token: token.current ?? '' }),
      });
      window.location.replace('/me');
    } catch (error) {
      if (error instanceof ApiError && (error.status === 410 || error.status === 400)) setState({ kind: 'gone' });
      else setState({ kind: 'failed', message: error instanceof Error ? error.message : '' });
    }
  };
  const start = () => {
    setState({ kind: 'working' });
    void send();
  };

  useEffect(() => {
    // Anahtar bir kez okunur (geliştirmede efekt iki kez çalışır); ana ekran uygulamasında hemen yollanır.
    if (mode === null || token.current !== null) return;
    const url = new URL(window.location.href);
    token.current = url.searchParams.get('h') ?? '';
    url.searchParams.delete('h');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
    if (mode === 'auto') void Promise.resolve().then(send);
    // `send` her çizimde yeniden kurulur; anahtar yalnız ilk açılışta okunur.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  if (state.kind === 'gone') return <NewCodeNotice clientId={clientId} loggedOut={false} />;
  if (state.kind === 'failed') {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="destructive">
          <WarningCircle weight="fill" />
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
        <Button size="lg" className="h-12 w-full text-base" onClick={start}>
          {t.retry}
        </Button>
      </div>
    );
  }
  if (state.kind === 'idle' && mode === 'confirm') {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h2 className="font-heading text-lg font-semibold">{t.confirmTitle}</h2>
          <p className="text-sm text-muted-foreground">{t.confirmBody}</p>
        </div>
        <Button size="lg" className="h-12 w-full text-base" onClick={start}>
          {t.continue}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center">
      <Spinner className="size-6" />
      <p className="text-muted-foreground">{t.signingIn}</p>
    </div>
  );
}
