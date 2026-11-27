import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { formatClock } from '@/lib/format'
import { cn } from '@/lib/utils'

export interface LogViewLine {
  time: string
  text: ReactNode
  level?: 'error' | 'warn' | 'info' | 'debug' | null
}

/**
 * A log: dark in both themes, monospaced, one line per entry with its local
 * time. Scrollable when long (and then reachable with the keyboard).
 */
export function LogView({
  lines,
  label,
  empty,
  className,
  live = false,
  scroll = false,
}: {
  lines: LogViewLine[]
  label: string
  empty?: ReactNode
  className?: string
  /** New lines are announced (a running job). */
  live?: boolean
  /** Long logs scroll inside a fixed height. */
  scroll?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div
      // A running job's log is announced; a long log scrolls and is reachable by keyboard.
      role={live ? 'log' : scroll ? 'region' : undefined}
      aria-label={live || scroll ? label : undefined}
      tabIndex={scroll ? 0 : undefined}
      className={cn(
        'rounded-[12px] bg-[#101415] px-4 py-3 font-mono text-[12px] leading-5 text-[#d6dcdd] md:leading-[21px]',
        scroll && 'max-h-[300px] overflow-auto',
        className,
      )}
    >
      {lines.length === 0 ? (
        <p className="text-[#9ba5a8]">{empty ?? t('Nothing in the log yet')}</p>
      ) : (
        lines.map((line, index) => (
          <p
            // Log lines are positional and only ever appended.
            key={index}
            className={cn(
              'break-words whitespace-pre-wrap',
              line.level === 'error' && 'text-[#f39a90]',
              line.level === 'warn' && 'text-[#f0b562]',
            )}
          >
            <time dateTime={line.time} className="mr-2 text-[#9ba5a8] tabular-nums">
              {formatClock(line.time)}
            </time>
            {line.text}
          </p>
        ))
      )}
    </div>
  )
}
