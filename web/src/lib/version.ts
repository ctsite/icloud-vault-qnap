/**
 * SemVer as the package uses it: versions without a `v`, and the
 * `supportedImages` ranges of the protocol (comma-separated comparators, a
 * pre-release counting as its release).
 */
export interface Version {
  major: number
  minor: number
  patch: number
  pre: string[]
}

const pattern = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion(text: string): Version | null {
  const match = pattern.exec(text.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  }
}

function comparePre(a: string[], b: string[]): number {
  // A release ranks above its pre-releases.
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) {
      const diff = Number(x) - Number(y)
      if (diff !== 0) return Math.sign(diff)
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** -1, 0 or 1 by SemVer precedence; unparsable versions sort first. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return x === y ? 0 : x ? 1 : -1
  for (const part of ['major', 'minor', 'patch'] as const) {
    if (x[part] !== y[part]) return Math.sign(x[part] - y[part])
  }
  return comparePre(x.pre, y.pre)
}

export function isNewer(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0
}

/** Whether a version meets a requirement such as `>=0.1.0, <0.3.0`. */
export function satisfies(version: string, requirement: string): boolean {
  const parsed = parseVersion(version)
  if (!parsed) return false
  const release = `${parsed.major}.${parsed.minor}.${parsed.patch}`
  return requirement
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .every((comparator) => {
      const match = /^(>=|<=|>|<|=)?\s*(.+)$/.exec(comparator)
      if (!match?.[2] || !parseVersion(match[2])) return false
      const diff = compareVersions(release, match[2])
      switch (match[1]) {
        case '>=':
          return diff >= 0
        case '<=':
          return diff <= 0
        case '>':
          return diff > 0
        case '<':
          return diff < 0
        default:
          return diff === 0
      }
    })
}
