import { useTranslation } from 'react-i18next'

import type { JobStep } from '@/api/types'
import { CheckIcon, CloseIcon } from '@/components/icons/icons'
import { MsgText } from '@/components/ui/msg-text'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'

/**
 * A job's steps in order: done steps are ticked with their details, the
 * running one is bold with its progress, a failed one is crossed out in the
 * error colour, later ones are muted.
 */
export function JobSteps({
  steps,
  label,
  className,
}: {
  steps: JobStep[]
  label: string
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <ol
      aria-label={label}
      className={cn(
        'm-0 flex list-none flex-col rounded-2xl border border-border bg-card px-0 py-2',
        className,
      )}
    >
      {steps.map((step, index) => {
        const done = step.status === 'done'
        const running = step.status === 'running'
        const failed = step.status === 'failed'
        const waiting = !done && !running && !failed
        return (
          <li
            // Steps are positional.
            key={index}
            aria-current={running ? 'step' : undefined}
            className="flex gap-3.5 px-5 py-3.5 md:px-[22px]"
          >
            <span
              className={cn(
                'grid size-7 flex-none place-items-center rounded-full text-[13px] font-bold',
                done && 'bg-primary-soft text-primary-soft-foreground',
                running && 'bg-primary text-primary-foreground',
                failed && 'bg-st-err-bg text-st-err',
                waiting && 'bg-muted text-muted-foreground',
              )}
            >
              {done ? (
                <CheckIcon size={16} strokeWidth={2.4} />
              ) : failed ? (
                <CloseIcon size={16} strokeWidth={2.4} />
              ) : (
                <span aria-hidden="true" className="tabular-nums">
                  {index + 1}
                </span>
              )}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1 pt-[3px]">
              <p
                className={cn(
                  'text-sm',
                  (running || failed) && 'font-semibold',
                  waiting && 'text-muted-foreground',
                )}
              >
                <MsgText msg={step.label} />
                <span className="sr-only">
                  {' '}
                  {done
                    ? t('(done)')
                    : running
                      ? t('(in progress)')
                      : failed
                        ? t('(failed)')
                        : step.status === 'skipped'
                          ? t('(skipped)')
                          : t('(not started)')}
                </span>
              </p>
              {step.detail ? (
                <p className="text-cap text-muted-foreground tabular-nums">
                  <MsgText msg={step.detail} />
                </p>
              ) : null}
              {running && step.progress ? (
                <>
                  {step.progress.detail ? (
                    <p className="text-cap text-muted-foreground tabular-nums">
                      <MsgText msg={step.progress.detail} />
                    </p>
                  ) : null}
                  {step.progress.percent !== null ? (
                    <Progress value={step.progress.percent} className="mt-1 max-w-[260px]" />
                  ) : null}
                </>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
