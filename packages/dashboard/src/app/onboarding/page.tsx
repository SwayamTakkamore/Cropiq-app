import { redirect } from 'next/navigation';
import { Logo } from '@/components/Brand';
import { getTranslations } from 'next-intl/server';
import { AccountMenu } from '@/components/AccountMenu';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { OnboardingWizard } from '@/components/OnboardingWizard';
import { currentAccount } from '@/lib/auth/session';

export default async function OnboardingPage() {
  const t = await getTranslations('nav');
  const account = await currentAccount();
  if (!account) redirect('/login');
  if (account.role === 'insurer') redirect('/verify');

  return (
    <div className="min-h-screen">
      <header className="border-b bg-white/70 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
          <Logo href="/onboarding" />
          <div className="flex items-center gap-3">
            {/* Onboarding is the longest stretch of reading a farmer does, so
                the switcher has to be reachable from it too. */}
            <LanguageSwitcher />
            <AccountMenu name={account.name} subtitle={t('farmer')} />
          </div>
        </div>
      </header>
      <main className="px-6 py-10">
        <OnboardingWizard farmerName={account.name} />
      </main>
    </div>
  );
}
