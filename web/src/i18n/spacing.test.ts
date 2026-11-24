import { describe, expect, it } from 'vitest'

import i18n from './index'
import catalog from './locales/zh-TW.json'
import {
  fillPlaceholders,
  fillSegments,
  markValue,
  resolveValueMarks,
  valueEnd,
  valueStart,
} from './spacing'

// Chinese test text comes from the translation file (the only place it may be written).
const chineseName = catalog['@language'] // a Chinese word
const zh = i18n.getFixedT('zh-TW')
const en = i18n.getFixedT('en')
const han = chineseName.slice(0, 1)
const comma = '，' // full-width comma

describe('spacing around filled-in values', () => {
  it('puts a space between Chinese text and a Latin name or a number', () => {
    expect(fillPlaceholders(`${han}{name}${han}`, { name: 'Ming Wang' }, 'zh-TW')).toBe(
      `${han} Ming Wang ${han}`,
    )
    expect(fillPlaceholders(`{count}${han}`, { count: 12 }, 'zh-TW')).toBe(`12 ${han}`)
  })

  it('puts none around a Chinese value, beside punctuation, or at either end', () => {
    expect(fillPlaceholders(`${han}{name}${han}`, { name: chineseName }, 'zh-TW')).toBe(
      `${han}${chineseName}${han}`,
    )
    expect(fillPlaceholders(`{name}${comma}{other}`, { name: 'Ming', other: 'Hua' }, 'zh-TW')).toBe(
      `Ming${comma}Hua`,
    )
    expect(fillPlaceholders('{name}', { name: 'Ming' }, 'zh-TW')).toBe('Ming')
  })

  it('puts a space between a Chinese value and Latin text, and never doubles one', () => {
    expect(fillPlaceholders('iCloud{name}', { name: chineseName }, 'zh-TW')).toBe(
      `iCloud ${chineseName}`,
    )
    expect(fillPlaceholders(`${han} {name}`, { name: 'Ming' }, 'zh-TW')).toBe(`${han} Ming`)
  })

  it('leaves English alone and removes every mark', () => {
    expect(fillPlaceholders('Hello {name}.', { name: chineseName }, 'en')).toBe(
      `Hello ${chineseName}.`,
    )
    expect(resolveValueMarks(markValue('x'), false)).toBe('x')
    expect(resolveValueMarks(`a${markValue('')}b`, true)).toBe('ab')
  })

  it('applies to t and to the translation file', () => {
    const text = zh('Waiting for the health check, {seconds} / {limit} seconds', {
      seconds: 18,
      limit: 120,
    })
    expect(text).toContain('18 / 120 ')
    expect(text).not.toMatch(new RegExp(`[${valueStart}${valueEnd}]`))
    expect(
      en('Waiting for the health check, {seconds} / {limit} seconds', { seconds: 18, limit: 120 }),
    ).toBe('Waiting for the health check, 18 / 120 seconds')
  })
})

describe('fillSegments', () => {
  const samples: [string, Record<string, string>, string][] = [
    [`${han} {fileName}${comma}{sizeBytes}`, { fileName: 'a.qpkg', sizeBytes: '2.1 MB' }, 'zh-TW'],
    [`{seconds}${han}`, { seconds: '38' }, 'zh-TW'],
    [`${han}${comma}{seconds} / {limit}${han}`, { seconds: '18', limit: '120' }, 'zh-TW'],
    [`{name}${han}{count}${han}`, { name: chineseName, count: '3' }, 'zh-TW'],
    [`${han}{name}{count}`, { name: 'Ming', count: '3' }, 'zh-TW'],
    ['Downloading {image}', { image: 'ghcr.io/x' }, 'en'],
  ]

  it.each(samples)(
    'keeps values apart with the same spacing as fillPlaceholders: %s',
    (text, values, language) => {
      const joined = fillSegments(text, values, language)
        .map((segment) => ('text' in segment ? segment.text : segment.value))
        .join('')
      expect(joined).toBe(fillPlaceholders(text, values, language))
    },
  )

  it('marks which parts are values', () => {
    expect(fillSegments(`${han}{sha256}`, { sha256: 'abc' }, 'zh-TW')).toEqual([
      { text: `${han} ` },
      { name: 'sha256', value: 'abc' },
    ])
    expect(fillSegments('{missing} here', {}, 'en')).toEqual([{ text: '{missing} here' }])
  })
})
