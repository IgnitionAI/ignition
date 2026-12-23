import Link from 'next/link'
import { getLatestHighlights } from '@/lib/changelog'
import type { changelog as ChangelogMessages } from '@/messages/en/changelog'
import type { Locale } from '@/lib/locales'

export default function Changelog({ t, locale }: { t: (typeof ChangelogMessages)['section']; locale: Locale }) {
  const { release, highlights } = getLatestHighlights(5)
  if (!release) return null

  const prettyDate = new Date(release.date).toLocaleDateString(locale === 'fr' ? 'fr-FR' : 'en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  return (
    <section className="relative">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div className="py-12 md:py-20 border-t border-slate-800">

          {/* Header */}
          <div className="max-w-3xl mx-auto text-center pb-8 md:pb-12">
            <div className="inline-flex font-medium bg-clip-text text-transparent bg-linear-to-r from-indigo-500 to-indigo-200 pb-3">
              {t.eyebrow}
            </div>
            <h2 className="h2 bg-clip-text text-transparent bg-linear-to-r from-slate-200/60 via-slate-200 to-slate-200/60 pb-4">
              {t.title}
            </h2>
            <p className="text-lg text-slate-400">
              {t.descriptionBefore}
              <Link href={`/${locale}/changelog`} className="text-indigo-400 hover:text-indigo-300 underline">
                {t.fullChangelog}
              </Link>
              {t.descriptionAfter}
            </p>
          </div>

          {/* Release card */}
          <div
            className="max-w-3xl mx-auto p-6 md:p-8 rounded-xl bg-slate-900/50 border border-slate-800"
            data-aos="fade-up"
          >
            <div className="flex items-center gap-3 mb-4 flex-wrap">
              <span className="font-mono text-sm px-3 py-1 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/30">
                {release.version}
              </span>
              <span className="text-slate-300 font-semibold">{release.title}</span>
              <span className="text-slate-400 text-sm ml-auto">{prettyDate}</span>
            </div>

            <ul className="space-y-3">
              {highlights.map((h, i) => (
                <li key={i} className="flex items-start gap-3">
                  <span className="flex-shrink-0 w-1.5 h-1.5 rounded-full bg-indigo-400 mt-2" />
                  <div>
                    <span className="text-xs font-mono text-slate-400 uppercase tracking-wider mr-2">
                      {h.section}
                    </span>
                    <span className="text-slate-300">{h.bullet}</span>
                  </div>
                </li>
              ))}
            </ul>

            <div className="mt-6 pt-6 border-t border-slate-800 text-center">
              <Link
                href={`/${locale}/changelog`}
                className="text-indigo-400 hover:text-indigo-300 text-sm font-medium"
              >
                {t.seeFull}
              </Link>
            </div>
          </div>

        </div>
      </div>
    </section>
  )
}
