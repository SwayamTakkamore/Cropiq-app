'use server';

import { cookies } from 'next/headers';
import { isLocale, LOCALE_COOKIE } from '@/i18n/locales';

/**
 * Stores the chosen language.
 *
 * A cookie rather than an account setting, deliberately: the language has to
 * be changeable before anyone has signed in, because the sign-in page is the
 * first thing a farmer has to read.
 */
export async function setLocale(value: string): Promise<void> {
  if (!isLocale(value)) return;
  (await cookies()).set(LOCALE_COOKIE, value, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
  });
}
