'use client'

import { useEffect, useState } from 'react'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const DISMISS_KEY = 'ignition-pwa-install-dismissed'

function isIosSafari(): boolean {
  if (typeof window === 'undefined') return false
  const ua = window.navigator.userAgent
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1)
  const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|OPiOS|EdgiOS|Chrome/.test(ua)
  return isIos && isSafari
}

export default function PwaManager({ locale = 'en' }: { locale?: 'en' | 'fr' }) {
  const [isOffline, setIsOffline] = useState(false)
  const [updateWaiting, setUpdateWaiting] = useState<ServiceWorker | null>(null)
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null)
  const [showInstall, setShowInstall] = useState(false)
  const [showIosGuide, setShowIosGuide] = useState(false)

  useEffect(() => {
    setIsOffline(!navigator.onLine)

    const onOnline = () => setIsOffline(false)
    const onOffline = () => setIsOffline(true)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    const dismissed = (() => {
      try {
        return window.localStorage.getItem(DISMISS_KEY) === '1'
      } catch {
        return false
      }
    })()

    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone)

    if (!isStandalone && !dismissed && isIosSafari()) {
      setShowIosGuide(true)
    }

    const onBeforeInstall = (event: Event) => {
      if (isStandalone || dismissed) return
      event.preventDefault()
      setShowIosGuide(false)
      setInstallEvent(event as BeforeInstallPromptEvent)
      setShowInstall(true)
    }

    const onInstalled = () => {
      setShowInstall(false)
      setShowIosGuide(false)
      setInstallEvent(null)
    }

    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onInstalled)

    let refreshing = false
    const onControllerChange = () => {
      if (refreshing) return
      refreshing = true
      window.location.reload()
    }

    const isLocalhost =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    const canRegisterSw =
      'serviceWorker' in navigator &&
      (process.env.NODE_ENV === 'production' || isLocalhost)

    if (canRegisterSw) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          if (registration.waiting) {
            setUpdateWaiting(registration.waiting)
          }
          registration.addEventListener('updatefound', () => {
            const nextWorker = registration.installing
            if (!nextWorker) return
            nextWorker.addEventListener('statechange', () => {
              if (nextWorker.state === 'installed' && navigator.serviceWorker.controller) {
                setUpdateWaiting(nextWorker)
              }
            })
          })
        })
        .catch(() => {
          // Silently ignore SW registration errors in restricted contexts (e.g. private iframes).
        })
    }

    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onInstalled)
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
      }
    }
  }, [])

  const handleInstall = async () => {
    if (!installEvent) return
    await installEvent.prompt()
    const choice = await installEvent.userChoice
    setShowInstall(false)
    setInstallEvent(null)
    if (choice.outcome === 'dismissed') {
      try {
        window.localStorage.setItem(DISMISS_KEY, '1')
      } catch {
        // ignore storage errors
      }
    }
  }

  const handleDismissInstall = () => {
    setShowInstall(false)
    setShowIosGuide(false)
    try {
      window.localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      // ignore storage errors
    }
  }

  const handleReloadUpdate = () => {
    if (!updateWaiting) return
    updateWaiting.postMessage({ type: 'SKIP_WAITING' })
  }

  const fr = locale === 'fr'

  return (
    <>
      {isOffline && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-slate-950/95 border border-amber-500/40 text-amber-200 text-xs sm:text-sm font-medium shadow-lg flex items-center gap-2 max-w-[calc(100vw-2rem)]"
        >
          <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {fr
              ? 'Hors ligne — pages et démos en cache disponibles'
              : 'Offline mode — cached pages & demos available'}
          </span>
        </div>
      )}

      {updateWaiting && !isOffline && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-4 right-4 sm:left-auto sm:right-4 z-50 sm:max-w-sm rounded-xl bg-slate-950/95 border border-indigo-400/50 p-3.5 shadow-lg flex items-center justify-between gap-3"
        >
          <span className="text-xs sm:text-sm text-slate-100">
            {fr ? 'Nouvelle version prête.' : 'New version available.'}
          </span>
          <button
            type="button"
            onClick={handleReloadUpdate}
            className="btn-sm min-h-9 px-3.5 bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
          >
            {fr ? 'Mettre à jour' : 'Reload'}
          </button>
        </div>
      )}

      {showInstall && !updateWaiting && !isOffline && (
        <div
          role="region"
          aria-label={fr ? 'Installer IgnitionAI' : 'Install IgnitionAI'}
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-4 right-4 sm:left-auto sm:right-4 z-50 sm:max-w-sm rounded-xl bg-slate-950/95 border border-slate-700 p-3.5 shadow-lg flex items-center gap-3"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/icons/icon-192.png"
            alt=""
            width={36}
            height={36}
            className="w-9 h-9 rounded-lg shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-white truncate">
              {fr ? 'Installer IgnitionAI' : 'Install IgnitionAI'}
            </div>
            <div className="text-xs text-slate-400 truncate">
              {fr ? 'Accès rapide & mode hors ligne' : 'Fast launch & offline demos'}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleInstall}
              className="btn-sm min-h-9 px-3.5 bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
            >
              {fr ? 'Installer' : 'Install'}
            </button>
            <button
              type="button"
              onClick={handleDismissInstall}
              aria-label={fr ? 'Fermer' : 'Dismiss'}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
        </div>
      )}

      {showIosGuide && !showInstall && !updateWaiting && !isOffline && (
        <div
          role="region"
          aria-label={fr ? 'Installer sur iOS' : 'Install on iOS'}
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-4 right-4 sm:left-auto sm:right-4 z-50 sm:max-w-sm rounded-xl bg-slate-950/95 border border-slate-700 p-3.5 shadow-lg flex items-center gap-3"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/icons/icon-192.png"
            alt=""
            width={36}
            height={36}
            className="w-9 h-9 rounded-lg shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-white">
              {fr ? 'Installer IgnitionAI' : 'Install IgnitionAI'}
            </div>
            <p className="text-xs text-slate-300 flex items-center gap-1 flex-wrap mt-0.5">
              <span>{fr ? 'Touchez Partager' : 'Tap Share'}</span>
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-indigo-300 inline-block shrink-0"
                aria-hidden="true"
              >
                <path d="M12 3v12" />
                <path d="m8 7 4-4 4 4" />
                <path d="M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
              </svg>
              <span>{fr ? "puis Sur l'écran d'accueil" : '→ Add to Home Screen'}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={handleDismissInstall}
            aria-label={fr ? 'Fermer' : 'Dismiss'}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      )}
    </>
  )
}
