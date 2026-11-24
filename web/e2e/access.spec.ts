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
