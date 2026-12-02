import { i18nProvider } from 'fumadocs-ui/i18n'
import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import Script from 'next/script'
import { Provider } from '@/components/provider'
import { TrackCopies } from '@/components/track'
import { i18n, isLang } from '@/lib/i18n'
import { baseOptions } from '@/lib/layout.shared'
import { siteUrl } from '@/lib/shared'
import { source } from '@/lib/source'
import { translations } from '@/lib/translations'
import '../global.css'

/** The Octadash that counts the docs' visits, set when the image is built. */
const analytics =
  process.env.NEXT_PUBLIC_OCTADASH_SCRIPT && process.env.NEXT_PUBLIC_OCTADASH_KEY
    ? { src: process.env.NEXT_PUBLIC_OCTADASH_SCRIPT, key: process.env.NEXT_PUBLIC_OCTADASH_KEY }
    : null

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { template: '%s · Octadash Docs', default: 'Octadash Docs' },
  icons: { icon: '/favicon.svg?v=2' },
}

export function generateStaticParams() {
  return i18n.languages.map((lang) => ({ lang }))
}

export default async function Layout({ params, children }: LayoutProps<'/[lang]'>) {
  const { lang } = await params
  if (!isLang(lang)) notFound()
  return (
    <html lang={lang === 'pt' ? 'pt-BR' : 'en'} suppressHydrationWarning>
      <head>
        <link
          rel="preload"
          href="/fonts/inter-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin=""
        />
        <link
          rel="preload"
          href="/fonts/outfit-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin=""
        />
      </head>
      <body className="flex min-h-screen flex-col">
        <Provider i18n={i18nProvider(translations, lang)}>
          <DocsLayout tree={source.getPageTree(lang)} {...baseOptions(lang)}>
            {children}
          </DocsLayout>
        </Provider>
        <TrackCopies />
        {/* The docs count their own visits and events with an Octadash (no
            cookie) only when the build names one; a build without it sends nothing. */}
        {analytics && <Script defer src={analytics.src} data-key={analytics.key} />}
      </body>
    </html>
  )
}
