import AxeBuilder from '@axe-core/playwright'
import { test as base, expect, type Locator, type Page } from '@playwright/test'

import zh from '../src/i18n/locales/zh-TW.json' with { type: 'json' }
import { fillPlaceholders, valueEnd, valueStart } from '../src/i18n/spacing'

export type Translate = (english: string, vars?: Record<string, string | number>) => string

const catalog = zh as Record<string, string>

/**
 * The Traditional Chinese for an English text, from the same file the page
 * uses. Fails when there is none, so a test never silently compares English
 * with English.
 */
export function zhT(english: string, vars: Record<string, string | number> = {}): string {
  const text = catalog[english] ?? catalog[`${english}_other`]
  if (text === undefined) throw new Error(`no Traditional Chinese for ${JSON.stringify(english)}`)
  return fillPlaceholders(text, vars, 'zh-TW')
}

/** The English text with its placeholders filled. */
export function enT(english: string, vars: Record<string, string | number> = {}): string {
  return fillPlaceholders(english, vars, 'en')
}

/**
 * Every test fails on a console error or warning, an uncaught exception, or
 * a Content-Security-Policy violation. The browser logs every answer of the
 * API with an error status; tests cause those on purpose (a refused port, a
 * session that ended, QTS's web server restarting), so failed API requests
 * are left to the assertions. Anything else that fails to load (a script, a
 * font) still fails the test.
 */
export const test = base.extend<{ problems: string[]; tr: Translate }>({
  tr: async ({}, use, testInfo) => {
    await use(testInfo.project.use.locale === 'zh-TW' ? zhT : enT)
  },
  problems: [
    async ({ page }, use) => {
      const problems: string[] = []
      page.on('console', (message) => {
        if (message.type() !== 'error' && message.type() !== 'warning') return
        if (
          message.text().startsWith('Failed to load resource') &&
          message.location().url.includes('/IcloudVault/api/')
        ) {
          return
        }
        problems.push(`console.${message.type()}: ${message.text()}`)
      })
      page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          console.error(`CSP violation: ${event.violatedDirective} ${event.blockedURI}`)
        })
      })
      await use(problems)
      // A value mark that escaped the spacing step would show as a box.
      if (!page.isClosed() && page.url().startsWith('http')) {
        const html = await page.content().catch(() => '')
        if (html.includes(valueStart) || html.includes(valueEnd)) {
          problems.push('a value mark reached the page')
        }
      }
      expect(problems, 'console errors, warnings or policy violations').toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

export type Scenario = 'fresh' | 'reinstall' | 'running' | 'ready'

/**
 * Opens the page with a fresh mock state: a scenario, then named tweaks
 * (src/mocks/tweaks.ts), e.g. `open(page, '#/settings', 'ready', 'stopped')`.
 */
export async function open(
  page: Page,
  hash = '',
  scenario: Scenario = 'running',
  ...tweaks: string[]
) {
  const extra = tweaks.map((name) => `&tweak=${encodeURIComponent(name)}`).join('')
  await page.goto(`./?mock=${scenario}${extra}${hash}`)
}

/**
 * Goes to another place of the page the way a link in it does: the hash
 * changes in the same document. A new navigation (`page.goto`) would load
 * the page again without `?mock=…`, so the mock would start from the state
 * it saved, and right after `open` it may not have saved one yet.
 */
export async function goToHash(page: Page, hash: string) {
  await page.evaluate((next) => {
    window.location.hash = next
  }, hash)
}

/** Waits until the web fonts the page uses have loaded. */
export async function fontsReady(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

/** Fails if the page scrolls sideways. */
export async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow, 'horizontal overflow in px').toBeLessThanOrEqual(0)
}

/** Runs axe (WCAG 2.2 A and AA, best practices) and fails on any finding. */
export async function scan(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const summary = results.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.nodes
        .map((n) => n.target.join(' '))
        .slice(0, 4)
        .join(' | ')}`,
  )
  expect(summary).toEqual([])
}

/** Presses Tab until the target has the focus: the way a keyboard gets there. */
export async function tabTo(page: Page, target: Locator, { backwards = false, max = 40 } = {}) {
  for (let i = 0; i < max; i += 1) {
    if (await target.evaluate((element) => element === document.activeElement).catch(() => false))
      return
    await page.keyboard.press(backwards ? 'Shift+Tab' : 'Tab')
  }
  await expect(target).toBeFocused()
}

/**
 * On phones, every control is at least 44 px high (buttons, fields, segments,
 * links drawn as buttons); links inside sentences are left out, as WCAG allows.
 */
export async function expectTouchTargets(page: Page) {
  const small = await page.evaluate(() => {
    const out: string[] = []
    const controls = document.querySelectorAll<HTMLElement>(
      'button, input, select, [role="radio"], a[class*="inline-flex"]',
    )
    for (const control of controls) {
      const box = control.getBoundingClientRect()
      if (box.width === 0 || box.height === 0 || control.closest('[aria-hidden="true"]')) continue
      // A radio or checkbox inside its label: the whole label is what a finger presses.
      const choice =
        control instanceof HTMLInputElement &&
        (control.type === 'radio' || control.type === 'checkbox')
      const label = choice ? control.closest('label') : null
      if (label) {
        const area = label.getBoundingClientRect()
        if (area.width >= 44 && area.height >= 44) continue
      }
      if (box.height < 44 || box.width < 44) {
        const name = control.getAttribute('aria-label') ?? control.textContent.trim()
        out.push(
          `${control.tagName.toLowerCase()} "${name.slice(0, 30)}" ${Math.round(box.width)}×${Math.round(box.height)}`,
        )
      }
    }
    return out
  })
  expect(small, 'controls smaller than 44 × 44 px').toEqual([])
}
