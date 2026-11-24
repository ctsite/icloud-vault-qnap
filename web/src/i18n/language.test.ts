/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { detectLanguage, fromBrowserLanguages, fromNasLanguage, readCookie } from './language'

/** Runs public/boot.js (the choice made before the first paint) in this document. */
const boot = readFileSync(join(process.cwd(), 'public', 'boot.js'), 'utf8')

function bootLanguage(cookies: string, languages: string[]): string {
  for (const cookie of document.cookie.split(/;\s*/)) {
    const name = cookie.split('=')[0]
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`
  }
  for (const cookie of cookies.split(/;\s*/).filter(Boolean)) document.cookie = cookie
  Object.defineProperty(navigator, 'languages', { value: languages, configurable: true })
  // Runs the file as the page does, before the first paint.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
  new Function(boot)()
  return document.documentElement.lang
}

const cases: [string, string[], string][] = [
  ['nas_lang=TCH', ['en-US'], 'zh-TW'],
  ['nas_lang=ENG', ['zh-TW'], 'en'],
  ['nas_lang=SCH', ['zh-TW'], 'en'],
  ['nas_lang=JPN', ['ja'], 'en'],
  ['other=1; nas_lang=tch', ['en'], 'zh-TW'],
  ['', ['zh-TW', 'en'], 'zh-TW'],
  ['', ['zh-Hant-HK'], 'zh-TW'],
  ['', ['zh-CN', 'en-GB'], 'en'],
  ['', ['fr-FR', 'de'], 'en'],
  ['', ['ja', 'zh-HK'], 'zh-TW'],
  ['', [], 'en'],
]

describe('the page language', () => {
  it.each(cases)('cookie %j, browser %j → %s', (cookies, languages, expected) => {
    expect(detectLanguage(cookies, languages)).toBe(expected)
  })

  it.each(cases)(
    'boot.js makes the same choice: cookie %j, browser %j',
    (cookies, languages, expected) => {
      expect(bootLanguage(cookies, languages)).toBe(expected)
    },
  )

  it('reads cookies and codes plainly', () => {
    expect(readCookie('a=1; nas_lang=TCH; b=2', 'nas_lang')).toBe('TCH')
    expect(readCookie('xnas_lang=TCH', 'nas_lang')).toBeNull()
    expect(fromNasLanguage(null)).toBeNull()
    expect(fromNasLanguage('')).toBeNull()
    expect(fromBrowserLanguages(['zh-mo'])).toBe('zh-TW')
    expect(fromBrowserLanguages(['zh'])).toBeNull()
  })
})
