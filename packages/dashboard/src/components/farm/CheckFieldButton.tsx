'use client';
import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Check, Loader2, RefreshCw } from 'lucide-react';
import { api, ApiError } from '@/lib/api';

/**
 * "Check my field" — the farmer's manual satellite refresh.
 *
 * There is no cap on how many times this can be used; the only limit is a
 * 30-minute wait between checks, because the satellite passes every five days
 * and a quicker refresh returns the same observation at the cost of a STAC
 * call. Rather than let someone press a button that refuses them, the wait is
 * shown counting down.
 *
 * The deadline is kept in localStorage so it survives a reload — otherwise
 * refreshing the page appears to reset the limit, and the farmer learns the
 * button lies.
 */
const WAIT_KEY = (fieldId: string) => `cropiq:next-check:${fieldId}`;

function secondsLeft(fieldId: string): number {
  if (typeof window === 'undefined') return 0;
  const until = Number(window.localStorage.getItem(WAIT_KEY(fieldId)) ?? 0);
  return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

export function CheckFieldButton({ fieldId }: { fieldId: string }) {
  const t = useTranslations('check');
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read the stored deadline on mount rather than during render, so the
  // server-rendered markup and the first client render agree.
  useEffect(() => setWait(secondsLeft(fieldId)), [fieldId]);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setInterval(() => setWait(secondsLeft(fieldId)), 1000);
    return () => clearInterval(timer);
  }, [wait, fieldId]);

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 2500);
    return () => clearTimeout(timer);
  }, [done]);

  const hold = useCallback(
    (seconds: number) => {
      window.localStorage.setItem(WAIT_KEY(fieldId), String(Date.now() + seconds * 1000));
      setWait(seconds);
    },
    [fieldId]
  );

  const check = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await api.refreshField(fieldId);
      await queryClient.invalidateQueries();
      setDone(true);
      hold(30 * 60);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        // The server is the authority on how long is left — a client clock
        // that has drifted must not be able to shorten the wait.
        hold(err.retryAfter ?? 30 * 60);
      } else {
        setError(err instanceof ApiError ? err.message : t('failed'));
      }
    } finally {
      setBusy(false);
    }
  }, [fieldId, queryClient, hold, t]);

  const waiting = wait > 0;

  return (
    <div className="text-right">
      <button
        onClick={check}
        disabled={busy || waiting}
        className="btn-ghost disabled:opacity-55"
        title={waiting ? t('waitingHint') : t('hint')}
      >
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : done ? (
          <Check className="h-3.5 w-3.5 text-risk-low" aria-hidden />
        ) : (
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
        )}
        {busy
          ? t('checking')
          : done
            ? t('upToDate')
            : waiting
              ? t('again', {
                  wait:
                    wait >= 60
                      ? t('minutes', { count: Math.ceil(wait / 60) })
                      : t('seconds', { count: wait }),
                })
              : t('action')}
      </button>
      {error && (
        <p role="alert" className="mt-1 text-[12px] text-risk-critical">
          {error}
        </p>
      )}
    </div>
  );
}
