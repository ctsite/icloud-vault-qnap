// Draws the package's icons from the product mark (web/public/favicon.svg)
// with the Google Chrome that the page's end-to-end tests use:
//
//   node scripts/make-icons.mjs        (after npm install in web/)
//
// icons/IcloudVault.png (64 px), IcloudVault_80.png, IcloudVault_gray.png
// (QTS shows it while the package is stopped) and shared/.qpkg_icon_256.png.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const top = fileURLToPath(new URL('..', import.meta.url))
// Playwright is the page's development dependency (web/node_modules).
const { chromium } = createRequire(`${top}web/package.json`)('@playwright/test')
const svg = readFileSync(`${top}web/public/favicon.svg`, 'utf8')
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage()
const shots = [
  ['icons/IcloudVault.png', 64, false],
  ['icons/IcloudVault_80.png', 80, false],
  ['icons/IcloudVault_gray.png', 64, true],
  ['shared/.qpkg_icon_256.png', 256, false],
]
for (const [file, size, gray] of shots) {
  await page.setViewportSize({ width: size, height: size })
  const filter = gray ? 'filter: grayscale(1) opacity(.6);' : ''
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  await page.setContent(
    `<html><body style="margin:0;background:transparent"><img src="${src}" width="${size}" height="${size}" style="display:block;${filter}"></body></html>`,
  )
  await page.waitForFunction(() => document.querySelector('img')?.complete)
  await page.screenshot({ path: `${top}${file}`, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } })
  console.log(file)
}
await browser.close()
