import CopyButton from './ui/copy-button'
import type { quickstart as QuickstartMessages } from '@/messages/en/quickstart'

export default function QuickStart({ t }: { t: typeof QuickstartMessages }) {
  const code = `import { IgnitionEnvTFJS } from '@ignitionai/backend-tfjs';
import { CartPoleEnv } from '@ignitionai/environments';

const cartpole = new CartPoleEnv();
const env = new IgnitionEnvTFJS(cartpole);

env.train('dqn');      // Zero config. It just works.
// env.infer();        // Switch to inference after training.
// env.setSpeed(50);   // Turbo training (50x faster).`

  return (
    <section id="quickstart" className="relative">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div className="py-12 md:py-20 border-t border-slate-800">

          {/* Section header */}
          <div className="max-w-3xl mx-auto text-center pb-12 md:pb-16">
            <div className="inline-flex font-medium bg-clip-text text-transparent bg-linear-to-r from-indigo-500 to-indigo-200 pb-3">
              {t.eyebrow}
            </div>
            <h2 className="h2 bg-clip-text text-transparent bg-linear-to-r from-slate-200/60 via-slate-200 to-slate-200/60 pb-4">
              {t.title}
            </h2>
            <p className="text-lg text-slate-400">
              {t.description.before}<code className="text-indigo-400 font-mono">{t.description.code}</code>{t.description.after}
            </p>
          </div>

          {/* Code block */}
          <div className="max-w-3xl mx-auto" data-aos="fade-up">
            <div className="relative bg-slate-900/60 border border-slate-800 rounded-xl overflow-hidden">
              {/* Window controls */}
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-800 bg-slate-900/80">
                <div className="flex items-center gap-1.5 min-w-0">
                  <div className="w-3 h-3 rounded-full bg-red-500/60 shrink-0" aria-hidden="true" />
                  <div className="w-3 h-3 rounded-full bg-yellow-500/60 shrink-0" aria-hidden="true" />
                  <div className="w-3 h-3 rounded-full bg-green-500/60 shrink-0" aria-hidden="true" />
                  <span className="ml-2.5 text-xs text-slate-400 font-mono truncate">cartpole.ts</span>
                </div>
                <CopyButton text={code} label={t.copy} copiedLabel={t.copied} />
              </div>
              {/* Code */}
              <pre className="p-5 sm:p-6 text-xs sm:text-sm font-mono text-slate-200 overflow-x-auto leading-relaxed">
                <code>{code}</code>
              </pre>
            </div>
            <p className="text-center text-sm text-slate-400 mt-4">
              {t.caption}
            </p>
          </div>

        </div>
      </div>
    </section>
  )
}
