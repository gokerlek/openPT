'use client';

import { useEffect, useRef, useState } from 'react';
import { WarningCircle } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useMessages } from '@/i18n/client';
import { authMessages } from '@/i18n/messages/auth';
import { ApiError, fetchJson } from '@/lib/query/errors';
import { NewCodeNotice } from './new-code';

type State = { kind: 'working' } | { kind: 'gone' } | { kind: 'failed'; message: string };

/**
 * Aktarım anahtarıyla giriş (SPEC §5): ana ekran uygulamasının ilk açılışı. Anahtar adresten (`?h=`) bir kez okunur ve
 * adresten silinir (geçmişte ve sonraki isteklerin `Referer`'ında kalmasın); `/api/giris/aktarim`'a POST'la yollanır:
 * JavaScript çalıştırmayan okuyucular (bağlantı önizlemesi) harcayamaz. Açılırsa `/me`'ye tam sayfa geçilir. Geçersiz,
 * kullanılmış ya da kapatılmışsa "yeni kare kod iste"; sunucuya ulaşılamadıysa "Tekrar dene" (anahtar harcanmamıştır).
 */
export function HandoffSignIn({ clientId }: { clientId: string }) {
  const t = useMessages(authMessages).loginScreen;
  const [state, setState] = useState<State>({ kind: 'working' });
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

  useEffect(() => {
    // Geliştirmede efekt iki kez çalışır: anahtar bir kez okunur ve bir kez yollanır.
    if (token.current !== null) return;
    const url = new URL(window.location.href);
    token.current = url.searchParams.get('h') ?? '';
    url.searchParams.delete('h');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
    void send();
    // `send` her çizimde yeniden kurulur; anahtar yalnız ilk açılışta yollanır.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (state.kind === 'gone') return <NewCodeNotice clientId={clientId} loggedOut={false} />;
  if (state.kind === 'failed') {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="destructive">
          <WarningCircle weight="fill" />
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
        <Button
          size="lg"
          className="h-12 w-full text-base"
          onClick={() => {
            setState({ kind: 'working' });
            void send();
          }}>
          {t.retry}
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
