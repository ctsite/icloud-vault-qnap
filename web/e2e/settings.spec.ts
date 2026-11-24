import { readFileSync } from 'node:fs'

import { expect, open, test } from './fixtures'

const slow = { timeout: 20_000 }

test('applies a new port by recreating the container', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  const port = page.getByRole('textbox', { name: tr('Port on the NAS') })
  await port.fill('8090')
  await expect(page.getByText(tr('Changed'), { exact: true })).toBeVisible()
  await expect(
    page.getByText(
      tr('It was {port}. The port setting on the Vault for iCloud website changes with it.', {
        port: 8484,
      }),
    ),
  ).toBeVisible()
  await expect(page.getByText(tr('This port is free'))).toBeVisible()
  const apply = page.getByRole('region', { name: /1/ })
  await expect(apply).toContainText('http://127.0.0.1:8090')
  await page.getByRole('button', { name: tr('Recreate and apply') }).click()
  await expect(page).toHaveURL(/#\/jobs\//)
  const done = page.getByRole('status').filter({ hasText: tr('The new settings are in use') })
  await expect(done).toBeVisible(slow)
  await expect(done).toContainText('http://127.0.0.1:8090')
  await page.getByRole('link', { name: tr('Back to the status') }).click()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://127.0.0.1:8090',
  )
})

test('will not apply a port another container uses', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready', 'port-8090-taken')
  await page.getByRole('textbox', { name: tr('Port on the NAS') }).fill('8090')
  await expect(
    page.getByText(tr('Another container uses this port ({name})', { name: 'media-server' })),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: tr('Recreate and apply') })).toBeDisabled()
  await page.getByRole('button', { name: tr('Discard changes') }).click()
  await expect(page.getByRole('textbox', { name: tr('Port on the NAS') })).toHaveValue('8484')
  await expect(page.getByRole('button', { name: tr('Recreate and apply') })).toHaveCount(0)
})

test('switches back to the previous settings when the new ones do not work', async ({
  page,
  tr,
}) => {
  await open(page, '#/settings', 'ready', 'fail-apply')
  await page.getByRole('combobox', { name: tr('Run as') }).selectOption('ming')
  await page.getByRole('button', { name: tr('Recreate and apply') }).click()
  const alert = page.getByRole('alert')
  await expect(
    alert.getByText(tr("The new settings didn't work; the previous ones are back")),
  ).toBeVisible(slow)
  await expect(alert).toContainText(tr('The service is running with the previous settings again.'))
  await page.getByRole('link', { name: tr('Back to the settings') }).click()
  await expect(page.getByRole('combobox', { name: tr('Run as') })).toHaveValue('photos')
})

test('changes a folder through the browser', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page
    .getByRole('button', { name: tr('Choose folder: {label}', { label: tr('Cache') }) })
    .click()
  await page
    .getByRole('navigation', { name: tr('Current location') })
    .getByRole('button', { name: 'Container', exact: true })
    .click()
  await page.getByRole('button', { name: 'homebridge', exact: true }).click()
  await page.getByRole('button', { name: tr('Choose “{name}”', { name: 'homebridge' }) }).click()
  await expect(page.getByRole('textbox', { name: `${tr('Cache')} /cache` })).toHaveValue(
    '/share/Container/homebridge',
  )
  await expect(page.getByRole('button', { name: tr('Recreate and apply') })).toBeEnabled()
})

test('stops after a confirmation, then starts again', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page.getByRole('button', { name: tr('Stop'), exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: tr('Stop Vault for iCloud?') })
  await dialog.getByRole('button', { name: tr('Cancel') }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: tr('Stop'), exact: true })).toBeFocused()
  await page.getByRole('button', { name: tr('Stop'), exact: true }).click()
  await dialog.getByRole('button', { name: tr('Stop'), exact: true }).click()
  await expect(page.getByRole('button', { name: tr('Start'), exact: true })).toBeVisible(slow)
  await page.getByRole('link', { name: tr('Status') }).click()
  await expect(page.getByText(tr('Stopped'), { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: tr('Start'), exact: true }).click()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toBeVisible(slow)
  await expect(page.getByText(tr('Running'), { exact: true })).toBeVisible()
})

test('restarts the container', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page.getByRole('button', { name: tr('Restart'), exact: true }).click()
  await expect(page.getByText(tr('Restarting Vault for iCloud'))).toBeVisible()
  await expect(page.getByRole('button', { name: tr('Restart'), exact: true })).toBeEnabled(slow)
})

test('removes the container and keeps the folders for the next install', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page.getByRole('button', { name: tr('Remove the container'), exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: tr('Remove the container?') })
  await expect(dialog).toContainText(
    tr(
      'The container is stopped and removed. The data, cache and photo folders stay as they are; installing again with the same folders carries on where it left off.',
    ),
  )
  await dialog.getByRole('button', { name: tr('Remove the container') }).click()
  await expect(page.getByRole('heading', { name: tr('Install Vault for iCloud') })).toBeVisible(
    slow,
  )
  await expect(page.getByText(tr('The container is removed; the folders are kept'))).toBeVisible()
  await expect(
    page.getByText(
      tr(
        'These are the folders of the container that was removed. A new container continues with the data in them.',
      ),
    ),
  ).toBeVisible()
})

test('shows the log, only its errors, and downloads it', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  const log = page.getByRole('region', { name: tr('Container log') })
  await expect(log).toContainText('Database schema is up to date')
  await page.getByRole('radio', { name: tr('Errors only') }).click()
  await expect(log).not.toContainText('Database schema is up to date')
  await expect(log).toContainText('no space left on the device')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: tr('Download log') }).click()
  // Named by the manager (Content-Disposition); the content is the whole log.
  const saved = await download
  expect(saved.suggestedFilename()).toBe('icloud-vault-20261124-1025.log')
  const file = await saved.path()
  expect(readFileSync(file, 'utf8')).toContain('Database schema is up to date')
})

test('copies the setup code', async ({ page, tr, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page, '', 'running')
  await page.getByRole('button', { name: tr('Copy the setup code') }).click()
  await expect(page.getByText(tr('Setup code copied'))).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('7KQ2-RM9X-HN3S')
})

test('opens the page of a start that failed', async ({ page, tr }) => {
  await open(page, '', 'ready', 'stopped', 'fail-start')
  await page.getByRole('button', { name: tr('Start'), exact: true }).click()
  await expect(page).toHaveURL(/#\/jobs\//, { timeout: 15_000 })
  await expect(page.getByRole('alert')).toContainText(
    tr('The new version stopped by itself (exit code {code}).', { code: 3 }),
  )
  await expect(page.getByText('ERROR /photos is not writable by uid 1001')).toBeVisible()
})
