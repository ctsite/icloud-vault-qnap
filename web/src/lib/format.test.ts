import { describe, expect, it } from 'vitest'

import { formatArgs, formatBytes, formatDuration, joinSentences, shortDigest } from './format'

describe('formatting', () => {
  it('writes sizes in decimal units', () => {
    expect(formatBytes(206_000_000, 'en')).toBe('206 MB')
    expect(formatBytes(2_100_000, 'en')).toBe('2.1 MB')
    expect(formatBytes(2_540_000_000_000, 'en')).toBe('2.54 TB')
    expect(formatBytes(-1, 'en')).toBe('—')
  })

  it('writes durations the short way', () => {
    expect(formatDuration(1, 'en')).toBe('1 second')
    expect(formatDuration(38, 'en')).toBe('38 seconds')
    expect(formatDuration(108, 'en')).toBe('1 min 48 s')
    expect(formatDuration(300, 'en')).toBe('5 minutes')
    expect(formatDuration(3 * 86_400 + 4 * 3600, 'en')).toBe('3 days')
  })

  it('formats manager message values by their names', () => {
    expect(
      formatArgs(
        {
          sizeBytes: 206_000_000,
          seconds: 18,
          port: 65535,
          image: `ghcr.io/ctsite/icloud-vault@sha256:4f1c${'0'.repeat(56)}e07a`,
          path: '/share/Photos',
        },
        'en',
      ),
    ).toEqual({
      sizeBytes: '206 MB',
      seconds: '18',
      port: '65535',
      image: 'ghcr.io/ctsite/icloud-vault@sha256:4f1c…e07a',
      path: '/share/Photos',
    })
    expect(shortDigest('ghcr.io/ctsite/icloud-vault:1.3.2')).toBe(
      'ghcr.io/ctsite/icloud-vault:1.3.2',
    )
  })

  it('puts sentences together the way each language does', () => {
    expect(joinSentences(['One.', null, 'Two.'], 'en')).toBe('One. Two.')
    expect(joinSentences(['A', 'B'], 'zh-TW')).toBe('AB')
  })
})
