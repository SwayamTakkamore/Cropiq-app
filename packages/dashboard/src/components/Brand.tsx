import Link from 'next/link';

export function Logo({ href = '/', compact = false }: { href?: string; compact?: boolean }) {
  return (
    <Link href={href} className="inline-flex items-center gap-2.5 group">
      <span className="relative grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-brand to-brand-strong shadow-sm">
        <svg viewBox="0 0 24 24" className="h-5 w-5 text-white" fill="none" aria-hidden>
          <path
            d="M12 21c0-5.5 2.5-9 7-10.5C18.5 16 16 19 12 21Zm0 0c0-5.5-2.5-9-7-10.5C5.5 16 8 19 12 21Zm0 0V9m0 0a4 4 0 1 1 0-5.6A4 4 0 0 1 12 9Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="text-[17px] font-bold tracking-tight text-ink">CropIQ</span>
          <span className="text-[10px] font-medium uppercase tracking-[0.13em] text-ink-faint">
            Satellite · ZK Insurance
          </span>
        </span>
      )}
    </Link>
  );
}

export function ZkBadge({ label = 'Zero-knowledge' }: { label?: string }) {
  return (
    <span className="chip bg-zk-soft text-zk-ink">
      <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" aria-hidden>
        <path
          d="M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6l7-3Z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
      {label}
    </span>
  );
}
