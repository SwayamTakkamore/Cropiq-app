'use client';
import { useState } from 'react';
import { CheckCircle2, HelpCircle, Loader2, Search, ShieldOff, XCircle } from 'lucide-react';

type Outcome =
  | { kind: 'approved'; timestamp: number; reference: string }
  | { kind: 'not-eligible'; timestamp: number; reference: string }
  | { kind: 'unknown'; reference: string }
  | { kind: 'malformed' };

/**
 * The insurer's entire interface: paste a reference, get an answer.
 *
 * No jargon, no cryptography on screen unless asked for. The person using this
 * is settling a claim, not evaluating a protocol.
 */
export function VerifyPanel() {
  const [reference, setReference] = useState('');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    const ref = reference.trim().toLowerCase();
    setOutcome(null);

    if (!/^[0-9a-f]{64}$/.test(ref)) {
      setOutcome({ kind: 'malformed' });
      return;
    }

    setBusy(true);
    // A visible beat: verification is genuinely fast, and a result that appears
    // instantly reads as though nothing was checked.
    await new Promise((r) => setTimeout(r, 550));
    try {
      const res = await fetch(`/api/zk/verify/${ref}`);
      if (res.status === 404) {
        setOutcome({ kind: 'unknown', reference: ref });
      } else if (res.ok) {
        const data = (await res.json()) as { payout_eligible: boolean; timestamp: number };
        setOutcome({
          kind: data.payout_eligible ? 'approved' : 'not-eligible',
          timestamp: data.timestamp,
          reference: ref,
        });
      } else {
        setOutcome({ kind: 'unknown', reference: ref });
      }
    } catch {
      setOutcome({ kind: 'unknown', reference: ref });
    }
    setBusy(false);
  }

  return (
    <div className="space-y-5">
      <form onSubmit={check} className="card p-6">
        <label className="label" htmlFor="reference">
          Claim reference from the farmer
        </label>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            id="reference"
            className="field flex-1 font-mono text-[13px]"
            value={reference}
            onChange={(e) => {
              setReference(e.target.value);
              setOutcome(null);
            }}
            placeholder="Paste the 64-character reference here"
            spellCheck={false}
            autoComplete="off"
          />
          <button type="submit" disabled={busy || !reference.trim()} className="btn-primary !px-6 sm:w-auto">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Search className="h-4 w-4" aria-hidden />}
            {busy ? 'Checking…' : 'Check claim'}
          </button>
        </div>
        <p className="mt-2.5 text-[12.5px] text-ink-faint">
          This is the only thing you need. There are no documents to collect and no inspection to
          arrange.
        </p>
      </form>

      {busy && (
        <div className="card flex items-center gap-3 p-6">
          <Loader2 className="h-5 w-5 animate-spin text-brand" aria-hidden />
          <div>
            <p className="font-semibold">Checking the proof</p>
            <p className="text-[13px] text-ink-soft">Verifying against the ledger record…</p>
          </div>
        </div>
      )}

      {outcome && !busy && <Result outcome={outcome} />}
    </div>
  );
}

function Result({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === 'malformed') {
    return (
      <div className="card animate-in-up border-l-4 border-l-risk-moderate p-6">
        <div className="flex gap-3">
          <HelpCircle className="mt-0.5 h-6 w-6 shrink-0 text-risk-moderate" aria-hidden />
          <div>
            <h2 className="text-lg font-bold">That doesn&apos;t look like a claim reference</h2>
            <p className="mt-1 text-[13.5px] leading-relaxed text-ink-soft">
              A reference is exactly 64 characters made up of the digits 0–9 and the letters a–f.
              Ask the farmer to copy it again from their claim receipt.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (outcome.kind === 'unknown') {
    return (
      <div className="card animate-in-up border-l-4 border-l-ink-faint p-6">
        <div className="flex gap-3">
          <ShieldOff className="mt-0.5 h-6 w-6 shrink-0 text-ink-faint" aria-hidden />
          <div>
            <h2 className="text-lg font-bold">No claim found with that reference</h2>
            <p className="mt-1 text-[13.5px] leading-relaxed text-ink-soft">
              Nothing has been filed under this reference. Either it was mistyped, or no claim was
              ever submitted. Do not pay out on this.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const approved = outcome.kind === 'approved';
  return (
    <div
      className={`card animate-in-up overflow-hidden border-l-4 ${
        approved ? 'border-l-risk-low' : 'border-l-risk-critical'
      }`}
    >
      <div className={`px-6 py-6 ${approved ? 'bg-risk-low/[0.06]' : 'bg-risk-critical/[0.05]'}`}>
        <div className="flex items-start gap-4">
          {approved ? (
            <CheckCircle2 className="mt-0.5 h-9 w-9 shrink-0 text-risk-low" aria-hidden />
          ) : (
            <XCircle className="mt-0.5 h-9 w-9 shrink-0 text-risk-critical" aria-hidden />
          )}
          <div>
            <h2 className="text-2xl font-bold">
              {approved ? 'Genuine claim — eligible for payout' : 'Not eligible for payout'}
            </h2>
            <p className="mt-1.5 max-w-xl text-[14px] leading-relaxed text-ink-soft">
              {approved
                ? 'The crop loss on this farm was independently measured from satellite imagery and meets the insured threshold. The proof checks out.'
                : 'A claim exists under this reference, but it does not meet the insured threshold. No payout is due.'}
            </p>
          </div>
        </div>
      </div>

      <dl className="grid gap-px bg-line sm:grid-cols-3">
        {[
          ['Decision', approved ? 'Pay out' : 'Decline'],
          ['Filed on', new Date(outcome.timestamp * 1000).toLocaleDateString(undefined, {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          })],
          ['Checked', 'Just now'],
        ].map(([k, v]) => (
          <div key={k} className="bg-white px-6 py-4">
            <dt className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">{k}</dt>
            <dd className="mt-1 text-[15px] font-semibold">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="border-t bg-sunken/50 px-6 py-4">
        <p className="text-[12.5px] leading-relaxed text-ink-soft">
          <strong className="text-ink">What you were not told, by design:</strong> which field this
          is, who farms it, where it is, or how large the loss was. You have everything needed to
          settle and nothing that could identify the farmer. Anyone can repeat this check, at any
          time, and get the same answer.
        </p>
        <p className="mt-2 break-all font-mono text-[11px] text-ink-faint">{outcome.reference}</p>
      </div>
    </div>
  );
}
