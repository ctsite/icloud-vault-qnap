import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

/**
 * The page against the real manager (playwright.manager.config.ts): install
 * from the wizard (the release GitHub offers, 0.1.4, not the built-in 0.1.1),
 * move the website to an address of its own, the ports the website asks for,
 * an upgrade that works, one that switches back, and a domain name. One
 * manager for the whole file, so the tests run in order.
 */
test.describe.configure({ mode: 'serial' })

const problems: string[] = []
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      problems.push(`console: ${message.text()}`)
    }
  })
})
test.afterEach(() => {
  expect(problems).toEqual([])
})

/** The flag files of the bridge (manager/tests/bridge.rs). */
function flags(): { next: string; ports: string } {
  const port = process.env.ICVQ_BRIDGE_PORT ?? '4191'
  return JSON.parse(readFileSync(join(tmpdir(), `icvq-bridge-${port}.json`), 'utf8')) as {
    next: string
    ports: string
  }
}

test('installs from the wizard with what the manager suggests', async ({ page }) => {
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Where things go on the NAS' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Data', exact: true })).toHaveValue(
    '/share/Container/icloud-vault/data',
  )
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByRole('textbox', { name: 'Website: port on the NAS' })).toHaveValue('8484')
  await expect(page.getByText('This port is free')).toHaveCount(2)
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('/share/Container/icloud-vault/data', { exact: true })).toBeVisible()
  // The newest release GitHub offers, not the version built into the package.
  await expect(page.getByText('Vault for iCloud 0.1.4', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Install and start' }).click()
  await expect(page).toHaveURL(/#\/jobs\/j\d+/)
  await expect(page.getByText('Vault for iCloud is installed')).toBeVisible({ timeout: 30_000 })
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Vault for iCloud 0.1.4' })).toBeVisible()
  await expect(page.getByText('7KQ2-RM9X-HN3S', { exact: true })).toBeVisible()
})

test('moves the website to a fixed address of its own, past one a device uses', async ({
  page,
}) => {
  await page.goto('./#/settings')
  await page.getByRole('button', { name: "Edit: The website's address" }).click()
  await page.getByRole('radio', { name: 'Use its own address' }).check()
  await expect(page.getByText('Adapter 1+2, 192.168.1.0/24')).toBeVisible()
  await page.getByRole('radio', { name: 'Fixed address' }).check()
  const address = page.getByRole('textbox', { name: 'Address', exact: true })
  await address.fill('192.168.1.40')
  await expect(
    page.getByText(
      'A device is using this address right now (MAC address a4:83:e7:12:9c:01). Choose another one.',
    ),
  ).toBeVisible()
  await address.fill('192.168.1.50')
  await expect(page.getByText('No device is using this address right now')).toBeVisible()
  await page.getByRole('button', { name: 'Apply the changes' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply the changes' }).click()
  await expect(page).toHaveURL(/#\/jobs\/j\d+/)
  await expect(page.getByRole('heading', { name: 'The changes are applied' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByRole('link', { name: 'Open Vault for iCloud' })).toHaveAttribute(
    'href',
    'http://192.168.1.50:8484',
  )
  await page.goto('./')
  await expect(
    page.getByText("Its own fixed address, apart from the NAS's 192.168.1.20."),
  ).toBeVisible()
})

test('follows the change of ports the website asks for', async ({ page }) => {
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Vault for iCloud 0.1.4' })).toBeVisible()
  // The website asks for its web's own ports; with the test's short waits the change is over in
  // seconds, before the page's next look at the status, so the test opens its page (the job has
  // the request's id).
  writeFileSync(flags().ports, JSON.stringify({ httpPort: 80, httpsPort: 443 }))
  await expect
    .poll(async () => (await page.request.get('api/v1/jobs/p1')).status(), { timeout: 20_000 })
    .toBe(200)
  await page.goto('./#/jobs/p1')
  await expect(page.getByText('Asked for on the Vault for iCloud website')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'The changes are applied' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText('No program on the NAS uses 80 or 443')).toBeVisible()
  await expect(page.getByText('Website 80, HTTPS 443', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open Vault for iCloud' })).toHaveAttribute(
    'href',
    'http://192.168.1.50',
  )
})

test('upgrades the service', async ({ page }) => {
  // The bridge offers the next release.
  writeFileSync(flags().next, '')
  await page.goto('./')
  await expect(async () => {
    await page.getByRole('button', { name: 'Check now' }).click()
    await expect(page.getByRole('button', { name: 'Upgrade the service' })).toBeVisible({
      timeout: 2_000,
    })
  }).toPass()
  await page.getByRole('button', { name: 'Upgrade the service' }).click()
  await expect(page.getByRole('heading', { name: 'Upgrading to 0.1.5' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Upgraded to 0.1.5' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText('Removed the old container icloud-vault-previous')).toBeVisible()
})

test('switches back when the new version stops', async ({ page }) => {
  // The bridge offers the next release, whose container exits.
  writeFileSync(flags().next, '')
  await page.goto('./')
  await expect(async () => {
    await page.getByRole('button', { name: 'Check now' }).click()
    await expect(page.getByRole('button', { name: 'Upgrade the service' })).toBeVisible({
      timeout: 2_000,
    })
  }).toPass()
  await page.getByRole('button', { name: 'Upgrade the service' }).click()
  const alert = page.getByRole('alert')
  await expect(alert.getByText("The upgrade didn't finish; 0.1.5 is back")).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByRole('listitem').filter({ hasText: 'Switch back to 0.1.5' })).toBeVisible()
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Vault for iCloud 0.1.5' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open Vault for iCloud' })).toHaveAttribute(
    'href',
    'http://192.168.1.50',
  )
})

test('saves a domain name at once and opens the website by it', async ({ page }) => {
  await page.goto('./#/settings')
  const row = page.locator('#row-domain')
  await row.getByRole('button', { name: 'Enter a name: Domain name' }).click()
  await page.getByRole('textbox', { name: 'Domain name' }).fill('album.example.com')
  await expect(row.getByText('This name is not found')).toBeVisible()
  await expect(row.getByText('192.168.1.50', { exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'Domain name' }).fill('Vault.Example.com')
  await expect(row.getByText('Points to Vault for iCloud')).toBeVisible()
  await row.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('The domain name is saved')).toBeVisible()
  await expect(row).toContainText('vault.example.com')
  await expect(page.getByRole('region', { name: 'Changes not applied yet' })).toHaveCount(0)
  await expect(
    page.getByText('Changes to vault.example.com the next time the container is created'),
  ).toBeVisible()
  await page.goto('./')
  await expect(page.getByRole('link', { name: 'Open Vault for iCloud' })).toHaveAttribute(
    'href',
    'http://vault.example.com',
  )
  await expect(
    page.getByText(
      'The address uses the name you set; it points to Vault for iCloud (192.168.1.50).',
    ),
  ).toBeVisible()
})
