'use client'

import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import Link from 'next/link'
import CopyButton from './ui/copy-button'
import type { skills as SkillsMessages } from '@/messages/en/skills'
import type { Locale } from '@/lib/locales'

const GITHUB_SKILLS_BASE = 'https://github.com/IgnitionAI/ignition/blob/main/skills'

function ArrowRightIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3.5 8h9m0 0L8.75 4.25M12.5 8l-3.75 3.75"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ExternalArrowIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 11L11 5M11 5H6.5M11 5v4.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function PlayIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M4.5 3.1a.6.6 0 0 1 .9-.52l8.2 4.9a.6.6 0 0 1 0 1.04l-8.2 4.9a.6.6 0 0 1-.9-.52V3.1Z" />
    </svg>
  )
}

function PauseIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="3.5" y="2.5" width="3.2" height="11" rx="0.8" />
      <rect x="9.3" y="2.5" width="3.2" height="11" rx="0.8" />
    </svg>
  )
}

export default function AgentSkills({
  t,
  locale,
}: {
  t: typeof SkillsMessages
  locale: Locale
}) {
  const [activeInstallId, setActiveInstallId] = useState<string>(t.installModes[0]?.id ?? 'npx')
  const [activeStageId, setActiveStageId] = useState<string>('all')
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const videoRef = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (prefersReduced) {
      video.pause()
      setIsPlaying(false)
      return
    }
    const playPromise = video.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        setIsPlaying(false)
      })
    }
  }, [])

  const handleTogglePlayback = () => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          setIsPlaying(false)
        })
      }
    } else {
      video.pause()
    }
  }

  const activeInstall =
    t.installModes.find((mode) => mode.id === activeInstallId) ?? t.installModes[0]

  const skillsById = useMemo(() => {
    const map = new Map<string, (typeof t.items)[number]>()
    for (const item of t.items) {
      map.set(item.id, item)
    }
    return map
  }, [t.items])

  const visibleStages =
    activeStageId === 'all'
      ? t.stages
      : t.stages.filter((stage) => stage.id === activeStageId)

  const handleInstallTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = t.installModes.length
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % count
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + count) % count
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = count - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    setActiveInstallId(t.installModes[nextIndex].id)
    tabRefs.current[nextIndex]?.focus()
  }

  return (
    <section id="skills" className="relative">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div className="pt-10 pb-14 md:pt-14 md:pb-20 border-t border-slate-800">

          {/* Section header */}
          <div className="max-w-3xl mx-auto text-center pb-8 md:pb-10">
            <div className="inline-flex font-medium bg-clip-text text-transparent bg-linear-to-r from-indigo-500 to-indigo-200 pb-3">
              {t.eyebrow}
            </div>
            <h2 className="h2 bg-clip-text text-transparent bg-linear-to-r from-slate-200/60 via-slate-200 to-slate-200/60 pb-4">
              {t.title}
            </h2>
            <p className="text-lg text-slate-400">
              {t.description}
            </p>
          </div>

          {/* Cohesive spotlight: 3D motion design showcase + 3-mode install terminal */}
          <div className="max-w-4xl mx-auto mb-12">
            {/* Studio-framed 16:9 motion video */}
            <figure>
              <div className="rounded-xl bg-slate-950 border border-slate-800 overflow-hidden shadow-lg shadow-indigo-950/30">
                {/* Top studio frame bar */}
                <div className="flex items-center justify-between gap-3 px-3.5 sm:px-4 py-2.5 bg-slate-900/90 border-b border-slate-800">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex items-center gap-1.5 shrink-0" aria-hidden="true">
                      <span className="w-2.5 h-2.5 rounded-full bg-red-500/60" />
                      <span className="w-2.5 h-2.5 rounded-full bg-yellow-500/60" />
                      <span className="w-2.5 h-2.5 rounded-full bg-green-500/60" />
                    </div>
                    <span className="ml-1 text-xs sm:text-sm font-medium text-slate-200 truncate">
                      {t.showcaseTitle}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-pressed={isPlaying}
                    aria-label={isPlaying ? t.showcasePauseAria : t.showcasePlayAria}
                    onClick={handleTogglePlayback}
                    className="inline-flex items-center gap-1.5 shrink-0 px-2.5 py-1 rounded-md text-xs font-medium text-slate-200 hover:text-white bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/80 transition-colors duration-150 ease-in-out cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
                  >
                    {isPlaying ? (
                      <>
                        <PauseIcon className="w-3.5 h-3.5 text-indigo-300" />
                        <span className="hidden sm:inline">{t.showcasePause}</span>
                      </>
                    ) : (
                      <>
                        <PlayIcon className="w-3.5 h-3.5 text-indigo-300" />
                        <span className="hidden sm:inline">{t.showcasePlay}</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Video viewport */}
                <div className="relative aspect-video bg-slate-950">
                  <video
                    ref={videoRef}
                    src="/videos/ignition-skills-showcase.mp4"
                    poster="/images/skills-showcase-poster.png"
                    muted
                    loop
                    playsInline
                    preload="metadata"
                    aria-label={t.showcaseTitle}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    className="block w-full h-full object-cover"
                  />
                </div>
              </div>

              <figcaption className="mt-3 text-center text-xs sm:text-sm text-slate-400 leading-relaxed max-w-3xl mx-auto">
                {t.showcaseCaptionBefore}
                {t.showcaseCaptionSkills.map((skillId, idx) => (
                  <Fragment key={skillId}>
                    {idx > 0 ? ', ' : null}
                    <code className="font-mono text-indigo-300">{skillId}</code>
                  </Fragment>
                ))}
                {t.showcaseCaptionAfter}
              </figcaption>
            </figure>

            {/* 3-mode interactive install terminal paired tightly below the video */}
            <div className="mt-6">
              <div className="relative bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden shadow-sm shadow-black/20">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-800 bg-slate-900/90">
                  <div
                    role="tablist"
                    aria-label={t.installTabsAria}
                    className="flex items-center gap-1 overflow-x-auto no-scrollbar"
                  >
                    {t.installModes.map((mode, index) => {
                      const isActive = mode.id === activeInstall.id
                      return (
                        <button
                          key={mode.id}
                          ref={(el) => {
                            tabRefs.current[index] = el
                          }}
                          id={`skills-install-tab-${mode.id}`}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          aria-controls={`skills-install-panel-${mode.id}`}
                          tabIndex={isActive ? 0 : -1}
                          onClick={() => setActiveInstallId(mode.id)}
                          onKeyDown={(e) => handleInstallTabKeyDown(e, index)}
                          className={`px-2.5 py-1 rounded-md text-xs font-mono whitespace-nowrap transition-colors duration-150 ease-in-out cursor-pointer border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 ${
                            isActive
                              ? 'bg-slate-800 text-white border-slate-700/80 shadow-xs'
                              : 'text-slate-400 hover:text-slate-200 border-transparent hover:bg-slate-800/40'
                          }`}
                        >
                          {mode.label}
                        </button>
                      )
                    })}
                  </div>
                  <CopyButton
                    text={activeInstall.command}
                    label={t.copy}
                    copiedLabel={t.copied}
                  />
                </div>

                <div
                  id={`skills-install-panel-${activeInstall.id}`}
                  role="tabpanel"
                  aria-labelledby={`skills-install-tab-${activeInstall.id}`}
                  className="px-4 sm:px-5 py-4 font-mono text-xs sm:text-sm text-slate-100 overflow-x-auto"
                >
                  <div className="flex items-center gap-2.5 whitespace-nowrap">
                    <span
                      className={`select-none shrink-0 text-xs font-semibold ${
                        activeInstall.prefix === 'URL'
                          ? 'px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                          : 'text-indigo-400 text-sm'
                      }`}
                      aria-hidden="true"
                    >
                      {activeInstall.prefix}
                    </span>
                    <code>{activeInstall.command}</code>
                  </div>
                </div>
              </div>

              <div className="mt-3 text-center space-y-1">
                <p className="text-xs sm:text-sm text-slate-300">
                  {activeInstall.hint}
                </p>
                <p className="text-xs text-slate-400">
                  {t.worksWith}
                </p>
              </div>
            </div>
          </div>

          {/* Workflow stage filter pills */}
          <div
            className="flex flex-wrap items-center justify-center gap-2 mb-8"
            role="group"
            aria-label={t.filterAria}
          >
            <button
              type="button"
              aria-pressed={activeStageId === 'all'}
              onClick={() => setActiveStageId('all')}
              className={`px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-medium border transition-colors duration-150 ease-in-out cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 ${
                activeStageId === 'all'
                  ? 'bg-indigo-500/20 text-indigo-200 border-indigo-400/60'
                  : 'bg-slate-900/50 text-slate-300 border-slate-800 hover:border-slate-600 hover:text-white'
              }`}
            >
              {t.filterAll}
            </button>
            {t.stages.map((stage) => {
              const isActive = activeStageId === stage.id
              return (
                <button
                  key={stage.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setActiveStageId(stage.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-medium border transition-colors duration-150 ease-in-out cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 ${
                    isActive
                      ? 'bg-indigo-500/20 text-indigo-200 border-indigo-400/60'
                      : 'bg-slate-900/50 text-slate-300 border-slate-800 hover:border-slate-600 hover:text-white'
                  }`}
                >
                  <span className="font-mono text-xs text-indigo-300">{stage.number}</span>
                  <span>{stage.label}</span>
                </button>
              )
            })}
          </div>

          {/* 3-stage workflow columns */}
          <div
            data-aos="fade-up"
            className={
              visibleStages.length === 1
                ? 'max-w-3xl mx-auto'
                : 'grid lg:grid-cols-3 gap-6'
            }
          >
            {visibleStages.map((stage) => (
              <div
                key={stage.id}
                className="flex flex-col rounded-2xl bg-slate-900/40 border border-slate-800 overflow-hidden"
              >
                {/* Stage header */}
                <div className="px-5 py-4 border-b border-slate-800/80 bg-slate-900/70">
                  <div className="flex items-baseline justify-between gap-2 mb-1">
                    <h3 className="text-base font-semibold text-slate-100">
                      {stage.label}
                    </h3>
                    <span className="font-mono text-xs font-medium text-indigo-300 tabular-nums">
                      {stage.number}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                    {stage.summary}
                  </p>
                </div>

                {/* Stacked skill rows */}
                <ul className="divide-y divide-slate-800/80 flex-1">
                  {stage.skillIds.map((skillId) => {
                    const skill = skillsById.get(skillId)
                    if (!skill) return null
                    return (
                      <li key={skill.id}>
                        <a
                          href={`${GITHUB_SKILLS_BASE}/${skill.id}/SKILL.md`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group block px-5 py-4 hover:bg-slate-800/50 transition-colors duration-150 ease-in-out focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-400"
                        >
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="text-xs font-mono text-indigo-300 group-hover:text-indigo-200 truncate">
                              {skill.id}
                            </span>
                            <ExternalArrowIcon className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all duration-150 ease-in-out shrink-0" />
                          </div>
                          <div className="text-sm font-semibold text-slate-200 group-hover:text-white mb-1 transition-colors duration-150 ease-in-out">
                            {skill.label}
                          </div>
                          <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                            {skill.summary}
                          </p>
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>

          {/* Footer links */}
          <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
            <Link
              href={`/${locale}/docs/skills`}
              className="btn-sm text-slate-900 bg-linear-to-r from-white/80 via-white to-white/80 hover:bg-white transition duration-150 ease-in-out group"
            >
              <span>{t.readGuide}</span>
              <ArrowRightIcon className="w-3.5 h-3.5 text-indigo-600 group-hover:translate-x-0.5 transition-transform duration-150 ease-in-out ml-1.5" />
            </Link>
            <a
              href="/llms.txt"
              className="btn-sm text-slate-200 hover:text-white bg-slate-900/50 hover:bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition duration-150 ease-in-out font-mono"
            >
              {t.llmsTxt}
            </a>
            <a
              href="https://github.com/IgnitionAI/ignition/tree/main/skills"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm font-medium text-indigo-300 hover:text-indigo-200 transition duration-150 ease-in-out group"
            >
              <span>{t.githubFolder}</span>
              <ExternalArrowIcon className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform duration-150 ease-in-out" />
            </a>
          </div>

        </div>
      </div>
    </section>
  )
}
