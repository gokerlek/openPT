import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PulseLine } from '@/components/pulse-line';
import { Card, CardContent } from '@/components/ui/card';
import { LocaleSwitch } from '@/i18n/locale-switch';
import { authMessages } from '@/i18n/messages/auth';
import { getMessages } from '@/i18n/server';
import { clientIdParam, clientManifestHref } from '@/lib/client-manifest';
import { readAppConfig } from '@/lib/config';
import { isHandoffToken } from '@/lib/handoff';
import { readClientSession, readHandoffToken } from '@/lib/session';
import { HandoffSignIn } from './handoff-sign-in';
import { loginScreen } from './login-screen';
import { NewCodeNotice } from './new-code';

/**
 * Manifest adresteki kimlikle (`lib/client-manifest.ts`): buradan eklenen uygulama da danışanı tanır. Anahtarsız: bu
 * sayfa açık oturumu olmayana çizilir. Adres aktarım anahtarı taşıyabilir: sayfa başka siteye `Referer` göndermez.
 */
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ c?: string }> }): Promise<Metadata> {
  const [{ c }, t] = await Promise.all([searchParams, getMessages(authMessages)]);
  return { title: t.login.title, manifest: clientManifestHref(c), referrer: 'no-referrer' };
}

/**
 * Danışanın girişi (SPEC §5). Şifre yok; karar `login-screen.ts`'te: açık oturum programa, ana ekran uygulamasının
 * aktarım anahtarı (`?h=`, burada imzası, amacı, süresi ve kimliği denetlenir; GitHub'a gidilmez) istemcide
 * `/api/giris/aktarim`'a yollanır, ikisi de yoksa "antrenöründen yeni kare kod iste". Yalnız telefon: tek sütun.
 */
export default async function ClientLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string; h?: string; cikis?: string }>;
}) {
  const { c, h, cikis } = await searchParams;
  const clientId = clientIdParam(c);
  const [session, handoff] = await Promise.all([
    readClientSession(),
    clientId && isHandoffToken(h) ? readHandoffToken(h, clientId) : null,
  ]);
  const screen = loginScreen({ clientId, session, handoff: handoff !== null, loggedOut: cikis === '1' });
  if (screen.kind === 'me') redirect('/me');

  const [config, t] = await Promise.all([readAppConfig(), getMessages(authMessages)]);

  return (
    <main className="grid min-h-dvh grid-rows-[1fr_auto] gap-6 px-4 py-8">
      <div className="mx-auto flex w-full max-w-sm flex-col justify-center gap-8">
        <div className="flex flex-col items-center gap-2 text-center">
          <h1 className="font-heading text-3xl font-semibold tracking-tight">{config.appName}</h1>
          <PulseLine className="h-6 w-40" />
          <p className="text-muted-foreground">{t.login.welcomeBack}</p>
        </div>
        <Card>
          <CardContent>
            {screen.kind === 'handoff' ? (
              <HandoffSignIn clientId={screen.clientId} />
            ) : (
              <NewCodeNotice clientId={screen.clientId} loggedOut={screen.loggedOut} />
            )}
          </CardContent>
        </Card>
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
