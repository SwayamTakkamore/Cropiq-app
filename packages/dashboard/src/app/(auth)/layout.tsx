import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Logo } from '@/components/Brand';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations('auth');

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-6">
        <Logo />
        <div className="flex items-center gap-4">
          {/* Before sign-in is exactly when the language matters most: this is
              the first screen a farmer has to read, and nothing about their
              account is known yet. */}
          <LanguageSwitcher />
          <Link href="/" className="hidden text-[13px] font-medium text-ink-soft hover:text-ink sm:block">
            {t('back')}
          </Link>
        </div>
      </header>
      <main className="mx-auto grid max-w-6xl gap-10 px-6 py-8 lg:grid-cols-[minmax(0,1fr)_420px] lg:py-14">
        <section className="hidden lg:block animate-in-up">
          <h1 className="max-w-md text-4xl font-bold leading-tight">{t('heroTitle')}</h1>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-ink-soft">{t('heroBody')}</p>
          <ul className="mt-8 space-y-3.5">
            {[
              [t('f1'), t('f1b')],
              [t('f2'), t('f2b')],
              [t('f3'), t('f3b')],
            ].map(([title, body]) => (
              <li key={title} className="flex gap-3">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
                <span>
                  <span className="text-[14px] font-semibold">{title}</span>
                  <span className="block text-[13.5px] leading-relaxed text-ink-soft">{body}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section className="card animate-in-up p-7">{children}</section>
      </main>
    </div>
  );
}
