import Link from 'next/link'
import type { cta as CtaMessages } from '@/messages/en/cta'
import type { Locale } from '@/lib/locales'

export default function Cta({ t, locale }: { t: typeof CtaMessages; locale: Locale }) {
  return (
    <section>
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div className="relative px-8 py-12 md:py-20 rounded-[3rem] overflow-hidden">
          {/* Radial gradient */}
          <div className="absolute flex items-center justify-center top-0 -translate-y-1/2 left-1/2 -translate-x-1/2 pointer-events-none -z-10 w-1/3 aspect-square" aria-hidden="true">
            <div className="absolute inset-0 translate-z-0 bg-indigo-500 rounded-full blur-[120px] opacity-70" />
            <div className="absolute w-1/4 h-1/4 translate-z-0 bg-indigo-400 rounded-full blur-[40px]" />
          </div>
          {/* Blurred shape */}
          <div className="absolute bottom-0 translate-y-1/2 left-0 blur-2xl opacity-50 pointer-events-none -z-10" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" width="434" height="427">
              <defs>
                <linearGradient id="bs5-a" x1="19.609%" x2="50%" y1="14.544%" y2="100%">
                  <stop offset="0%" stopColor="#6366F1" />
                  <stop offset="100%" stopColor="#6366F1" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path fill="url(#bs5-a)" fillRule="evenodd" d="m0 0 461 369-284 58z" transform="matrix(1 0 0 -1 0 427)" />
            </svg>
          </div>
          {/* Content */}
          <div className="max-w-3xl mx-auto text-center">
            <div>
              <div className="inline-flex font-medium bg-clip-text text-transparent bg-linear-to-r from-indigo-500 to-indigo-200 pb-3">
                {t.kicker}
              </div>
            </div>
            <h2 className="h2 bg-clip-text text-transparent bg-linear-to-r from-slate-200/60 via-slate-200 to-slate-200/60 pb-4">
              {t.title}
            </h2>
            <p className="text-lg text-slate-400 mb-8">
              {t.descriptionBefore}<code className="text-indigo-400 font-mono">{t.trainCode}</code>{t.descriptionAfter}
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <a className="btn inline-flex items-center justify-center text-slate-900 bg-linear-to-r from-white/80 via-white to-white/80 hover:bg-white transition duration-150 ease-in-out group" href="https://github.com/IgnitionAI/ignition">
                {t.starGithub}
                <svg className="w-3.5 h-3.5 shrink-0 text-indigo-500 group-hover:translate-x-0.5 transition-transform duration-150 ease-in-out ml-1.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 8h10M9 4l4 4-4 4" />
                </svg>
              </a>
              <Link className="btn text-slate-200 hover:text-white bg-slate-900/40 hover:bg-slate-900/60 border border-slate-800 transition duration-150 ease-in-out" href={`/${locale}/docs`}>
                {t.readDocs}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
