import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AccountMenu } from '@/components/AccountMenu';
import { Logo } from '@/components/Brand';
import { getTranslations } from 'next-intl/server';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { currentAccount } from '@/lib/auth/session';

const NAV = [
  { href: '/dashboard', key: 'overview' },
  { href: '/dashboard/claims', key: 'claims' },
  { href: '/dashboard/alerts', key: 'alerts' },
] as const;

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations('nav');
  const account = await currentAccount();
  if (!account) redirect('/login');
  if (account.role === 'insurer') redirect('/verify');
  if (!account.onboarded) redirect('/onboarding');

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-6 py-3">
          <div className="flex items-center gap-8">
            <Logo href="/dashboard" />
            <nav className="hidden items-center gap-1 md:flex">
              {NAV.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="rounded-lg px-3 py-1.5 text-[13.5px] font-medium text-ink-soft transition-colors hover:bg-sunken hover:text-ink"
                >
                  {t(item.key)}
                </Link>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-3">
            {/* The switcher sits in the header on every signed-in page. A
                farmer handed a phone with the wrong language set has to be
                able to fix it from wherever they land. */}
            <div className="hidden sm:block">
              <LanguageSwitcher />
            </div>
            <AccountMenu name={account.name} subtitle={t('farmer')} />
          </div>
        </div>
        <nav className="flex items-center justify-between gap-1 border-t px-6 py-2 md:hidden">
          <div className="flex gap-1">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="rounded-lg px-3 py-1.5 text-[13px] font-medium text-ink-soft"
              >
                {t(item.key)}
              </Link>
            ))}
          </div>
          <LanguageSwitcher compact />
        </nav>
      </header>
      <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
    </div>
  );
}
