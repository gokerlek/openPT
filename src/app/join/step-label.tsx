'use client';

import { useMessages } from '@/i18n/client';
import { authMessages } from '@/i18n/messages/auth';
import { useInstall } from '@/components/install/install-state';
import { joinStepTotal } from './join-steps';

/**
 * "Adım 1 / 2": toplam, yükleme adımı gösterilecek mi ona göre (`join-steps.ts`). Uygulama olarak açıksa tek adım kalır
 * ve etiket çizilmez; cihaz bilinene kadar (sunucu, ilk çizim) "/ 2".
 */
export function JoinStepLabel({ step }: { step: number }) {
  const { state } = useInstall();
  const t = useMessages(authMessages).join;
  const total = joinStepTotal(state?.guide ?? null);
  return total > 1 ? t.stepLabel(step, total) : null;
}
