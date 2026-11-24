import { enT, expect, open, test, zhT } from './fixtures'

test("QTS's language comes before the browser's", async ({ page, context }, testInfo) => {
  const browserChinese = testInfo.project.use.locale === 'zh-TW'
  // The other language than the browser's, through QTS's own cookie.
  await context.addCookies([
    { name: 'nas_lang', value: browserChinese ? 'ENG' : 'TCH', domain: '127.0.0.1', path: '/' },
  ])
  await open(page, '', 'running')
  const tr = browserChinese ? enT : zhT
  await expect(page.getByRole('heading', { name: tr('Updates') })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', browserChinese ? 'en' : 'zh-TW')
})

test("follows the browser without QTS's cookie", async ({ page, tr }, testInfo) => {
  await open(page, '', 'ready')
  await expect(page.getByRole('heading', { name: tr('Updates') })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute(
    'lang',
    testInfo.project.use.locale === 'zh-TW' ? 'zh-TW' : 'en',
  )
})

test('serves every file from the package path, under the package policy', async ({ page }) => {
  const response = await page.goto('./?mock=ready')
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'self'")
  const meta = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content')
  expect(meta).toContain("script-src 'self'")
  expect(meta).toContain("style-src-attr 'none'")
  const html = await (await page.request.get('./')).text()
  expect(html).not.toMatch(/(src|href)="\//)
})

test('follows the light or dark setting while open', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page, '', 'ready')
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveClass(/dark/)
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(light)
})
