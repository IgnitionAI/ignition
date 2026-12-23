import nextra from 'nextra'

const withNextra = nextra({
  contentDirBasePath: '/docs',
})

export default withNextra({
  pageExtensions: ['js', 'jsx', 'md', 'mdx', 'ts', 'tsx'],
  // Lu par nextra (NEXTRA_LOCALES pour son pageMap/proxy) — Next App Router
  // l'ignore lui-même ; notre proxy maison gère le routing /[locale].
  i18n: {
    locales: ['en', 'fr'],
    defaultLocale: 'en',
  },
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      {
        source: '/manifest.webmanifest',
        headers: [
          { key: 'Content-Type', value: 'application/manifest+json; charset=utf-8' },
          { key: 'Cache-Control', value: 'public, max-age=3600' },
        ],
      },
    ]
  },
  async rewrites() {
    return [
      // Serve Vite-built demos at /demos/<slug>/ by rewriting to their index.html
      { source: '/demos/:slug', destination: '/demos/:slug/index.html' },
      { source: '/demos/:slug/', destination: '/demos/:slug/index.html' },
    ]
  },
})
