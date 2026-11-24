/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { errorMessages, logMessages, stepMessages } from './messages'

/**
 * docs/api.md is the contract the manager is written against: its list of
 * message keys and this file's must be the same, so that the page can
 * translate everything the manager says.
 */
const doc = readFileSync(join(process.cwd(), '..', 'docs', 'api.md'), 'utf8')

function listed(heading: string): string[] {
  const start = doc.indexOf(`### ${heading}`)
  if (start < 0) throw new Error(`no section ${heading}`)
  const rest = doc.slice(start + heading.length + 4)
  const end = rest.search(/\n##/)
  return [...rest.slice(0, end < 0 ? undefined : end).matchAll(/^- `(.+)`$/gm)].map(
    (match) => match[1] ?? '',
  )
}

describe('the message keys of docs/api.md', () => {
  it.each([
    ['Errors and fields', errorMessages],
    ['Job steps and details', stepMessages],
    ['Job log lines', logMessages],
  ] as const)('%s match src/api/messages.ts', (heading, keys) => {
    expect(listed(heading)).toEqual(keys)
  })

  it('include every msg key of the error table', () => {
    const table = doc.slice(doc.indexOf('### Errors'), doc.indexOf('## Objects'))
    const tableKeys = [...table.matchAll(/\| `([^`|]+)`(?: \/ `([^`|]+)`)? \|$/gm)].flatMap(
      (match) => [match[1], match[2]].filter((key): key is string => !!key),
    )
    expect(tableKeys.length).toBeGreaterThan(10)
    for (const key of tableKeys) expect(errorMessages).toContain(key)
  })
})
