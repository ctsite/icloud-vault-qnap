import { expect, open, test } from './fixtures'

const slow = { timeout: 20_000 }

test('upgrades everything in order: the package, a reload, then the service', async ({
  page,
  tr,
}) => {
  await open(page, '', 'running')
  await expect(page.getByText(tr('QTS package {version}', { version: '1.1.0' }))).toBeVisible()
  // The service needs the new package: its own button waits, numbered second.
  await expect(page.getByRole('button', { name: tr('Upgrade the service only') })).toBeDisabled()
  await expect(
    page.getByText(tr('Needs package {version} first', { version: '1.2.0' })),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Upgrade everything') }).click()

  await expect(
    page.getByText(tr('Upgrade everything, step {step} of {of}', { step: 1, of: 2 })),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', {
      name: tr('Next: upgrade the service to {version}', { version: '1.4.0' }),
    }),
  ).toBeVisible()
  // The page reloads itself into the new package, then follows step 2.
  await expect(page.getByText(tr('QTS package {version}', { version: '1.2.0' }))).toBeVisible(slow)
  await expect(
    page.getByText(tr('Upgrade everything, step {step} of {of}', { step: 2, of: 2 })),
  ).toBeVisible(slow)
  await expect(
    page.getByRole('status').getByText(tr('Upgraded to {version}', { version: '1.4.0' })),
  ).toBeVisible(slow)
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    /^http:\/\/127\.0\.0\.1:8484$/,
  )

  await page.getByRole('link', { name: tr('Back to the status') }).click()
  await expect(
    page.getByRole('heading', { name: tr('Vault for iCloud {version}', { version: '1.4.0' }) }),
  ).toBeVisible()
  await expect(page.getByText(tr('Up to date')).first()).toBeVisible()
})

test('upgrades the service alone and says when it was back', async ({ page, tr }) => {
  await open(page, '', 'ready', 'service-update')
  await page.getByRole('button', { name: tr('Upgrade the service') }).click()
  await expect(
    page.getByRole('heading', {
      name: tr('Upgrading the service to {version}', { version: '1.4.0' }),
    }),
  ).toBeVisible()
  await expect(page.getByRole('list', { name: tr('Steps') })).toBeVisible()
  const done = page
    .getByRole('status')
    .filter({ hasText: tr('Upgraded to {version}', { version: '1.4.0' }) })
  await expect(done).toBeVisible(slow)
  await expect(done).toContainText(/\d:\d\d/)
  await expect(
    page.getByText(tr('Removed the old container {name}', { name: 'icloud-vault-previous' })),
  ).toBeVisible()
})

test('switches back when the new version runs out of memory, and tries again', async ({
  page,
  tr,
}) => {
  await open(page, '', 'ready', 'service-update', 'fail-memory')
  await page.getByRole('button', { name: tr('Upgrade the service') }).click()
  const alert = page.getByRole('alert')
  await expect(
    alert.getByText(tr("The upgrade didn't finish; {version} is back", { version: '1.3.2' })),
  ).toBeVisible(slow)
  await expect(alert).toContainText(
    tr('The new version ran out of memory while starting and was stopped by the system.'),
  )
  await expect(alert).toContainText(
    tr('Close apps you do not need on the NAS for now, then try again.'),
  )
  await expect(page.getByText('ERROR memory allocation of 268435456 bytes failed')).toBeVisible()
  await expect(
    page
      .getByRole('listitem')
      .filter({ hasText: tr('Switch back to {version}', { version: '1.3.2' }) }),
  ).toBeVisible()

  const download = page.waitForEvent('download')
  await alert.getByRole('button', { name: tr('Download log') }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^icloud-vault-upgrade-j\d+\.log$/)

  const first = page.url()
  await alert.getByRole('button', { name: tr('Try again') }).click()
  await expect(page).not.toHaveURL(first)
  await expect(
    page.getByRole('heading', {
      name: tr('Upgrading the service to {version}', { version: '1.4.0' }),
    }),
  ).toBeVisible()
})

test('says nothing changed when the image cannot be downloaded', async ({ page, tr }) => {
  await open(page, '', 'ready', 'service-update', 'fail-download')
  await page.getByRole('button', { name: tr('Upgrade the service') }).click()
  const alert = page.getByRole('alert')
  await expect(alert).toContainText(
    tr("The download didn't work: the NAS couldn't reach GitHub's servers."),
    slow,
  )
  await expect(alert).toContainText(
    tr('Nothing changed: the service kept running {version}.', { version: '1.3.2' }),
  )
})

test('does not install a package whose checksum differs', async ({ page, tr }) => {
  await open(page, '', 'ready', 'package-update', 'fail-checksum')
  await page.getByRole('button', { name: tr('Upgrade the package') }).click()
  const alert = page.getByRole('alert')
  await expect(alert.getByText(tr("The package wasn't upgraded"))).toBeVisible(slow)
  await expect(alert).toContainText(
    tr(
      "The downloaded file doesn't match the SHA-256 published on GitHub, so it wasn't installed.",
    ),
  )
  await expect(page.getByText(/5e07d1…a90c44/)).toBeVisible()
  await expect(page.getByText(tr('QTS package {version}', { version: '1.1.0' }))).toBeVisible()
})

test('says how to allow a package QTS refuses', async ({ page, tr }) => {
  await open(page, '', 'ready', 'package-update', 'fail-signature')
  await page.getByRole('button', { name: tr('Upgrade the package') }).click()
  await expect(page.getByRole('alert')).toContainText(
    tr('In App Center › Settings, allow apps without a valid digital signature, then try again.'),
    slow,
  )
})

test('checks for updates when asked, and says when GitHub is out of reach', async ({
  page,
  tr,
}) => {
  await open(page, '', 'ready', 'never-checked')
  // Never checked: the page asks by itself.
  await expect(
    page.getByText(new RegExp(tr('Last checked: {when}', { when: 'x' }).replace(/x$/, ''))),
  ).toBeVisible()
  await open(page, '', 'ready', 'fail-check')
  await page.getByRole('button', { name: tr('Check now') }).click()
  await expect(
    page.getByRole('status').filter({ hasText: tr('GitHub could not be reached') }),
  ).toBeVisible()
})

test('follows an upgrade the website asked for', async ({ page, tr }) => {
  await open(page, '', 'running', 'job-service-waiting')
  await expect(page).toHaveURL(/#\/jobs\/j0001$/)
  await expect(page.getByText(tr('Asked for on the Vault for iCloud website'))).toBeVisible()
  await expect(
    page.getByRole('listitem').filter({ hasText: tr('Wait for Vault for iCloud to get ready') }),
  ).toHaveAttribute('aria-current', 'step')
  // Nothing to press while the website drives it.
  await expect(page.getByRole('button', { name: tr('Try again') })).toHaveCount(0)
  // Back on the status, a banner leads to it.
  await page.goto('./#/')
  await expect(page.getByRole('link', { name: tr('Show progress') })).toBeVisible()
})
