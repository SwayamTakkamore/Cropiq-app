import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/AuthForm';
import { currentAccount } from '@/lib/auth/session';

export default async function RegisterPage() {
  const account = await currentAccount();
  if (account) redirect(account.role === 'insurer' ? '/verify' : '/dashboard');

  return (
    <>
      <h2 className="text-xl font-bold">Create your account</h2>
      <p className="mt-1 text-[13.5px] text-ink-soft">
        Takes a minute. Farmers add a field next; insurers go straight to verification.
      </p>
      <div className="mt-6">
        <Suspense>
          <AuthForm mode="register" />
        </Suspense>
      </div>
    </>
  );
}
