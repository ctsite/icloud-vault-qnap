/**
 * Lists the translation keys the source uses that the Traditional Chinese
 * file lacks (one per line), for whoever adds translations.
 *
 *   node scripts/keys.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { extractKeys } from '../src/i18n/extract.ts'

const src = join(import.meta.dirname, '..', 'src')
const catalog = JSON.parse(
  readFileSync(join(src, 'i18n', 'locales', 'zh-TW.json'), 'utf8'),
) as Record<string, string>
const { keys } = extractKeys(src, [join(src, 'mocks')])
const missing = [...new Set(keys.map((entry) => entry.key))].filter(
  (key) => catalog[key] === undefined && catalog[`${key}_other`] === undefined,
)
console.log(JSON.stringify(missing, null, 2))
