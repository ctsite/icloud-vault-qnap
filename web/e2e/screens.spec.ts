import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  expectNoHorizontalScroll,
  expectTouchTargets,
  fontsReady,
  open,
  scan,
  test,
} from './fixtures'
import { screens } from './screens'

/**
 * Every screen in every state, in each of the eight projects (two widths,
 * two themes, two languages): it renders, axe finds nothing, nothing
 * scrolls sideways, and nothing reaches the console.
 *
 * With ICV_SHOTS_DIR set, each is also saved as a picture:
 * `<width>-<theme>/` in Traditional Chinese, `en-<width>-<theme>/` in English.
 */
const dir = process.env.ICV_SHOTS_DIR

for (const screen of screens) {
  test(`screen ${screen.name}`, async ({ page, tr }, testInfo) => {
    await open(page, screen.hash, screen.scenario, ...screen.tweaks)
    await screen.ready(page, tr)
    await fontsReady(page)
    await scan(page)
    await expectNoHorizontalScroll(page)
    if (testInfo.project.use.isMobile) await expectTouchTargets(page)
    if (dir) {
      const [width, theme, language] = testInfo.project.name.split('-')
      const out = join(dir, `${language === 'en' ? 'en-' : ''}${width}-${theme}`)
      mkdirSync(out, { recursive: true })
      // Give a toast or a focus ring time to settle.
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(out, `${screen.name}.png`), fullPage: true })
    }
  })
}
