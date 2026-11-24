import { expect, open, test } from './fixtures'

test('asks to sign in to QTS again when the session has ended', async ({ page, tr }) => {
  await open(page, '', 'running', 'expired')
  await expect(page.getByRole('heading', { name: tr('Your QTS session has ended') })).toBeVisible()
  await expect(page.getByRole('link', { name: tr('Sign in to QTS') })).toHaveAttribute('href', '/')
  await page.getByRole('button', { name: tr('Try again') }).click()
  await expect(page.getByRole('heading', { name: tr('Your QTS session has ended') })).toBeVisible()
})

test('turns away a QTS user who is not an administrator', async ({ page, tr }) => {
  await open(page, '#/settings', 'running', 'not-admin')
  await expect(page.getByRole('heading', { name: tr('Only for administrators') })).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveCount(0)
})

test('says Container Station must run', async ({ page, tr }) => {
  await open(page, '', 'running', 'docker-down')
  await expect(
    page.getByRole('heading', { name: tr('Container Station is not running') }),
  ).toBeVisible()
  await expect(page.getByText(tr('QTS package {version}', { version: '1.1.0' }))).toBeVisible()
})

test('says the NAS is out of reach', async ({ page, tr }) => {
  await open(page, '', 'running', 'offline')
  await expect(page.getByRole('heading', { name: tr("Can't reach the NAS") })).toBeVisible()
})

test('shows the ended session when it runs out while the page is open', async ({ page, tr }) => {
  await open(page, '', 'ready', 'expires-soon')
  await expect(page.getByRole('heading', { name: tr('Updates') })).toBeVisible()
  // The next poll of the status gets 401.
  await expect(page.getByRole('heading', { name: tr('Your QTS session has ended') })).toBeVisible({
    timeout: 12_000,
  })
})

test('follows the job that is already running when the NAS answers busy', async ({ page, tr }) => {
  await open(page, '', 'ready', 'service-update', 'website-upgrade-soon')
  const upgrade = page.getByRole('button', { name: tr('Upgrade the service') })
  await expect(upgrade).toBeEnabled()
  // The website's upgrade starts on the NAS before the page has heard of it.
  await page.waitForTimeout(2300)
  await upgrade.click()
  await expect(page).toHaveURL(/#\/jobs\/j0001$/)
  await expect(page.getByText(tr('Asked for on the Vault for iCloud website'))).toBeVisible()
})
