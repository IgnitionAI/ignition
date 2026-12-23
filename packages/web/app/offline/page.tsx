'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

type Locale = 'en' | 'fr'

function detectLocale(): Locale {
  if (typeof document === 'undefined') return 'en'
  const cookieMatch = document.cookie.match(/(?:^|;\s*)locale=(fr|en)(?:;|$)/)
  if (cookieMatch) return cookieMatch[1] as Locale
  return navigator.language.toLowerCase().startsWith('fr') ? 'fr' : 'en'
}

export default function OfflinePage() {
  const [locale, setLocale] = useState<Locale>('en')
  const [isOnline, setIsOnline] = useState(false)

  useEffect(() => {
    setLocale(detectLocale())
    setIsOnline(navigator.onLine)

    const onOnline = () => setIsOnline(true)
    const onOffline = () => setIsOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  const fr = locale === 'fr'

  return (
    <main className="min-h-screen bg-slate-900 text-slate-100 flex items-center justify-center px-4 sm:px-6 pt-[calc(2rem+env(safe-area-inset-top))] pb-[calc(2rem+env(safe-area-inset-bottom))]">
      <div className="max-w-md w-full rounded-2xl bg-slate-950/75 border border-slate-800 p-6 sm:p-8 text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/icons/icon-192.png"
          alt="IgnitionAI"
          width={64}
          height={64}
          className="mx-auto mb-5 w-16 h-16 rounded-2xl border border-slate-800"
        />

        <div
          role="status"
          aria-live="polite"
          className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium border mb-4 ${
            isOnline
              ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200'
              : 'bg-amber-500/15 border-amber-400/40 text-amber-200'
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full ${isOnline ? 'bg-emerald-400' : 'bg-amber-400'}`}
            aria-hidden="true"
          />
          <span>
            {isOnline
              ? fr
                ? 'Connexion rétablie'
                : 'Connection restored'
              : fr
                ? 'Hors ligne'
                : 'Offline'}
          </span>
        </div>

        <h1 className="text-2xl font-semibold text-white mb-2">
          {isOnline
            ? fr
              ? 'Vous êtes de nouveau en ligne'
              : "You're back online"
            : fr
              ? 'Vous êtes hors ligne'
              : "You're offline"}
        </h1>
        <p className="text-sm text-slate-300 leading-relaxed mb-6">
          {isOnline
            ? fr
              ? 'La connexion internet est revenue. Rechargez la page pour reprendre.'
              : 'Internet access is back. Reload this page to continue.'
            : fr
              ? 'Aucune connexion détectée. Les pages déjà visitées et les démos JEPA / RL mises en cache restent accessibles.'
              : 'No connection detected. Previously opened pages and cached JEPA / RL demos stay available while offline.'}
        </p>

        <div className="flex flex-col sm:flex-row gap-3 justify-center mb-6">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className={`btn min-h-11 px-5 text-white cursor-pointer ${
              isOnline
                ? 'bg-emerald-600 hover:bg-emerald-500'
                : 'bg-indigo-600 hover:bg-indigo-500'
            }`}
          >
            {isOnline
              ? fr
                ? 'Recharger maintenant'
                : 'Reload now'
              : fr
                ? 'Réessayer la connexion'
                : 'Retry connection'}
          </button>
          <Link
            href={`/${locale}`}
            className="btn min-h-11 px-5 bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700"
          >
            {fr ? 'Accueil' : 'Home'}
          </Link>
        </div>

        <div className="pt-5 border-t border-slate-800 text-left space-y-2.5">
          <p className="text-xs font-mono uppercase tracking-wider text-slate-400">
            {fr ? 'Raccourcis en cache' : 'Cached shortcuts'}
          </p>
          <div className="grid grid-cols-1 gap-2">
            <a
              href="/demos/drone-jepa/"
              className="min-h-11 flex items-center justify-between px-3.5 py-2.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-indigo-500/50 text-sm text-slate-200 transition-colors"
            >
              <span>Drone 3D — Ignition JEPA</span>
              <span className="text-xs font-mono text-emerald-300">24.6 KB</span>
            </a>
            <a
              href="/demos/autonomous-city/"
              className="min-h-11 flex items-center justify-between px-3.5 py-2.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-indigo-500/50 text-sm text-slate-200 transition-colors"
            >
              <span>Ignition City — JEPA</span>
              <span className="text-xs font-mono text-emerald-300">26.0 KB</span>
            </a>
            <Link
              href={`/${locale}/docs/skills`}
              className="min-h-11 flex items-center justify-between px-3.5 py-2.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-indigo-500/50 text-sm text-slate-200 transition-colors"
            >
              <span>{fr ? 'Documentation Skills Agents IA' : 'AI Agent Skills Docs'}</span>
              <span className="text-xs font-mono text-indigo-300">10 skills</span>
            </Link>
          </div>
        </div>
      </div>
    </main>
  )
}
