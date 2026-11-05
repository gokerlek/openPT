import type { Metadata } from 'next';
import { requireClient } from '@/lib/guards';
import { CoachLauncher } from '@/components/coach/coach-launcher';
import { clientManifestLink } from '@/lib/session';

/**
 * Ana ekrana eklenen uygulama danışanı tanısın ve kendiliğinden girsin: manifest oturumdaki kimlikle ve tek kullanımlık
 * aktarım anahtarıyla bağlanır (`lib/client-manifest.ts`, `session-core.ts` → `clientManifestLink`).
 */
export async function generateMetadata(): Promise<Metadata> {
  return { manifest: await clientManifestLink() };
}

export default async function ClientCoachLayout({ children }: { children: React.ReactNode }) {
  const session = await requireClient();
  return <>{children}<CoachLauncher role="client" clientId={session.clientId} /></>;
}
