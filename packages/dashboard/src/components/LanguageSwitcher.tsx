'use client';
import { useTransition } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Globe } from 'lucide-react';
import { setLocale } from '@/app/actions/locale';
import { LOCALE_LABELS, LOCALES } from '@/i18n/locales';

/**
 * Language chooser.
 *
 * Each option is written in its own script, because someone who cannot read
 * the language currently on screen still has to be able to find theirs. That
 * rules out translating the option labels, which would put "Marathi" in front
 * of a Marathi speaker who reads no English.
 *
 * Rendered as plain buttons rather than a select: a select on a low-end
 * Android collapses to a native picker whose label is also in the language
 * the user is trying to leave.
 */
export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
  const locale = useLocale();
  const router = useRouter();
  const t = useTranslations('lang');
  const [pending, startTransition] = useTransition();

  function choose(next: string) {
    if (next === locale) return;
    startTransition(async () => {
      await setLocale(next);
      // Server components hold the translated strings, so the tree has to be
      // re-fetched rather than just re-rendered.
      router.refresh();
    });
  }

  return (
    <div
      className={`flex items-center gap-1 ${pending ? 'opacity-60' : ''}`}
      role="group"
      aria-label={t('label')}
    >
      {!compact && <Globe className="mr-0.5 h-3.5 w-3.5 text-ink-faint" aria-hidden />}
      {LOCALES.map((option) => (
        <button
          key={option}
          type="button"
          lang={option}
          onClick={() => choose(option)}
          aria-pressed={option === locale}
          className={`rounded-lg px-2.5 py-1 text-[13px] font-medium transition-colors ${
            option === locale
              ? 'bg-ink text-white'
              : 'text-ink-soft hover:bg-sunken'
          }`}
        >
          {LOCALE_LABELS[option]}
        </button>
      ))}
    </div>
  );
}
