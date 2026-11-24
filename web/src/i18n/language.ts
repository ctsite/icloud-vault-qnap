/**
 * Which language the page uses: QTS's own (the `nas_lang` cookie its desktop
 * writes: `TCH` is Traditional Chinese, every other code English), else the
 * browser's preferences (Traditional Chinese or English), else English.
 * Simplified Chinese browsers get English, as on the Vault for iCloud
 * website. public/boot.js makes the same choice before the first paint.
 */
export type Language = 'en' | 'zh-TW'

export const languages: readonly Language[] = ['en', 'zh-TW']

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'zh-TW'
}

/** The value of a cookie in a `document.cookie` string, or null. */
export function readCookie(cookies: string, name: string): string | null {
  for (const part of cookies.split(/;\s*/)) {
    const index = part.indexOf('=')
    if (index > 0 && part.slice(0, index) === name) return part.slice(index + 1)
  }
  return null
}

/** QTS's language code (nas_lang) as one of the page's languages. */
export function fromNasLanguage(code: string | null): Language | null {
  if (!code) return null
  return code.toUpperCase() === 'TCH' ? 'zh-TW' : 'en'
}

/** The first browser language the page has: Traditional Chinese or English. */
export function fromBrowserLanguages(tags: readonly string[]): Language | null {
  for (const tag of tags) {
    const lower = tag.toLowerCase()
    if (/^zh-(hant|tw|hk|mo)\b/.test(lower)) return 'zh-TW'
    if (/^en\b/.test(lower)) return 'en'
  }
  return null
}

export function detectLanguage(cookies: string, browser: readonly string[]): Language {
  return fromNasLanguage(readCookie(cookies, 'nas_lang')) ?? fromBrowserLanguages(browser) ?? 'en'
}
