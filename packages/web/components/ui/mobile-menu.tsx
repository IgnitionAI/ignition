'use client'

import { useState, useRef, useEffect } from 'react'
import Link from 'next/link'

import LanguageSwitcher from './language-switcher'
import type { nav as NavMessages } from '@/messages/en/nav'
import type { Locale } from '@/lib/locales'

export default function MobileMenu({ t, locale }: { t: typeof NavMessages; locale: Locale }) {
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false)

  const trigger = useRef<HTMLButtonElement>(null)
  const mobileNav = useRef<HTMLDivElement>(null)

  // close the mobile menu on click outside
  useEffect(() => {
    const clickHandler = ({ target }: { target: EventTarget | null }): void => {
      if (!mobileNav.current || !trigger.current) return;
      if (!mobileNavOpen || mobileNav.current.contains(target as Node) || trigger.current.contains(target as Node)) return;
      setMobileNavOpen(false)
    };
    document.addEventListener('click', clickHandler)
    return () => document.removeEventListener('click', clickHandler)
  })

  // close the mobile menu if the esc key is pressed
  useEffect(() => {
    const keyHandler = ({ keyCode }: { keyCode: number }): void => {
      if (!mobileNavOpen || keyCode !== 27) return;
      setMobileNavOpen(false)
    };
    document.addEventListener('keydown', keyHandler)
    return () => document.removeEventListener('keydown', keyHandler)
  })

  return (
    <div className="md:hidden flex items-center ml-2 sm:ml-4">
      {/* Hamburger button */}
      <button
        ref={trigger}
        type="button"
        className={`group inline-flex w-11 h-11 -mr-1.5 text-slate-300 hover:text-white text-center items-center justify-center transition rounded-lg`}
        aria-controls="mobile-nav"
        aria-expanded={mobileNavOpen}
        onClick={() => setMobileNavOpen(!mobileNavOpen)}
      >
        <span className="sr-only">Menu</span>
        <svg className="w-4 h-4 fill-current pointer-events-none" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">
          <rect 
            className="origin-center transition-all duration-300 ease-[cubic-bezier(.5,.85,.25,1.1)] -translate-y-[5px] group-aria-expanded:rotate-[315deg] group-aria-expanded:translate-y-0"
            y="7" 
            width="16" 
            height="2" 
            rx="1"
          />
          <rect 
            className="origin-center group-aria-expanded:rotate-45 transition-all duration-300 ease-[cubic-bezier(.5,.85,.25,1.8)]"
            y="7" 
            width="16" 
            height="2" 
            rx="1"
          />
          <rect 
            className="origin-center transition-all duration-300 ease-[cubic-bezier(.5,.85,.25,1.1)] translate-y-[5px] group-aria-expanded:rotate-[135deg] group-aria-expanded:translate-y-0"
            y="7" 
            width="16" 
            height="2" 
            rx="1"
          />
        </svg>
      </button>

      {/*Mobile navigation */}
      <nav
        id="mobile-nav"
        ref={mobileNav}
        aria-label={locale === 'fr' ? 'Navigation mobile' : 'Mobile navigation'}
        aria-hidden={!mobileNavOpen}
        className={`absolute top-full z-20 left-0 w-full px-4 sm:px-6 overflow-hidden transition-all duration-300 ease-in-out ${mobileNavOpen ? 'visible' : 'invisible pointer-events-none'}`}
        style={mobileNavOpen ? { maxHeight: mobileNav.current?.scrollHeight, opacity: 1 } : { maxHeight: 0, opacity: 0.8 }}
      >
        <ul className="border border-transparent [background:linear-gradient(var(--color-slate-900),var(--color-slate-900))_padding-box,conic-gradient(var(--color-slate-400),var(--color-slate-700)_25%,var(--color-slate-700)_75%,var(--color-slate-400)_100%)_border-box] rounded-lg px-4 py-2">
          <li>
            <Link className="flex font-medium text-sm text-slate-300 hover:text-white py-2.5" href={`/${locale}#skills`} onClick={() => setMobileNavOpen(false)}>{t.skills}</Link>
          </li>
          <li>
            <Link className="flex font-medium text-sm text-slate-300 hover:text-white py-2.5" href={`/${locale}#quickstart`} onClick={() => setMobileNavOpen(false)}>{t.quickstart}</Link>
          </li>
          <li>
            <Link className="flex font-medium text-sm text-slate-300 hover:text-white py-2.5" href={`/${locale}#features`} onClick={() => setMobileNavOpen(false)}>{t.features}</Link>
          </li>
          <li>
            <Link className="flex font-medium text-sm text-slate-300 hover:text-white py-2.5" href={`/${locale}#demos`} onClick={() => setMobileNavOpen(false)}>{t.demos}</Link>
          </li>
          <li>
            <Link className="flex font-medium text-sm text-slate-300 hover:text-white py-2.5" href={`/${locale}/docs`} onClick={() => setMobileNavOpen(false)}>{t.docs}</Link>
          </li>
          <li>
            <Link className="flex font-medium text-sm text-slate-300 hover:text-white py-2.5" href={`/${locale}/blog`} onClick={() => setMobileNavOpen(false)}>{t.blog}</Link>
          </li>
          <li>
            <a className="flex font-medium text-sm text-slate-300 hover:text-white py-2.5" href="https://github.com/IgnitionAI/ignition" target="_blank" rel="noopener noreferrer" onClick={() => setMobileNavOpen(false)}>GitHub</a>
          </li>
          <li
            className="mt-1.5 pt-2.5 pb-1 border-t border-slate-800"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('a')) setMobileNavOpen(false)
            }}
          >
            <LanguageSwitcher locale={locale} />
          </li>
        </ul>
      </nav>
    </div>
  )
}
