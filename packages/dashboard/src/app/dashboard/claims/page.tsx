'use client';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ClaimFlow } from '@/components/farm/ClaimFlow';
import { ClaimTable } from '@/components/ClaimTable';
import { useClaims } from '@/hooks/useFieldData';

function ClaimsContent() {
  const th = useTranslations('history');
  const fieldId = useSearchParams().get('field') ?? undefined;
  const { data: claims } = useClaims();

  return (
    <div className="space-y-7">
      <header>
        <p className="eyebrow">Insurance</p>
        <h1 className="mt-1 text-3xl font-bold">Claims</h1>
        <p className="mt-1.5 text-[13.5px] text-ink-soft">
          File a claim from satellite evidence, and track every claim you have made.
        </p>
      </header>

      <div>
        <ClaimFlow initialFieldId={fieldId} />

      </div>

      <section>
        <h2 className="text-lg font-bold">{th('title')}</h2>
        <p className="mb-3 mt-0.5 text-[13px] text-ink-soft">{th('subtitle')}</p>
        <ClaimTable claims={claims ?? []} />
      </section>
    </div>
  );
}

export default function ClaimsPage() {
  return (
    <Suspense>
      <ClaimsContent />
    </Suspense>
  );
}
