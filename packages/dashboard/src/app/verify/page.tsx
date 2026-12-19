import { redirect } from 'next/navigation';
import { AccountMenu } from '@/components/AccountMenu';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { Logo } from '@/components/Brand';
import { InsurerWorkspace } from '@/components/insurer/InsurerWorkspace';
import { currentAccount } from '@/lib/auth/session';

export default async function VerifyPage() {
  const account = await currentAccount();
  if (!account) redirect('/login');
  if (account.role !== 'insurer') redirect('/dashboard');

  return (
    <div className="min-h-screen">
      <header className="border-b bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
          <Logo href="/verify" />
          <div className="flex items-center gap-3">
            {/* The assessor's own screens stay in English — verifier keys and
                circuit names are worse translated — but the switcher belongs
                here too, so a shared machine can be handed to anyone. */}
            <LanguageSwitcher />
            <AccountMenu name={account.name} subtitle={account.organisation ?? 'Insurer'} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-10">
        <div className="animate-in-up">
          <p className="eyebrow">Claim verification</p>
          <h1 className="mt-1.5 text-3xl font-bold">Is this claim genuine?</h1>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-ink-soft">
            Paste the reference the farmer gave you. You&apos;ll get a straight answer in a couple
            of seconds — backed by satellite measurements and a cryptographic proof, not by
            paperwork you have to trust.
          </p>
        </div>

        <div className="mt-7">
          <InsurerWorkspace />
        </div>

        <section className="mt-10 grid gap-4 sm:grid-cols-3">
          {[
            {
              title: 'You cannot be misled',
              body: 'The crop measurements come from Sentinel-2 imagery, not from the person claiming.',
            },
            {
              title: 'You learn nothing extra',
              body: 'No identity, no location, no financials. Only whether the claim qualifies.',
            },
            {
              title: 'It is permanent',
              body: 'The record cannot be edited or removed. Re-check it in ten years and it still holds.',
            },
          ].map((item) => (
            <div key={item.title} className="card p-5">
              <h2 className="text-[14px] font-semibold">{item.title}</h2>
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">{item.body}</p>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
