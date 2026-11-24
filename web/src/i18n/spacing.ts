/**
 * Spacing between Chinese and Latin text around filled-in values.
 *
 * Chinese typesetting puts a space between Chinese characters and Latin
 * words or numbers, but none between Chinese characters. Whether a value
 * needs one depends on the value: a name may be "Ming Wang" or Chinese. So
 * translations are written with no space beside a placeholder, every
 * filled-in value is marked while it is interpolated, and the marks are
 * replaced here by a space where the characters on the two sides call for
 * one, or by nothing.
 *
 * No imports, so the end-to-end tests use the same rule.
 */

/** Marks the start and the end of a filled-in value (private-use characters). */
export const valueStart = String.fromCharCode(0xe000)
export const valueEnd = String.fromCharCode(0xe001)

/** Wraps a value as the interpolation's escape function. */
export function markValue(value: unknown): string {
  return `${valueStart}${String(value)}${valueEnd}`
}

const chinese =
  /[\p{Script=Han}\p{Script=Bopomofo}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const latin = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}]/u

function kind(char: string | undefined): 'chinese' | 'latin' | 'other' {
  if (char === undefined) return 'other'
  if (chinese.test(char)) return 'chinese'
  if (latin.test(char)) return 'latin'
  return 'other'
}

/** Whether a space belongs between these two characters. */
function wantsSpace(before: string | undefined, after: string | undefined): boolean {
  const a = kind(before)
  const b = kind(after)
  return (a === 'chinese' && b === 'latin') || (a === 'latin' && b === 'chinese')
}

/** Languages written without spaces between words, which get spaces only beside Latin text. */
export function spacesBesideLatin(language: string): boolean {
  return /^(zh|ja)\b/i.test(language)
}

/**
 * Removes the value marks. In Chinese (`spaced`), a mark becomes a space when
 * the value meets Chinese text on one side and a Latin word or number on the
 * other, unless a space is already there.
 */
export function resolveValueMarks(text: string, spaced: boolean): string {
  if (!text.includes(valueStart) && !text.includes(valueEnd)) return text
  if (!spaced) return text.replaceAll(valueStart, '').replaceAll(valueEnd, '')
  const chars = Array.from(text)
  const visible = (index: number, step: 1 | -1): string | undefined => {
    for (let i = index; i >= 0 && i < chars.length; i += step) {
      const char = chars[i]
      if (char !== valueStart && char !== valueEnd) return char
    }
    return undefined
  }
  let out = ''
  chars.forEach((char, index) => {
    if (char !== valueStart && char !== valueEnd) {
      out += char
      return
    }
    const before = out.at(-1)
    const after = visible(index + 1, 1)
    if (before !== ' ' && after !== ' ' && wantsSpace(before, after)) out += ' '
  })
  return out
}

/** Fills `{placeholders}` from `values` with the same spacing as the website. */
export function fillPlaceholders(
  text: string,
  values: Record<string, string | number>,
  language: string,
): string {
  const marked = text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in values ? markValue(values[name]) : whole,
  )
  return resolveValueMarks(marked, spacesBesideLatin(language))
}

/** A piece of a filled-in text: plain text, or one value kept apart so it can be styled. */
export type Segment = { text: string } | { name: string; value: string }

/**
 * Like fillPlaceholders, but keeps each filled-in value as its own segment
 * (a path in the monospaced face), with the same spacing around it.
 */
export function fillSegments(
  text: string,
  values: Record<string, string>,
  language: string,
): Segment[] {
  const spaced = spacesBesideLatin(language)
  const parts = text.split(/\{(\w+)\}/g)
  const out: Segment[] = []
  const lastChar = (): string | undefined => {
    const last = out.at(-1)
    if (!last) return undefined
    const value = 'text' in last ? last.text : last.value
    return Array.from(value).at(-1)
  }
  const pushText = (piece: string) => {
    if (!piece) return
    const last = out.at(-1)
    if (last && 'text' in last) last.text += piece
    else out.push({ text: piece })
  }
  parts.forEach((part, index) => {
    if (index % 2 === 0) {
      const previous = out.at(-1)
      if (spaced && previous && 'value' in previous && part) {
        const before = lastChar()
        const after = Array.from(part)[0]
        if (before !== ' ' && after !== ' ' && wantsSpace(before, after)) pushText(' ')
      }
      pushText(part)
      return
    }
    const value = values[part]
    if (value === undefined) {
      pushText(`{${part}}`)
      return
    }
    if (spaced) {
      const before = lastChar()
      const first = Array.from(value)[0]
      if (before !== ' ' && first !== ' ' && wantsSpace(before, first)) pushText(' ')
    }
    out.push({ name: part, value })
  })
  return out
}
