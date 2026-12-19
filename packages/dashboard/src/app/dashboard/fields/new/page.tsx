import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { AddFieldForm } from '@/components/farm/AddFieldForm';

export default function AddFieldPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-soft hover:text-ink"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        All fields
      </Link>

      <header>
        <p className="eyebrow">Your holding</p>
        <h1 className="mt-1 text-3xl font-bold">Add a field</h1>
        <p className="mt-1.5 text-[14px] leading-relaxed text-ink-soft">
          Every field you add is monitored independently — its own boundary, its own crop
          threshold, its own deed, and its own claims.
        </p>
      </header>

      <AddFieldForm />
    </div>
  );
}
