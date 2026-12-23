import Link from 'next/link'

import Logo from './logo'
import MobileMenu from './mobile-menu'
import LanguageSwitcher from './language-switcher'
import type { nav as NavMessages } from '@/messages/en/nav'
import type { Locale } from '@/lib/locales'

export default function Header({ t, locale }: { t: typeof NavMessages; locale: Locale }) {
  return (
    <header className="absolute w-full z-30 pt-[env(safe-area-inset-top)]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div className="flex items-center justify-between h-16 md:h-20">

          {/* Site branding */}
          <div className="flex-1">
            <Logo />
          </div>

          {/* Desktop navigation */}
          <nav className="hidden md:flex md:grow" aria-label={locale === 'fr' ? 'Navigation principale' : 'Main navigation'}>

            {/* Desktop menu links */}
            <ul className="flex grow justify-center flex-wrap items-center">
              <li>
                <Link className="font-medium text-sm text-slate-300 hover:text-white mx-4 lg:mx-5 transition duration-150 ease-in-out" href={`/${locale}#skills`}>{t.skills}</Link>
              </li>
              <li>
                <Link className="font-medium text-sm text-slate-300 hover:text-white mx-4 lg:mx-5 transition duration-150 ease-in-out" href={`/${locale}#quickstart`}>{t.quickstart}</Link>
              </li>
              <li>
                <Link className="font-medium text-sm text-slate-300 hover:text-white mx-4 lg:mx-5 transition duration-150 ease-in-out" href={`/${locale}#features`}>{t.features}</Link>
              </li>
              <li>
                <Link className="font-medium text-sm text-slate-300 hover:text-white mx-4 lg:mx-5 transition duration-150 ease-in-out" href={`/${locale}#demos`}>{t.demos}</Link>
              </li>
              <li>
                <Link className="font-medium text-sm text-slate-300 hover:text-white mx-4 lg:mx-5 transition duration-150 ease-in-out" href={`/${locale}/docs`}>{t.docs}</Link>
              </li>
              <li>
                <Link className="font-medium text-sm text-slate-300 hover:text-white mx-4 lg:mx-5 transition duration-150 ease-in-out" href={`/${locale}/blog`}>{t.blog}</Link>
              </li>
            </ul>

          </nav>

          {/* CTA links */}
          <ul className="flex-1 flex justify-end items-center">
            <li className="hidden sm:block mr-4">
              <LanguageSwitcher locale={locale} />
            </li>
            <li>
              <a className="font-medium text-xs sm:text-sm text-slate-300 hover:text-white whitespace-nowrap transition duration-150 ease-in-out" href="https://www.npmjs.com/package/@ignitionai/core" target="_blank" rel="noopener noreferrer">{t.npm}</a>
            </li>
            <li className="ml-6">
              <a className="btn-sm text-xs sm:text-sm text-slate-300 hover:text-white transition duration-150 ease-in-out w-full group [background:linear-gradient(var(--color-slate-900),var(--color-slate-900))_padding-box,conic-gradient(var(--color-slate-400),var(--color-slate-700)_25%,var(--color-slate-700)_75%,var(--color-slate-400)_100%)_border-box] relative before:absolute before:inset-0 before:bg-slate-800/30 before:rounded-full before:pointer-events-none" href="https://github.com/IgnitionAI/ignition" target="_blank" rel="noopener noreferrer">
                <span className="relative inline-flex items-center">
                  {t.starGithub}
                  <svg className="w-3.5 h-3.5 shrink-0 text-indigo-400 group-hover:translate-x-0.5 transition-transform duration-150 ease-in-out ml-1.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 8h10M9 4l4 4-4 4" />
                  </svg>
                </span>
              </a>
            </li>
          </ul>

          <MobileMenu t={t} locale={locale} />

        </div>
      </div>
    </header>
  )
}
