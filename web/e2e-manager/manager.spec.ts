import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

/**
 * The page against the real manager (playwright.manager.config.ts): install
 * from the wizard, an upgrade that works, and one that switches back. One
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

test('installs from the wizard with what the manager suggests', async ({ page }) => {
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Install Vault for iCloud' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Data /data' })).toHaveValue(
    '/share/Container/icloud-vault/data',
  )
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByRole('textbox', { name: 'Port on the NAS' })).toHaveValue('8484')
  await expect(page.getByText('This port is free')).toBeVisible()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('/share/Container/icloud-vault/data → /data')).toBeVisible()
  await page.getByRole('button', { name: 'Create and start' }).click()
  await expect(page).toHaveURL(/#\/jobs\/j\d+/)
  await expect(page.getByText('Vault for iCloud is installed')).toBeVisible({ timeout: 30_000 })
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Vault for iCloud 0.1.0' })).toBeVisible()
  await expect(page.getByText('7KQ2-RM9X-HN3S', { exact: true })).toBeVisible()
})

test('upgrades the service', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('button', { name: 'Check now' }).click()
  await page.getByRole('button', { name: 'Upgrade the service' }).click()
  await expect(page.getByRole('heading', { name: 'Upgrading the service to 0.1.5' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Upgraded to 0.1.5' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText('Removed the old container icloud-vault-previous')).toBeVisible()
})

test('switches back when the new version stops', async ({ page }) => {
  // The bridge offers the next release, whose container exits.
  const port = process.env.ICVQ_BRIDGE_PORT ?? '4191'
  const info = JSON.parse(readFileSync(join(tmpdir(), `icvq-bridge-${port}.json`), 'utf8')) as {
    next: string
  }
  writeFileSync(info.next, '')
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
})
