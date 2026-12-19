'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { LogOut, User } from 'lucide-react';

export function AccountMenu({
  name,
  subtitle,
}: {
  name: string;
  subtitle: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  }

  return (
    <div className="flex items-center gap-3">
      <div className="hidden sm:flex items-center gap-2.5 rounded-xl border bg-white px-3 py-1.5">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-brand-soft text-brand-ink">
          <User className="h-3.5 w-3.5" aria-hidden />
        </span>
        <span className="flex flex-col leading-tight">
          <span className="text-[13px] font-semibold">{name}</span>
          <span className="text-[11px] text-ink-faint">{subtitle}</span>
        </span>
      </div>
      <button
        onClick={signOut}
        disabled={busy}
        className="btn-ghost !px-3 !py-2"
        aria-label="Sign out"
        title="Sign out"
      >
        <LogOut className="h-4 w-4" aria-hidden />
        <span className="hidden md:inline">Sign out</span>
      </button>
    </div>
  );
}
