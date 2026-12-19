import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/AuthForm';
import { getTranslations } from 'next-intl/server';
import { currentAccount } from '@/lib/auth/session';

export default async function LoginPage() {
  const t = await getTranslations('auth');
  const account = await currentAccount();
  if (account) redirect(account.role === 'insurer' ? '/verify' : '/dashboard');

  return (
    <>
      <h2 className="text-xl font-bold">{t('welcome')}</h2>
      <p className="mt-1 text-[13.5px] text-ink-soft">{t('signInTo')}</p>
      <div className="mt-6">
        <Suspense>
          <AuthForm mode="login" />
        </Suspense>
      </div>

      <div className="mt-7 rounded-xl border bg-sunken p-4">
        <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">
          Demonstration accounts
        </p>
        <dl className="mt-2.5 space-y-2 text-[12.5px]">
          <div>
            <dt className="font-semibold text-ink">Farmer</dt>
            <dd className="font-mono text-ink-soft">farmer@cropiq.in · harvest2026</dd>
          </div>
          <div>
            <dt className="font-semibold text-ink">Insurer</dt>
            <dd className="font-mono text-ink-soft">verify@bharatagri-insure.in · verify2026</dd>
          </div>
        </dl>
      </div>
    </>
  );
}
