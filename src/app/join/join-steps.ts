import type { InstallGuide } from '../../lib/install-guide.ts';

export type JoinStep = 'code' | 'install';

/**
 * Kare kodla katılımın adımları (SPEC §5): kod, sonra "uygulamayı ana ekrana ekle"; ardından program (`/me`). Uygulama
 * olarak açıksa (zaten yüklü) yükleme adımı gösterilmez. Cihaz henüz bilinmezken (sunucu, ilk çizim) iki sayılır.
 */
export function joinSteps(guide: InstallGuide | null): readonly JoinStep[] {
  return guide === 'installed' ? ['code'] : ['code', 'install'];
}

export function joinStepTotal(guide: InstallGuide | null): number {
  return joinSteps(guide).length;
}
