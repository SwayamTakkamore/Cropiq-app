import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: 'CropIQ - Satellite-verified crop insurance',
  description:
    'Satellite monitoring and zero-knowledge proofs that let farmers prove a crop loss without revealing their identity, land records or finances.',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Read on the server so the first paint is already in the farmer's language.
  // Switching languages after the page has rendered in English is the kind of
  // flicker that makes someone think they did something wrong.
  const locale = await getLocale();

  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="min-h-screen antialiased">
        <NextIntlClientProvider>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
