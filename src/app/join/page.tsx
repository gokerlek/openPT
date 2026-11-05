import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { QrCode, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { PulseLine } from '@/components/pulse-line';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { LocaleSwitch } from '@/i18n/locale-switch';
import { authMessages } from '@/i18n/messages/auth';
import { getMessages } from '@/i18n/server';
import { clientStartPath } from '@/lib/client-manifest';
import { readAppConfig } from '@/lib/config';
import { CLIENT_ID_PATTERN } from '@/lib/schemas/client';
import { clientManifestLink, createHandoffToken, readClientSession, sessionClient } from '@/lib/session';
import { ownText } from '@/lib/own-text';
import { JoinInstallStep } from './install-step';
import { JoinForm } from './join-form';
import { JoinStepLabel } from './step-label';

/**
 * Davetin danışanı biliniyorsa manifest onun kimliğiyle (`lib/client-manifest.ts`): katılırken eklenen uygulama onu tanır.
 * Kod kullanılıp oturum açıldıktan sonra (yükleme adımı) bağlantı aktarım anahtarını da taşır: iPhone'da ana ekrana
 * eklenen uygulama ilk açılışta kendiliğinden girer.
 */
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ c?: string }> }): Promise<Metadata> {
  const [{ c }, t] = await Promise.all([searchParams, getMessages(authMessages)]);
  return { title: t.join.title, manifest: await clientManifestLink(c ?? null) };
}

/**
 * Kare kodla giriş (SPEC §5), iki adım: (1) kod, (2) uygulamayı ana ekrana ekle (`install-step.tsx`; uygulama olarak
 * açıksa atlanır) → `/me`. Kare kod bu adrese `?c=<kimlik>&k=<kod>` ile gelir; kod burada KULLANILMAZ, danışan
 * "Devam"a dokununca kullanılır — mesajlaşma uygulamalarının bağlantı önizlemesi kodu harcamasın. Kod kullanılınca
 * oturum açılır ve sayfa `?c=<kimlik>` ile yeniden yüklenir: o danışanın açık oturumu ikinci adımı görür (yenilense de
 * adım kaybolmaz). Sayfanın manifest'i aktarım anahtarını taşır (7 gün); "Safari'de / Chrome'da aç" bağlantısı 15 dk'lık
 * ayrı bir anahtarla açar, kopyalanan adres anahtarsızdır.
 */
export default async function JoinPage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string; k?: string; error?: string }>;
}) {
  const { c, k, error: errorCode } = await searchParams;
  const t = await getMessages(authMessages);
  // `?error=` kodları: şimdilik yalnız `erisim` (oturum kapandı).
  const errors: Record<string, string> = { erisim: t.join.sessionClosed };
  const clientId = c && CLIENT_ID_PATTERN.test(c) ? c : null;
  const code = k && /^[\d\s-]{1,12}$/.test(k) ? k : '';
  let error = errorCode ? (ownText(errors, errorCode) ?? t.join.failed) : c && !clientId ? t.join.brokenLink : null;

  // Adreste kod yoksa açık oturuma bakılır. Hata varsa bakılmaz: /me geçersiz oturumu buraya
  // gönderir, döngü olmasın. PT oturumu engel değil (ayrı çerez). Kodla gelen her zaman birinci
  // adımı görür: PT'nin yeni kare kodu (yeni telefon, tekrar giriş) açık oturumda da kullanılabilsin.
  let install: { openPath: string; handoffPath: string } | null = null;
  if (!errorCode && !code) {
    const session = await readClientSession();
    if (session && (!clientId || clientId === session.clientId)) {
      // GitHub'a ulaşılamazsa /me hatayı kendi gösterir.
      const client = await sessionClient(session).catch(() => undefined);
      if (client === undefined || (client && !clientId)) redirect('/me');
      if (client) {
        install = { openPath: clientStartPath(client.id), handoffPath: clientStartPath(client.id, await createHandoffToken(session, 'link')) };
      }
      else error = errors.erisim ?? null;
    }
  }

  const config = await readAppConfig();

  return (
    <main className="grid min-h-dvh grid-rows-[1fr_auto] gap-6 px-4 py-8">
      <div className="mx-auto flex w-full max-w-sm flex-col justify-center gap-8">
        <div className="flex flex-col items-center gap-2 text-center">
          <h1 className="font-heading text-3xl font-semibold tracking-tight">{config.appName}</h1>
          <PulseLine className="h-6 w-40" />
          <p className="text-muted-foreground">{t.join.welcome}</p>
        </div>

        {install ? (
          <JoinInstallStep {...install} />
        ) : (
          <Card>
            {clientId ? (
              <CardHeader>
                <CardDescription>
                  <JoinStepLabel step={1} />
                </CardDescription>
                <CardTitle className="text-xl">{t.join.confirmTitle}</CardTitle>
                <CardDescription>{t.join.confirmBody}</CardDescription>
              </CardHeader>
            ) : null}
            <CardContent className="flex flex-col gap-4">
              {error ? (
                <Alert variant="destructive">
                  <WarningCircle weight="fill" />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}

              {clientId ? (
                <JoinForm clientId={clientId} initialCode={code} />
              ) : (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <QrCode weight="fill" />
                    </EmptyMedia>
                    <EmptyTitle>{t.join.scanTitle}</EmptyTitle>
                    <EmptyDescription>{t.join.scanBody}</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            </CardContent>
          </Card>
        )}
      </div>
      <div className="flex flex-col items-center gap-1">
        <p className="text-center text-sm text-muted-foreground">
          {t.login.trainerPrompt}{' '}
          <Link href="/login" className="inline-flex min-h-11 items-center underline underline-offset-4">
            {t.login.trainerLink}
          </Link>
        </p>
        <LocaleSwitch />
      </div>
    </main>
  );
}
