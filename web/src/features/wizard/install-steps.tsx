import { useTranslation } from 'react-i18next'

import { CheckIcon } from '@/components/icons/icons'
import { cn } from '@/lib/utils'

/**
 * The install's three steps, numbered (they are a real sequence): a bar each
 * with its name; on phones only the bars and one line saying where you are.
 */
export function InstallSteps({ current }: { current: number }) {
  const { t } = useTranslation()
  const steps = [t('Folders'), t('Network'), t('Confirm')]
  return (
    <div className="flex flex-col gap-2">
      <ol
        aria-label={t('Install steps')}
        className="m-0 grid max-w-[570px] list-none grid-cols-3 gap-2 p-0"
      >
        {steps.map((label, index) => {
          const done = index < current
          const active = index === current
          return (
            <li
              key={label}
              aria-current={active ? 'step' : undefined}
              className="flex min-w-0 flex-col gap-2"
            >
              <span
                aria-hidden="true"
                className={cn('h-1 rounded-full bg-muted-2', (done || active) && 'bg-primary')}
              />
              <span
                className={cn(
                  'flex items-center gap-1.5 text-[13.5px] leading-5 whitespace-nowrap text-muted-foreground max-md:sr-only',
                  done && 'text-foreground',
                  active && 'font-semibold text-foreground',
                )}
              >
                {done ? (
                  <>
                    <CheckIcon size={16} className="text-st-ok" />
                    <span className="sr-only">{t('Done', { context: 'step' })}</span>
                  </>
                ) : (
                  <span className="tabular-nums">{index + 1}</span>
                )}
                {label}
              </span>
            </li>
          )
        })}
      </ol>
      <p aria-hidden="true" className="text-sm font-semibold md:hidden">
        {t('Step {step} of {of}: {name}', { step: current + 1, of: 3, name: steps[current] ?? '' })}
      </p>
    </div>
  )
}
