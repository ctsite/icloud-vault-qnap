import { describe, expect, it } from 'vitest'

import { compareVersions, isNewer, parseVersion, satisfies } from './version'

describe('versions', () => {
  it('parses SemVer, with or without a v', () => {
    expect(parseVersion('1.4.0')).toEqual({ major: 1, minor: 4, patch: 0, pre: [] })
    expect(parseVersion('v0.3.0-beta.1')).toEqual({
      major: 0,
      minor: 3,
      patch: 0,
      pre: ['beta', '1'],
    })
    expect(parseVersion('1.4.0+build.7')?.patch).toBe(0)
    for (const text of ['1.4', '1.4.0.1', 'latest', '', '01.a.0'])
      expect(parseVersion(text), text).toBeNull()
  })

  it('orders by precedence, a release after its pre-releases', () => {
    const sorted = [
      '1.10.0',
      '1.2.0',
      '1.2.0-rc.1',
      '1.2.0-beta.11',
      '1.2.0-beta.2',
      '0.9.9',
      '1.2.0-alpha',
      '2.0.0',
    ].sort(compareVersions)
    expect(sorted).toEqual([
      '0.9.9',
      '1.2.0-alpha',
      '1.2.0-beta.2',
      '1.2.0-beta.11',
      '1.2.0-rc.1',
      '1.2.0',
      '1.10.0',
      '2.0.0',
    ])
    expect(isNewer('1.4.0', '1.3.2')).toBe(true)
    expect(isNewer('1.3.2', '1.3.2')).toBe(false)
    expect(isNewer('1.3.10', '1.3.9')).toBe(true)
  })

  it('checks a requirement such as the package’s supported images', () => {
    expect(satisfies('1.3.2', '>=1.0.0, <1.4.0')).toBe(true)
    expect(satisfies('1.4.0', '>=1.0.0, <1.4.0')).toBe(false)
    expect(satisfies('0.9.0', '>=1.0.0, <1.4.0')).toBe(false)
    // A pre-release counts as its release (the protocol's rule).
    expect(satisfies('1.4.0-beta.1', '>=1.0.0, <1.4.0')).toBe(false)
    expect(satisfies('1.3.0-rc.1', '>=1.3.0')).toBe(true)
    expect(satisfies('1.2.0', '=1.2.0')).toBe(true)
    expect(satisfies('1.2.0', '1.2.0')).toBe(true)
    expect(satisfies('1.2.0', '<=1.2.0,>1.1.9')).toBe(true)
    expect(satisfies('1.2.0', 'nonsense')).toBe(false)
    expect(satisfies('garbage', '>=1.0.0')).toBe(false)
  })
})
