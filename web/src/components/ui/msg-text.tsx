import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import type { Msg } from '@/api/types'
import { currentLanguage } from '@/i18n'
import { fillSegments } from '@/i18n/spacing'
import { formatArgs, machineArgs } from '@/lib/format'
import { cn } from '@/lib/utils'

/**
 * A message from the manager in the viewer's language: its English key
 * looked up in the translation file (src/api/messages.ts lists them), with
 * the values formatted by name. The only function that translates a computed
 * key. With `template`, the translation comes back with its placeholders.
 */
export function serverText(t: TFunction, message: Msg, { template = false } = {}): string {
  if (template) return t(message.key, { skipInterpolation: true })
  return t(message.key, formatArgs(message.args))
}

/** A manager message, with machine strings (paths, file names, checksums) in the monospaced face. */
export function MsgText({ msg, className }: { msg: Msg; className?: string }) {
  const { t } = useTranslation()
  const segments = fillSegments(
    serverText(t, msg, { template: true }),
    formatArgs(msg.args),
    currentLanguage(),
  )
  return (
    <span className={className}>
      {segments.map((segment, index) =>
        'text' in segment ? (
          segment.text
        ) : (
          <span
            // Segments are positional.
            key={index}
            className={cn(machineArgs.has(segment.name) && 'mono break-all')}
          >
            {segment.value}
          </span>
        ),
      )}
    </span>
  )
}
