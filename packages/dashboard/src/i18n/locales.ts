/**
 * The languages CropIQ speaks.
 *
 * Marathi first, because the farmers this is built for are in Vidarbha and
 * their 7/12 extract, their village name and their own name are already in
 * it. Hindi second, for migrant tenants and anyone more comfortable in it.
 * English last — it is the language of the people who built this, not of the
 * people who use it.
 *
 * Locale lives in a cookie rather than the URL. A farmer opening the app on a
 * borrowed phone should not have to notice a path segment, and it keeps every
 * existing route working unchanged.
 */
export const LOCALES = ['mr', 'hi', 'en'] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

export const LOCALE_COOKIE = 'cropiq_locale';

/** Shown in the switcher, each in its own script — someone who cannot read
 *  the current language still has to be able to find their own. */
export const LOCALE_LABELS: Record<Locale, string> = {
  mr: 'मराठी',
  hi: 'हिंदी',
  en: 'English',
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}
