import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowRight, Eye, Lock, Satellite, ShieldCheck } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { Logo, ZkBadge } from '@/components/Brand';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { currentAccount } from '@/lib/auth/session';

export default async function LandingPage() {
  const t = await getTranslations('landing');
  const account = await currentAccount();
  if (account) redirect(account.role === 'insurer' ? '/verify' : '/dashboard');

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-6">
        <Logo />
        <nav className="flex items-center gap-2 sm:gap-3">
          {/* Before anything else. Someone arriving here has read nothing yet,
              so this is the first control they need to find. */}
          <LanguageSwitcher />
          <Link href="/login" className="btn-ghost">
            {t('signIn')}
          </Link>
          <Link href="/register" className="btn-primary">
            {t('getStarted')}
          </Link>
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-6">
        {/* Hero */}
        <section className="animate-in-up py-14 md:py-20">
          <ZkBadge label={t('poweredBy')} />
          <h1 className="mt-5 max-w-3xl text-4xl font-bold leading-[1.08] md:text-6xl">
            {t('heroA')}
            <br />
            <span className="text-brand">{t('heroB')}</span>
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-relaxed text-ink-soft">{t('heroBody')}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/register?role=farmer" className="btn-primary !px-6 !py-3 !text-base">
              {t('iAmFarmer')}
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
            <Link href="/register?role=insurer" className="btn-ghost !px-6 !py-3 !text-base">
              {t('iVerify')}
            </Link>
          </div>

          <dl className="mt-12 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              ['~30 s', t('stat1')],
              ['90 days', t('stat2')],
              ['3', t('stat3')],
              ['0', t('stat4')],
            ].map(([value, label]) => (
              <div key={label} className="card-flat px-4 py-3.5">
                <dt className="text-2xl font-bold tracking-tight text-brand">{value}</dt>
                <dd className="mt-0.5 text-[12px] text-ink-soft">{label}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* How it works */}
        <section className="py-10">
          <p className="eyebrow">{t('howEyebrow')}</p>
          <h2 className="mt-2 text-2xl font-bold md:text-3xl">{t('howTitle')}</h2>
          <ol className="mt-8 grid gap-4 md:grid-cols-4">
            {[
              { icon: Satellite, title: t('s1'), body: t('s1b') },
              { icon: Eye, title: t('s2'), body: t('s2b') },
              { icon: Lock, title: t('s3'), body: t('s3b') },
              { icon: ShieldCheck, title: t('s4'), body: t('s4b') },
            ].map((step, i) => (
              <li key={step.title} className="card p-5">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand-soft text-brand-ink">
                  <step.icon className="h-4.5 w-4.5" aria-hidden />
                </span>
                <p className="mt-3 text-[11px] font-bold uppercase tracking-wider text-ink-faint">
                  {t('step', { n: i + 1 })}
                </p>
                <h3 className="mt-0.5 font-semibold">{step.title}</h3>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-soft">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* What stays private */}
        <section className="py-10">
          <div className="card overflow-hidden md:grid md:grid-cols-2">
            <div className="p-7">
              <ZkBadge label={t('privacyBadge')} />
              <h2 className="mt-4 text-2xl font-bold">{t('privacyTitle')}</h2>
              <p className="mt-2.5 text-[14.5px] leading-relaxed text-ink-soft">
                {t('privacyBody')}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-px bg-line">
              {[
                [
                  t('staysPrivate'),
                  [t('p1'), t('p2'), t('p3'), t('p4'), t('p5')],
                  'text-brand-ink',
                ],
                [t('goesOnChain'), [t('c1'), t('c2'), t('c3')], 'text-zk-ink'],
              ].map(([title, items, tone]) => (
                <div key={title as string} className="bg-white p-6">
                  <p className={`text-[11px] font-bold uppercase tracking-wider ${tone as string}`}>
                    {title as string}
                  </p>
                  <ul className="mt-3 space-y-1.5">
                    {(items as string[]).map((item) => (
                      <li key={item} className="text-[13px] text-ink-soft">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="mx-auto mt-8 max-w-6xl border-t px-6 py-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Logo />
          <p className="text-[12.5px] text-ink-faint">{t('tagline')}</p>
        </div>
      </footer>
    </div>
  );
}
