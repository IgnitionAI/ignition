import Image from 'next/image'
import Particles from './particles'
import CopyButton from './ui/copy-button'
import Illustration from '@/public/images/glow-bottom.svg'
import type { hero as HeroMessages } from '@/messages/en/hero'

const INSTALL_COMMAND =
  'npm install @ignitionai/core @ignitionai/backend-tfjs @ignitionai/environments'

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

export default function Hero({ t }: { t: typeof HeroMessages }) {
  return (
    <section>
      <div className="relative max-w-6xl mx-auto px-4 sm:px-6">

        {/* Particles animation */}
        <Particles className="absolute inset-0 -z-10" />

        {/* Illustration */}
        <div className="absolute inset-0 -z-10 -mx-28 rounded-b-[3rem] pointer-events-none overflow-hidden" aria-hidden="true">
          <div className="absolute left-1/2 -translate-x-1/2 bottom-0 -z-10">
            <Image src={Illustration} className="max-w-none" width={2146} priority alt={t.illustrationAlt} />
          </div>
        </div>

        <div className="pt-28 pb-10 md:pt-40 md:pb-14">

          {/* Hero content */}
          <div className="max-w-4xl mx-auto text-center">
            <div className="max-w-3xl mx-auto">
              <div className="mb-6" data-aos="fade-down">
                <div className="inline-flex max-w-full relative before:absolute before:inset-0 before:bg-indigo-500 before:blur-md">
                  <a className="btn-sm max-w-full whitespace-normal sm:whitespace-nowrap text-center py-1 sm:py-0.5 px-3.5 text-slate-300 hover:text-white transition duration-150 ease-in-out group [background:linear-gradient(var(--color-indigo-500),var(--color-indigo-500))_padding-box,linear-gradient(var(--color-indigo-500),var(--color-indigo-200)_75%,transparent_100%)_border-box] relative before:absolute before:inset-0 before:bg-slate-800/50 before:rounded-full before:pointer-events-none shadow-sm" href="https://github.com/IgnitionAI/ignition">
                    <span className="relative inline-flex items-center justify-center gap-1.5">
                      <span>{t.badge}</span>
                      <ArrowRightIcon className="w-3.5 h-3.5 shrink-0 text-indigo-300 group-hover:translate-x-0.5 transition-transform duration-150 ease-in-out" />
                    </span>
                  </a>
                </div>
              </div>
              <h1 className="h1 bg-clip-text text-transparent bg-linear-to-r from-slate-200/60 via-slate-200 to-slate-200/60 pb-4" data-aos="fade-down">
                {t.title}
              </h1>
              <p className="text-lg text-slate-300 mb-6" data-aos="fade-down" data-aos-delay="200">
                {t.subtitleBefore}<code className="text-indigo-400 font-mono">{t.trainCode}</code>{t.subtitleAfter}
              </p>
              <div className="max-w-xs mx-auto sm:max-w-none sm:inline-flex sm:justify-center space-y-3 sm:space-y-0 sm:space-x-4" data-aos="fade-down" data-aos-delay="400">
                <div>
                  <a className="btn text-slate-900 bg-linear-to-r from-white/80 via-white to-white/80 hover:bg-white w-full transition duration-150 ease-in-out group" href="#skills">
                    <span>{t.getStarted}</span>
                    <ArrowRightIcon className="w-3.5 h-3.5 text-indigo-600 group-hover:translate-x-0.5 transition-transform duration-150 ease-in-out ml-1.5" />
                  </a>
                </div>
                <div>
                  <a className="btn text-slate-200 hover:text-white bg-slate-900/25 hover:bg-slate-900/30 w-full transition duration-150 ease-in-out" href="#quickstart">
                    <span>{t.quickStart}</span>
                  </a>
                </div>
              </div>
            </div>

            {/* Install command */}
            <div className="mt-8 sm:mt-10 flex flex-col items-center" data-aos="fade-down" data-aos-delay="600">
              <div className="w-full sm:w-fit max-w-full mx-auto flex items-center gap-2 bg-slate-950/75 border border-slate-800/90 backdrop-blur-sm rounded-xl pl-4 pr-2 py-2 font-mono text-xs sm:text-sm text-slate-100 shadow-sm shadow-black/30">
                <span className="text-indigo-400 select-none shrink-0" aria-hidden="true">$</span>
                <code className="flex-1 min-w-0 overflow-x-auto whitespace-nowrap text-left py-0.5">
                  {INSTALL_COMMAND}
                </code>
                <CopyButton
                  text={INSTALL_COMMAND}
                  label={t.copyCommand}
                  copiedLabel={t.copiedCommand}
                />
              </div>

              <a
                href="#skills"
                className="mt-3.5 inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 max-w-full rounded-full bg-slate-950/75 hover:bg-slate-900/90 border border-slate-800/80 hover:border-indigo-500/50 backdrop-blur-sm px-4 py-1.5 text-xs sm:text-sm text-slate-200 hover:text-white shadow-sm shadow-black/20 transition-colors duration-150 ease-in-out group"
              >
                <span className="text-slate-300">{t.skillsHint}</span>
                <code className="font-mono text-xs sm:text-sm text-indigo-200 group-hover:text-indigo-100">
                  {t.skillsLink}
                </code>
                <ArrowRightIcon className="w-3.5 h-3.5 shrink-0 text-indigo-300 group-hover:translate-x-0.5 transition-transform duration-150 ease-in-out" />
              </a>
            </div>

          </div>

        </div>
      </div>
    </section>
  )
}
