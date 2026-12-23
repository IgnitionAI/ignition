import './css/style.css'

import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import localFont from 'next/font/local'

import { isLocale } from '@/lib/locales'
import PwaManager from '@/components/ui/pwa-manager'

const displayFont = localFont({
  src: '../public/fonts/ignition/Geist-Variable.woff2',
  variable: '--font-geist-display',
  display: 'swap'
})

const bodyFont = localFont({
  src: '../public/fonts/ignition/Geist-Variable.woff2',
  variable: '--font-geist',
  display: 'swap'
})

const monoFont = localFont({
  src: '../public/fonts/ignition/GeistMono-Variable.woff2',
  variable: '--font-geist-mono',
  display: 'swap'
})

export const viewport: Viewport = {
  themeColor: '#0f172a',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export const metadata: Metadata = {
  title: {
    default: 'IgnitionAI — Train RL agents in your browser',
    template: '%s — IgnitionAI',
  },
  description:
    'The ML-Agents of the JavaScript creative ecosystem. Train reinforcement learning agents directly in the browser. Deploy anywhere via ONNX.',
  manifest: '/manifest.webmanifest',
  applicationName: 'IgnitionAI',
  appleWebApp: {
    capable: true,
    title: 'IgnitionAI',
    statusBarStyle: 'black-translucent',
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // La locale voyage en header (injectée par middleware) — le root layout
  // ne reçoit pas de params sous Next 16 (typed routes).
  const rawLocale = (await headers()).get('x-locale') ?? 'en'
  const locale = isLocale(rawLocale) ? rawLocale : 'en'

  return (
    <html
      lang={locale}
      dir="ltr"
      suppressHydrationWarning
      className={`scroll-smooth ${displayFont.variable} ${bodyFont.variable} ${monoFont.variable}`}
    >
      <body className="font-inter antialiased bg-slate-900 text-slate-100">
        <div className="flex flex-col min-h-screen overflow-hidden supports-[overflow:clip]:overflow-clip">
          {children}
        </div>
        <PwaManager locale={locale} />
      </body>
    </html>
  )
}
