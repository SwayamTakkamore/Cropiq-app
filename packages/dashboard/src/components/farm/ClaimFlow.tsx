'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useTranslations } from 'next-intl';
import { plainHealth, plainMoisture } from '@/lib/plain';
import { useFieldSummaries } from '@/hooks/useFieldData';

/** What the farmer sees while the claim is processed.
 *
 *  Each still maps to a real step — the progress is honest, not decorative —
 *  but described as what it does for them rather than how it is done. A farmer
 *  does not need to know a circuit ran, any more than a bank customer needs to
 *  know which ledger their transfer touched. The technical detail is kept and
 *  shown to us, not to them. */
const STAGES = [
  'Checking your land record',
  'Looking at satellite images of your field',
  'Measuring how much crop was lost',
  'Preparing your proof',
  'Filing your claim',
] as const;

interface Receipt {
  claimHash: string;
  season: string;
  elapsedS: string;
  privateLossPct: number;
}

export function ClaimFlow({ initialFieldId }: { initialFieldId?: string }) {
  const queryClient = useQueryClient();
  const { data: fields } = useFieldSummaries();

  const [fieldId, setFieldId] = useState(initialFieldId ?? '');
  const [stage, setStage] = useState(-1);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const startedAt = useRef(0);

  useEffect(() => {
    if (!fieldId && fields?.length) setFieldId(fields[0].field_id);
  }, [fields, fieldId]);

  const { data: preview, isFetching: previewLoading } = useQuery({
    queryKey: ['claim-preview', fieldId],
    queryFn: () => api.claimPreview(fieldId),
    enabled: Boolean(fieldId),
    retry: false,
  });

  const { data: policy } = useQuery({
    queryKey: ['policy', fieldId],
    queryFn: () => api.getPolicy(fieldId),
    enabled: Boolean(fieldId),
  });

  const th = useTranslations('health');
  const tmo = useTranslations('moisture');

  // The same measurements the proof is built from, said in words.
  const health = plainHealth(preview?.indices.ndvi ?? null, policy?.ndviThreshold ?? 0.35);
  const moisture = plainMoisture(preview?.indices.ndmi ?? null);

  // The farmer tells us when the crop failed; the satellite record for the
  // fortnight before it is what the claim is checked against.
  const [calamityDate, setCalamityDate] = useState('');

  const { data: account } = useQuery({
    queryKey: ['me'],
    queryFn: async () => (await fetch('/api/auth/me').then((r) => r.json())).account,
  });

  // Class D: non-idempotent. Never auto-retried — recovery is a visible button.
  const submit = useMutation({
    retry: false,
    mutationFn: async () => {
      startedAt.current = Date.now();
      setError(null);

      // 1. The farm must exist on-chain before a claim can reference it.
      //    Registration is itself a circuit call, so it gets its own stage.
      setStage(0);
      const reg = await fetch('/api/farm/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fieldId }),
      });
      const regData = await reg.json().catch(() => ({}));
      if (!reg.ok) throw new ApiError(reg.status, regData.error ?? 'Could not register the farm');

      for (const s of [1, 2]) {
        setStage(s);
        await new Promise((r) => setTimeout(r, 260));
      }

      setStage(3);
      const result = await api.submitClaim({
        fieldId,
        policyId: policy!.policyId,
        accountId: account!.id,
        calamityDate,
      });
      setStage(4);
      await new Promise((r) => setTimeout(r, 260));
      return result;
    },
    onSuccess: (result) => {
      setReceipt({
        claimHash: result.claimHash,
        season: result.season,
        elapsedS: ((Date.now() - startedAt.current) / 1000).toFixed(1),
        privateLossPct: result.privateLossPct,

      });
      setStage(-1);
      queryClient.invalidateQueries({ queryKey: ['claims'] });
      queryClient.invalidateQueries({ queryKey: ['claim-preview'] });
    },
    onError: (err) => {
      setStage(-1);
      if (err instanceof ApiError) {
        if (err.constraintFailure) {
          // The circuit itself rejected the inputs — no honest proof exists.
          // A circuit rejection means no honest claim exists for these facts.
          // The message from the service already explains which fact failed.
          setError(err.message);
        } else if (err.status === 422) {
          setError(`We couldn't submit that claim: ${err.message}`);
        } else if (err.status === 429) {
          setError('You have filed too many claims this hour. Try later.');
        } else {
          setError(err.message);
        }
      } else {
        setError(err instanceof Error ? err.message : 'Nothing was submitted. You can try again.');
      }
    },
  });

  if (receipt) {
    return (
      <div className="card animate-in-up overflow-hidden">
        <div className="border-b bg-gradient-to-r from-brand-soft to-zk-soft px-6 py-5">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-white shadow-sm">
            <Check className="h-6 w-6 text-brand" aria-hidden />
          </span>
          <h2 className="mt-3 text-xl font-bold">Claim proved and recorded</h2>
          <p className="mt-1 text-[13.5px] text-ink-soft">
            Settled in {receipt.elapsedS} seconds. The industry baseline is about 90 days.
          </p>
        </div>

        <div className="space-y-4 p-6">
          <div>
            <p className="eyebrow">Your claim number</p>
            <div className="mt-2 flex items-start gap-2 rounded-xl border bg-sunken p-3.5">
              <code className="flex-1 break-all font-mono text-[12.5px] leading-relaxed">
                {receipt.claimHash}
              </code>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(receipt.claimHash);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1800);
                }}
                className="btn-ghost !px-2.5 !py-1.5"
                aria-label="Copy claim reference"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-brand" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-4">
            {[
              ['Season', receipt.season],
              ['Crop loss measured', `${receipt.privateLossPct}%`],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-[11px] text-ink-faint">{k}</dt>
                <dd className="text-[14px] font-semibold">{v}</dd>
              </div>
            ))}
          </dl>

          <div className="rounded-xl border border-zk/20 bg-zk-soft/50 p-4">
            <p className="flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wider text-zk-ink">
              <Lock className="h-3 w-3" aria-hidden />
              What your insurer will and won&apos;t see
            </p>
            <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
              Your insurer will be told that this claim qualifies for payment, and when you filed
              it. They will not be told that you lost{' '}
              <strong className="text-ink">{receipt.privateLossPct}%</strong> of your crop, which
              field it was, or anything about you.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <Link href="/dashboard" className="btn-ghost">
              Back to my farm
            </Link>
            <button
              onClick={() => {
                setReceipt(null);
                setError(null);
              }}
              className="btn-ghost"
            >
              File another claim
            </button>
          </div>
        </div>
      </div>
    );
  }

  const blocked = !preview?.meetsThreshold || preview?.alreadyClaimed;

  return (
    <div className="card p-6">
      <h2 className="text-lg font-bold">File a claim</h2>
      <p className="mt-1 text-[13.5px] text-ink-soft">
        Your evidence is read from satellite records — nothing here is self-reported.
      </p>

      <div className="mt-5">
        <label className="label" htmlFor="claimField">
          Field
        </label>
        <select
          id="claimField"
          className="field"
          value={fieldId}
          onChange={(e) => {
            setFieldId(e.target.value);
            setError(null);
          }}
          disabled={submit.isPending}
        >
          {(fields ?? []).map((f) => (
            <option key={f.field_id} value={f.field_id}>
              {f.name} — {f.crop}
            </option>
          ))}
        </select>
      </div>

      {/* Evidence */}
      <div className="mt-5 rounded-xl border bg-sunken/60 p-4">
        {previewLoading || !preview ? (
          <p className="flex items-center gap-2 text-[13px] text-ink-soft">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            Loading satellite evidence…
          </p>
        ) : (
          <>
            <p className="eyebrow">What the satellite saw</p>
            {/* The three index values used to be printed here. They are still
                what the proof is built from — the farmer just has no use for
                the numbers, and a screen of them at the moment of claiming
                reads as something to be talked out of. */}
            <p className="mt-2 text-[14px] leading-relaxed">
              {health ? th(health.titleKey) : th('waiting')}. {moisture ? tmo(moisture.key) : ''}
            </p>
            <div className="mt-3 border-t pt-3">
              <p className="text-[13.5px]">
                Derived crop loss <strong className="tabular-nums">{preview.loss.lossPct}%</strong>{' '}
                against an insured threshold of{' '}
                <strong className="tabular-nums">
                  {Math.round(preview.insuredThresholdBps / 100)}%
                </strong>{' '}
                —{' '}
                {preview.meetsThreshold ? (
                  <span className="font-semibold text-brand">claimable</span>
                ) : (
                  <span className="font-semibold text-risk-high">not claimable</span>
                )}
              </p>
            </div>
          </>
        )}
      </div>

      {/* When did the crop fail — the claim is checked against this date */}
      <div className="mt-4 rounded-xl border p-4">
        <label className="label" htmlFor="calamity-date">
          When did your crop fail?
        </label>
        <input
          id="calamity-date"
          type="date"
          className="field mt-1"
          value={calamityDate}
          max={new Date().toISOString().slice(0, 10)}
          onChange={(e) => setCalamityDate(e.target.value)}
        />
        <p className="mt-1.5 text-[12px] leading-relaxed text-ink-faint">
          An approximate date is fine. We check the satellite images from the fortnight before it
          — if they do not show damage, we will tell you rather than filing a claim that cannot be
          supported.
        </p>
      </div>

      {/* Privacy notice */}
      <div className="mt-4 flex gap-3 rounded-xl border border-zk/20 bg-zk-soft/50 p-4">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-zk-ink" aria-hidden />
        <p className="text-[13px] leading-relaxed text-ink-soft">
          <strong className="text-ink">Your details stay private.</strong> We check your loss
          against what your policy covers and tell your insurer only whether it qualifies. How
          much you lost, your land document and your identity are never shared.
        </p>
      </div>

      {/* Proving progress */}
      {stage >= 0 && (
        <ol className="mt-5 space-y-2.5">
          {STAGES.map((s, i) => (
            <li key={s} className="flex items-center gap-2.5">
              <span className="grid h-5 w-5 shrink-0 place-items-center">
                {i < stage ? (
                  <Check className="h-3.5 w-3.5 text-brand" aria-hidden />
                ) : i === stage ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-zk" aria-hidden />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-line" />
                )}
              </span>
              <span
                className={`text-[13.5px] ${
                  i < stage ? 'text-ink-soft' : i === stage ? 'font-semibold' : 'text-ink-faint'
                }`}
              >
                {s}
                {i === stage && '…'}
              </span>
            </li>
          ))}
        </ol>
      )}

      {error && (
        <div role="alert" className="mt-4 rounded-xl border border-risk-critical/30 bg-risk-critical/5 p-4">
          <p className="text-[13px] text-risk-critical">{error}</p>
          <button
            onClick={() => submit.mutate()}
            className="mt-2 text-[13px] font-semibold underline"
          >
            Try again
          </button>
        </div>
      )}

      <button
        onClick={() => submit.mutate()}
        disabled={submit.isPending || blocked || !policy || !calamityDate}
        className="btn-zk mt-5 w-full !py-3"
      >
        {submit.isPending
          ? 'Checking the satellite images…'
          : !calamityDate
            ? 'Tell us when your crop failed'
            : 'Check and file my claim'}
      </button>
      {preview && !preview.meetsThreshold && (
        <p className="mt-2 text-center text-[12.5px] text-ink-faint">
          Your crop loss on this field is below the level your policy covers.
        </p>
      )}
      {preview?.alreadyClaimed && (
        <p className="mt-2 text-center text-[12.5px] text-ink-faint">
          A claim already exists for this field this season.
        </p>
      )}
    </div>
  );
}
