import { redirect } from 'next/navigation';
import { ForgotPasswordForm } from '@/components/ForgotPasswordForm';
import { currentAccount } from '@/lib/auth/session';

export default async function ForgotPasswordPage() {
  const account = await currentAccount();
  if (account) redirect(account.role === 'insurer' ? '/verify' : '/dashboard');
  return <ForgotPasswordForm />;
}
