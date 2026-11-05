import { CoachPreferenceForm } from '@/components/coach/coach-preference-form';
import type { Metadata } from 'next';
import { FirstAidKit } from '@phosphor-icons/react/dist/ssr';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LocaleSwitch } from '@/i18n/locale-switch';
import { clientHomeMessages } from '@/i18n/messages/client-home';
import { getLocale, getMessages } from '@/i18n/server';
import { canRecordHealth, hasHealthSection, healthConsentState, outdatedHealthFields } from '@/lib/client-status';
import { readAppConfig } from '@/lib/config';
import { currentClient } from '@/lib/guards';
import { activeItem } from '@/lib/own-program-index';
import { readOwnOverview, readOwnProgramOf } from '@/lib/own-programs-store';
import { currentPhaseOf } from '@/lib/program-plan';
import type { PlanProgram } from '@/lib/workout-plan';
import { ClientHeader } from '../../client-header';
import { ConsentCard } from '../../consent-card';
import { TrainingDaysCard } from '../../training-days-card';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getMessages(clientHomeMessages)).settings.title };
}

/**
 * Danışanın ayarları (avatar menüsünden; dock'ta yok, dock'ta etkin sekme de yok): antrenman günleri
 * (program varsa; şu anki evrenin atamaları salt okunur, Faz 3: günleri PT belirler, kendi programda "Düzenle"),
 * sağlık takibi onayı (ver / geri çek) ve dil. Ana sayfada yalnız karar bekleyenler durur (onay sorusu); verilmiş
 * kararlar burada.
 * Sayfa yetkiyi kendisi denetler (SPEC §5): kapatılmış erişim, arşiv ya da eski kuşak giremez.
 */
export default async function ClientSettingsPage() {
  const [client, config, locale] = await Promise.all([currentClient(), readAppConfig(), getLocale()]);
  const t = clientHomeMessages(locale);
  const health = healthConsentState(client);
  // Bugün'ün programının (kalıcı seçim; kendi programsa onun) günleri. Okunamıyorsa ya da yoksa satır çıkmaz (Bugün
  // sorunu anlatır).
  const overview = await readOwnOverview(client.id).catch(() => null);
  const selected = activeItem(overview?.state.index);
  const own = selected ? await readOwnProgramOf(client.id, selected.id).catch(() => null) : null;
  const program: PlanProgram | null = own?.status === 'ok' ? own.program : selected ? null : (overview?.pt?.program ?? null);

  return (
    <main className="flex flex-col gap-6">
      <ClientHeader client={client} appName={config.appName} title={t.settings.title} back={{ href: '/me', label: t.tabs.today }} />

      {program ? (
        <TrainingDaysCard
          days={currentPhaseOf(program)?.phase.days ?? []}
          own={own?.status === 'ok' ? { programId: own.program.id, name: own.program.name } : null}
        />
      ) : null}

      <CoachPreferenceForm clientId={client.id} />

      {health === 'off' ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FirstAidKit weight="fill" className="size-5 text-muted-foreground" />
              {t.settings.healthTracking}
            </CardTitle>
            <CardDescription>{t.settings.healthOff}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <ConsentCard
          state={health}
          fields={client.modules.health.fields}
          outdated={outdatedHealthFields(client)}
          continuing={client.modules.health.fields.filter((field) => canRecordHealth(client, field))}
          healthPage={hasHealthSection(client)}
        />
      )}

      <LocaleSwitch variant="card" />
    </main>
  );
}
