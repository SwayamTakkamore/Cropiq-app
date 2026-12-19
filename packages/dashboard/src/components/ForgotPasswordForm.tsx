'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, MailCheck } from 'lucide-react';

type Step = 'email' | 'code' | 'password' | 'done';

export function ForgotPasswordForm() {
  const router = useRouter();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const codeInput = useRef<HTMLInputElement>(null);

  // The resend button counts down rather than failing on a press — the server
  // enforces the same gap, so a disabled button is the honest reflection of it.
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  useEffect(() => {
    if (step === 'code') codeInput.current?.focus();
  }, [step]);

  async function post(path: string, payload: unknown) {
    const res = await fetch(`/api/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { res, data: await res.json().catch(() => ({})) };
  }

  async function requestCode(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { res, data } = await post('forgot-password', { email });
      if (!res.ok) {
        setError(data.error ?? 'Could not send a code');
        if (typeof data.retryAfterSeconds === 'number') setCooldown(data.retryAfterSeconds);
        return;
      }
      setNotice(data.message);
      setStep('code');
      setCooldown(60);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { res, data } = await post('verify-otp', { email, code });
      if (!res.ok) {
        setError(data.error ?? 'Could not verify that code');
        if (data.restart) {
          setStep('email');
          setCode('');
        }
        return;
      }
      setResetToken(data.resetToken);
      setStep('password');
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { res, data } = await post('reset-password', { resetToken, password });
      if (!res.ok) {
        setError(data.error ?? 'Could not reset your password');
        if (data.restart) {
          setStep('email');
          setCode('');
          setPassword('');
        }
        return;
      }
      setStep('done');
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  if (step === 'done') {
    return (
      <div className="space-y-5">
        <div className="flex items-center gap-2.5 text-risk-low">
          <CheckCircle2 className="h-5 w-5" aria-hidden />
          <h2 className="text-xl font-bold text-ink">Password changed</h2>
        </div>
        <p className="text-[13.5px] leading-relaxed text-ink-soft">
          You can sign in with your new password now. Anywhere you were already signed in has
          been signed out.
        </p>
        <button onClick={() => router.push('/login')} className="btn-primary w-full !py-3">
          Sign in
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-bold">
          {step === 'email' && 'Reset your password'}
          {step === 'code' && 'Check your email'}
          {step === 'password' && 'Choose a new password'}
        </h2>
        <p className="mt-1 text-[13.5px] text-ink-soft">
          {step === 'email' && 'We will email you a 6-digit code.'}
          {step === 'code' && (
            <>
              We sent a code to <span className="font-medium text-ink">{email}</span>. It expires
              in 10 minutes.
            </>
          )}
          {step === 'password' && 'At least 8 characters.'}
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-xl bg-risk-critical/10 px-3.5 py-2.5 text-[13px] text-risk-critical">
          {error}
        </p>
      )}
      {notice && step === 'code' && !error && (
        <p className="flex items-start gap-2 rounded-xl bg-brand/8 px-3.5 py-2.5 text-[13px] text-ink-soft">
          <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
          {notice}
        </p>
      )}

      {step === 'email' && (
        <form onSubmit={requestCode} className="space-y-4">
          <div>
            <label className="label" htmlFor="email">
              Email address
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="input"
              placeholder="you@example.com"
            />
          </div>
          <button type="submit" disabled={busy} className="btn-primary w-full !py-3">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : 'Send code'}
          </button>
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={submitCode} className="space-y-4">
          <div>
            <label className="label" htmlFor="code">
              6-digit code
            </label>
            <input
              id="code"
              ref={codeInput}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="input text-center font-mono text-2xl tracking-[0.4em]"
              placeholder="000000"
            />
          </div>
          <button
            type="submit"
            disabled={busy || code.length !== 6}
            className="btn-primary w-full !py-3"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : 'Verify code'}
          </button>
          <button
            type="button"
            onClick={() => requestCode()}
            disabled={busy || cooldown > 0}
            className="w-full text-[13px] font-medium text-ink-soft hover:text-ink disabled:opacity-50"
          >
            {cooldown > 0 ? `Resend in ${cooldown}s` : 'Send another code'}
          </button>
        </form>
      )}

      {step === 'password' && (
        <form onSubmit={submitPassword} className="space-y-4">
          <div>
            <label className="label" htmlFor="password">
              New password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="input"
              placeholder="At least 8 characters"
            />
          </div>
          <button
            type="submit"
            disabled={busy || password.length < 8}
            className="btn-primary w-full !py-3"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : 'Change password'}
          </button>
        </form>
      )}

      <p className="text-center text-[13px] text-ink-soft">
        Remembered it?{' '}
        <Link href="/login" className="font-semibold text-brand hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
