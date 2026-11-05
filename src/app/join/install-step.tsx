'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useMessages } from '@/i18n/client';
import { authMessages } from '@/i18n/messages/auth';
import { InstallHelper } from '@/components/install/install-helper';
import { useInstall } from '@/components/install/install-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { JoinStepLabel } from './step-label';

/**
 * Kare kodla katılımın son adımı: bir kez "uygulamayı ana ekrana ekle" (tasarım Paket A). Oturum bir önceki adımda açıldı;
 * bu sayfanın manifest'i aktarım anahtarını taşır, iPhone'da ana ekrana eklenen uygulama ilk açılışta kendiliğinden girer.
 * "Safari'de / Chrome'da aç" bağlantısı kısa ömürlü anahtarla açar (`handoffPath`); kopyalanan adres (`openPath`)
 * anahtarsız. Uygulamanın içinden katıldıysa (zaten yüklü) adım atlanır,
 * doğrudan programa geçilir. "Devam" programa (`/me`); atlanırsa Bugün ekranının üstündeki kart aynı yardımcıyı gösterir.
 */
export function JoinInstallStep({ openPath, handoffPath }: { openPath: string; handoffPath: string }) {
  const t = useMessages(authMessages).join;
  const router = useRouter();
  const { state } = useInstall();
  const installed = state?.guide === 'installed';

  useEffect(() => {
    if (installed) router.replace('/me');
  }, [installed, router]);

  // Yardımcının kendi birincil düğmesi varsa (yükle, Safari'de/Chrome'da aç) "Devam" ikincil kalır.
  const ownAction = state?.guide === 'prompt' || state?.guide === 'ios-other' || state?.guide === 'android-in-app';
  return (
    <Card>
      <CardHeader>
        <CardDescription>
          <JoinStepLabel step={2} />
        </CardDescription>
        <CardTitle className="text-xl">{t.installStep.title}</CardTitle>
        <CardDescription>{installed ? t.installStep.installedBody : t.installStep.body}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <InstallHelper variant="inline" audience="client" openPath={openPath} handoffPath={handoffPath} />
        <Button
          size="lg"
          variant={ownAction ? 'outline' : 'default'}
          className="h-12 w-full text-base"
          onClick={() => router.replace('/me')}>
          {t.continue}
        </Button>
      </CardContent>
    </Card>
  );
}
