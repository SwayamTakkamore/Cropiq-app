'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useState } from 'react';
import { Loader2, ShieldCheck, Sprout } from 'lucide-react';

type Role = 'farmer' | 'insurer';

const ROLES: { id: Role; title: string; blurb: string; icon: typeof Sprout }[] = [
  {
    id: 'farmer',
    title: 'I farm land',
    blurb: 'Monitor fields, get early warnings, file claims privately.',
    icon: Sprout,
  },
  {
    id: 'insurer',
    title: 'I verify claims',
    blurb: 'Check whether a claim is genuine. Nothing else to learn.',
    icon: ShieldCheck,
  },
];

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const params = useSearchParams();
  const initialRole = (params.get('role') as Role) ?? 'farmer';

  const [role, setRole] = useState<Role>(initialRole);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [organisation, setOrganisation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          mode === 'register' ? { email, password, name, role, organisation } : { email, password }
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Something went wrong');
        setBusy(false);
        return;
      }
      const account = data.account as { role: Role; onboarded: boolean };
      router.push(
        account.role === 'insurer' ? '/verify' : account.onboarded ? '/dashboard' : '/onboarding'
      );
      router.refresh();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      {mode === 'register' && (
        <fieldset>
          <legend className="label">Which describes you?</legend>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {ROLES.map((r) => {
              const active = role === r.id;
              return (
                <button
                  type="button"
                  key={r.id}
                  onClick={() => setRole(r.id)}
                  aria-pressed={active}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    active
                      ? 'border-brand bg-brand-soft ring-2 ring-brand/25'
                      : 'bg-white hover:bg-sunken'
                  }`}
                >
                  <r.icon
                    className={`h-4.5 w-4.5 ${active ? 'text-brand-ink' : 'text-ink-faint'}`}
                    aria-hidden
                  />
                  <p className="mt-2 text-[14px] font-semibold">{r.title}</p>
                  <p className="mt-0.5 text-[12px] leading-snug text-ink-soft">{r.blurb}</p>
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {mode === 'register' && (
        <div>
          <label className="label" htmlFor="name">
            Full name
          </label>
          <input
            id="name"
            className="field"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ramesh Patil"
            autoComplete="name"
            required
          />
        </div>
      )}

      {mode === 'register' && role === 'insurer' && (
        <div>
          <label className="label" htmlFor="org">
            Organisation
          </label>
          <input
            id="org"
            className="field"
            value={organisation}
            onChange={(e) => setOrganisation(e.target.value)}
            placeholder="Bharat Agri Insure"
            required
          />
        </div>
      )}

      <div>
        <label className="label" htmlFor="email">
          Email
        </label>
        <input
          id="email"
          type="email"
          className="field"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          required
        />
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <label className="label" htmlFor="password">
            Password
          </label>
          {mode === 'login' && (
            <Link
              href="/forgot-password"
              className="mb-1.5 text-[12.5px] font-medium text-ink-soft hover:text-brand"
            >
              Forgot password?
            </Link>
          )}
        </div>
        <input
          id="password"
          type="password"
          className="field"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={mode === 'register' ? 'At least 8 characters' : '••••••••'}
          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          required
        />
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-risk-critical/30 bg-risk-critical/5 px-3.5 py-2.5 text-[13px] text-risk-critical">
          {error}
        </p>
      )}

      <button type="submit" disabled={busy} className="btn-primary w-full !py-3">
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {busy ? 'Just a moment…' : mode === 'register' ? 'Create account' : 'Sign in'}
      </button>

      <p className="text-center text-[13px] text-ink-soft">
        {mode === 'register' ? (
          <>
            Already have an account?{' '}
            <Link href="/login" className="font-semibold text-brand hover:underline">
              Sign in
            </Link>
          </>
        ) : (
          <>
            New here?{' '}
            <Link href="/register" className="font-semibold text-brand hover:underline">
              Create an account
            </Link>
          </>
        )}
      </p>
    </form>
  );
}
