import i18n, { currentLanguage, type Language } from '@/i18n'

/**
 * Locale-aware formatting. Numbers always use tabular figures in the UI (the
 * `tabular-nums` class); these helpers only produce the text.
 */

function lang(language?: Language): Language {
  return language ?? currentLanguage()
}

export function formatNumber(value: number, language?: Language): string {
  return new Intl.NumberFormat(lang(language)).format(value)
}

const byteUnits = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

/** Decimal units, three significant digits: 486 MB, 2.1 MB, 2.54 TB. */
export function formatBytes(bytes: number, language?: Language): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < byteUnits.length - 1) {
    value /= 1000
    unit += 1
  }
  const digits = new Intl.NumberFormat(lang(language), {
    maximumSignificantDigits: unit === 0 ? 21 : 3,
  }).format(value)
  return `${digits} ${byteUnits[unit] ?? 'B'}`
}

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value)
}

/** Day and month (Nov 20); the year only when it is not this year. */
export function formatDay(
  value: Date | string | number,
  language?: Language,
  now: Date = new Date(),
): string {
  const date = toDate(value)
  const l = lang(language)
  const sameYear = date.getFullYear() === now.getFullYear()
  return new Intl.DateTimeFormat(l, {
    year: sameYear ? undefined : 'numeric',
    month: l.startsWith('zh') ? 'long' : 'short',
    day: 'numeric',
  }).format(date)
}

/** 10:25 (24-hour clock in both languages, as in the designs). */
export function formatTime(value: Date | string | number, language?: Language): string {
  return new Intl.DateTimeFormat(lang(language), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(toDate(value))
}

/** 10:25:06, for log lines. */
export function formatClock(value: Date | string | number, language?: Language): string {
  return new Intl.DateTimeFormat(lang(language), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(toDate(value))
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** When something happened: today 10:21, yesterday 21:15, then the date and time. */
export function formatWhen(
  value: Date | string | number,
  language?: Language,
  now: Date = new Date(),
): string {
  const date = toDate(value)
  const l = lang(language)
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  const t = i18n.getFixedT(l)
  if (days === 0) return t('Today {time}', { time: formatTime(date, l) })
  if (days === 1) return t('Yesterday {time}', { time: formatTime(date, l) })
  return t('{day} {time}', { day: formatDay(date, l, now), time: formatTime(date, l) })
}

/** A duration in whole seconds: 38 seconds, 1 min 48 s, 3 h 5 min, 2 days. */
export function formatDuration(seconds: number, language?: Language): string {
  const t = i18n.getFixedT(lang(language))
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return t('{count} seconds', { count: s, defaultValue_one: '{count} second' })
  const minutes = Math.floor(s / 60)
  if (minutes < 60) {
    const rest = s % 60
    return rest
      ? t('{minutes} min {seconds} s', { minutes, seconds: rest })
      : t('{count} minutes', { count: minutes, defaultValue_one: '{count} minute' })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 48) {
    const rest = minutes % 60
    return rest
      ? t('{hours} h {minutes} min', { hours, minutes: rest })
      : t('{count} hours', { count: hours, defaultValue_one: '{count} hour' })
  }
  return t('{count} days', { count: Math.floor(hours / 24) })
}

/** Manager message values, ready for the text: sizes and times by the argument's name. */
export function formatArgs(
  args: Record<string, string | number> | undefined,
  language?: Language,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(args ?? {})) {
    if (typeof value === 'number') {
      // Ports, exit codes and seconds read best without digit grouping.
      out[name] = name.endsWith('Bytes') ? formatBytes(value, language) : String(value)
    } else if (name.endsWith('At') && !Number.isNaN(Date.parse(value))) {
      out[name] = formatTime(value, language)
    } else if (name === 'image') {
      out[name] = shortDigest(value)
    } else {
      out[name] = value
    }
  }
  return out
}

/** Arguments shown in the monospaced face: machine strings. */
export const machineArgs: ReadonlySet<string> = new Set([
  'path',
  'fileName',
  'image',
  'name',
  'sha256',
  'expected',
  'actual',
])

/** An image by digest, shortened as people read it: ghcr.io/…@sha256:4f1c…e07a. */
export function shortDigest(image: string): string {
  return image.replace(/@sha256:([0-9a-f]{4})[0-9a-f]{56}([0-9a-f]{4})$/, '@sha256:$1…$2')
}

/** Sentences put together: a space between them in English, none in Chinese. */
export function joinSentences(
  sentences: (string | null | undefined)[],
  language?: Language,
): string {
  return sentences.filter(Boolean).join(lang(language).startsWith('zh') ? '' : ' ')
}
