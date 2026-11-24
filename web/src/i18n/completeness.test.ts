/// <reference types="node" />
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { extractKeys, placeholders } from './extract'
import zhTW from './locales/zh-TW.json'

import i18n, { languages } from '@/i18n'

/**
 * The translation check. Keys are found in the source (see extract.ts), not
 * listed by hand: the page's own text (`t('…')`, `<Trans i18nKey>`) and every
 * message the manager sends (`msg('…')` in src/api/messages.ts). Every key
 * has a Traditional Chinese translation, the file has nothing the source no
 * longer uses, placeholders match, and no call computes its text.
 */
const catalog = zhTW as Record<string, string>
const srcDir = join(process.cwd(), 'src')
// The mock only words messages the manager would send; they are listed in messages.ts.
const extracted = extractKeys(srcDir, [join(srcDir, 'mocks')])
const { keys, dynamic } = extracted
const byKey = new Map(keys.map((entry) => [entry.key, entry]))
const pluralForms = /_(zero|one|two|few|many|other)$/

function entryFor(key: string): string | undefined {
  return catalog[key] ?? catalog[`${key}_other`]
}

describe('translations', () => {
  it('finds the keys in the source', () => {
    expect(keys.length).toBeGreaterThan(300)
    expect(byKey.has('Open Vault for iCloud')).toBe(true)
    expect(byKey.has('Waiting for the health check, {seconds} / {limit} seconds')).toBe(true)
  })

  it('has no call that computes its text (the check could not see it)', () => {
    expect(dynamic).toEqual([])
  })

  it('translates every key into Traditional Chinese', () => {
    const missing = [...byKey.keys()].filter((key) => entryFor(key) === undefined)
    expect(missing).toEqual([])
  })

  it('has no entries the source does not use', () => {
    const unused = Object.keys(catalog).filter((key) => {
      if (key === '@language') return false
      return !byKey.has(key) && !byKey.has(key.replace(pluralForms, ''))
    })
    expect(unused).toEqual([])
  })

  it('keeps the placeholders of each key', () => {
    const different: string[] = []
    for (const [key, translation] of Object.entries(catalog)) {
      if (key === '@language') continue
      const entry = byKey.get(key) ?? byKey.get(key.replace(pluralForms, ''))
      if (!entry) continue
      const want = placeholders(entry.english).filter(
        (name) => name !== '{count}' || entry.english.includes('{count}'),
      )
      const got = placeholders(translation)
      if (JSON.stringify(want) !== JSON.stringify(got)) different.push(`${key} → ${translation}`)
    }
    expect(different).toEqual([])
  })

  it('leaves the space beside a placeholder to the spacing rule', () => {
    // A value may be Latin or Chinese, so spacing.ts decides at run time.
    const hardSpaced = Object.entries(catalog).filter(([, text]) =>
      /\} \p{Script=Han}|\p{Script=Han} \{/u.test(text),
    )
    expect(hardSpaced).toEqual([])
  })

  it('has no empty translations', () => {
    expect(Object.entries(catalog).filter(([, text]) => text.trim() === '')).toEqual([])
  })
})

describe('languages', () => {
  it('are English (no file) and Traditional Chinese', () => {
    expect(languages).toEqual(['en', 'zh-TW'])
    expect(i18n.getResourceBundle('en', 'translation')).toBeUndefined()
  })

  it('show English text as it is, with placeholders filled, when nothing is translated', () => {
    const t = i18n.getFixedT('en')
    expect(t('Start')).toBe('Start')
    expect(t('A sentence nobody translated, {name}.', { name: 'Ming' })).toBe(
      'A sentence nobody translated, Ming.',
    )
  })
})
