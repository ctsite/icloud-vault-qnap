import { readFileSync } from 'node:fs'

import type { TestInfo } from '@playwright/test'

import { enT, expect, open, test, zhT } from './fixtures'

const slow = { timeout: 20_000 }

/** A text with a context (`Address_ip`): its own entry in Chinese, the English otherwise. */
function inContext(testInfo: TestInfo, english: string, context: string): string {
  return testInfo.project.use.locale === 'zh-TW' ? zhT(`${english}_${context}`) : enT(english)
}

test('moves the website to its own fixed address after a confirmation', async ({
  page,
  tr,
}, testInfo) => {
  await open(page, '#/settings', 'ready')
  await page
    .getByRole('button', { name: tr('Edit: {name}', { name: tr("The website's address") }) })
    .click()
  await page.getByRole('radio', { name: tr('Use its own address') }).check()
  await page.getByRole('radio', { name: tr('Fixed address') }).check()
  await page
    .getByRole('textbox', { name: inContext(testInfo, 'Address', 'ip') })
    .fill('192.168.1.50')
  await expect(page.getByText(tr('No device is using this address right now'))).toBeVisible()
  await expect(page.getByText(tr('Changed'), { exact: true })).toBeVisible()
  const bar = page.getByRole('region', { name: tr('Changes not applied yet') })
  await expect(bar).toContainText(
    testInfo.project.use.locale === 'zh-TW'
      ? tr('{count} changes not applied yet:', { count: 1 })
      : '1 change not applied yet:',
  )
  await bar.getByRole('button', { name: tr('Apply the changes') }).click()

  const dialog = page.getByRole('alertdialog', {
    name:
      testInfo.project.use.locale === 'zh-TW'
        ? tr('Apply these {count} changes?', { count: 1 })
        : 'Apply this change?',
  })
  await expect(dialog).toContainText('192.168.1.50')
  await dialog.getByRole('button', { name: tr('Cancel') }).click()
  await expect(dialog).toHaveCount(0)
  await bar.getByRole('button', { name: tr('Apply the changes') }).click()
  await dialog.getByRole('button', { name: tr('Apply the changes') }).click()

  await expect(page).toHaveURL(/#\/jobs\//)
  await expect(page.getByRole('heading', { name: tr('The changes are applied') })).toBeVisible(slow)
  await expect(
    page.getByText(tr('The previous address no longer opens; tell your family the new one.'), {
      exact: false,
    }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://192.168.1.50:8484',
  )
  await page.getByRole('link', { name: tr('Back to the settings') }).click()
  await page
    .getByRole('navigation', { name: tr('Places') })
    .getByRole('link', { name: tr('Status') })
    .click()
  await expect(
    page.getByText(
      tr("Its own fixed address, apart from the NAS's {address}.", { address: '192.168.1.20' }),
    ),
  ).toBeVisible()
})

test('will not apply a port on the NAS another container uses, and discards the change', async ({
  page,
  tr,
}) => {
  await open(page, '#/settings', 'ready', 'port-8090-taken')
  await page.getByRole('button', { name: tr('Edit: {name}', { name: tr('Port mapping') }) }).click()
  await page.getByRole('textbox', { name: tr('Website: port on the NAS') }).fill('8090')
  await expect(
    page.getByText(
      tr('The container {name} uses this port. Choose another one.', { name: 'media-server' }),
    ),
  ).toBeVisible()
  const bar = page.getByRole('region', { name: tr('Changes not applied yet') })
  await bar.getByRole('button', { name: tr('Apply the changes') }).click({ force: true })
  await expect(page.getByRole('textbox', { name: tr('Website: port on the NAS') })).toBeFocused()
  await expect(bar).toContainText(tr('Fix the fields marked in red to apply the changes'))
  await bar.getByRole('button', { name: tr('Cancel the changes') }).click()
  await expect(page.getByRole('region', { name: tr('Changes not applied yet') })).toHaveCount(0)
  await expect(page.getByText(tr('Changed'), { exact: true })).toHaveCount(0)
})

test('switches back to the previous settings when the new ones do not work', async ({
  page,
  tr,
}) => {
  await open(page, '#/settings', 'ready', 'fail-apply')
  await page.getByRole('button', { name: tr('Edit: {name}', { name: tr('NAS user') }) }).click()
  await page.getByRole('combobox', { name: tr('Run as') }).selectOption('ming')
  await page
    .getByRole('region', { name: tr('Changes not applied yet') })
    .getByRole('button', { name: tr('Apply the changes') })
    .click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: tr('Apply the changes') })
    .click()
  const alert = page.getByRole('alert')
  await expect(
    alert.getByText(tr("The changes weren't applied; the previous settings are back")),
  ).toBeVisible(slow)
  await expect(alert).toContainText(
    tr('The website is still at {url}', { url: 'http://127.0.0.1:8484' }),
  )
  await page.getByRole('link', { name: tr('Back to the settings') }).click()
  await expect(
    page
      .getByText(tr('{name} (UID {uid}, GID {gid})', { name: 'photos', uid: 1001, gid: 100 }))
      .first(),
  ).toBeVisible()
})

test('changes a folder through the browser and undoes it', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page.getByRole('button', { name: tr('Edit: {name}', { name: tr('Cache') }) }).click()
  await page
    .getByRole('button', { name: tr('Choose folder: {label}', { label: tr('Cache') }) })
    .click()
  await page
    .getByRole('navigation', { name: tr('Current location') })
    .getByRole('button', { name: 'Container', exact: true })
    .click()
  await page.getByRole('button', { name: 'homebridge', exact: true }).click()
  await page.getByRole('button', { name: tr('Choose “{name}”', { name: 'homebridge' }) }).click()
  await expect(page.getByRole('textbox', { name: tr('Cache'), exact: true })).toHaveValue(
    '/share/Container/homebridge',
  )
  await expect(page.getByText(tr('Changed'), { exact: true })).toBeVisible()
  await page.getByRole('button', { name: tr('Undo: {name}', { name: tr('Cache') }) }).click()
  await expect(page.getByText(tr('Changed'), { exact: true })).toHaveCount(0)
})

test('adds a certificate folder and another folder in one apply', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page
    .getByRole('button', {
      name: tr('{action}: {name}', {
        action: tr('Enter a folder'),
        name: tr('HTTPS certificate folder'),
      }),
    })
    .click()
  await page
    .getByRole('textbox', { name: tr('HTTPS certificate folder'), exact: true })
    .fill('/share/Web/certs/photos.example.com')
  await page.getByRole('button', { name: tr('Add another folder') }).click()
  await page.getByRole('button', { name: tr('Open {name}', { name: 'Public' }) }).click()
  await page.getByRole('button', { name: 'scan-inbox', exact: true }).click()
  await page.getByRole('button', { name: tr('Choose “{name}”', { name: 'scan-inbox' }) }).click()
  const bar = page.getByRole('region', { name: tr('Changes not applied yet') })
  await expect(bar).toContainText(tr('{count} changes not applied yet:', { count: 2 }))
  await bar.getByRole('button', { name: tr('Apply the changes') }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: tr('Apply the changes') })
    .click()
  await expect(page.getByRole('heading', { name: tr('The changes are applied') })).toBeVisible(slow)
  await page.getByRole('link', { name: tr('Back to the settings') }).click()
  await expect(page.getByText('/share/Public/scan-inbox').first()).toBeVisible()
  await expect(page.getByText('/share/Web/certs/photos.example.com').first()).toBeVisible()
})

test('removes the container and keeps the folders for the next install', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page.getByRole('button', { name: tr('Remove the container'), exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: tr('Remove the container?') })
  await expect(dialog).toContainText(
    tr(
      'The website and syncs stop and the container is deleted. The data, cache, backup and other folders stay as they are; installing again with the same folders carries on where it left off.',
    ),
  )
  await dialog.getByRole('button', { name: tr('Remove the container') }).click()
  await expect(page.getByRole('heading', { name: tr('Where things go on the NAS') })).toBeVisible(
    slow,
  )
  await expect(
    page.getByText(
      tr(
        'These are the folders of the container that was removed. A new container continues with the data in them.',
      ),
    ),
  ).toBeVisible()
})

test('stops after a confirmation, then starts again', async ({ page, tr }) => {
  await open(page, '', 'ready')
  await page.getByRole('button', { name: tr('Stop'), exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: tr('Stop Vault for iCloud?') })
  await dialog.getByRole('button', { name: tr('Cancel') }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: tr('Stop'), exact: true })).toBeFocused()
  await page.getByRole('button', { name: tr('Stop'), exact: true }).click()
  await dialog.getByRole('button', { name: tr('Stop'), exact: true }).click()
  await expect(page.getByRole('button', { name: tr('Start'), exact: true })).toBeVisible(slow)
  await expect(page.getByText(tr('Stopped'), { exact: true }).first()).toBeVisible()
  await expect(page.getByText(tr('Once started, the website is here'))).toBeVisible()
  await page.getByRole('button', { name: tr('Start'), exact: true }).click()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toBeVisible(slow)
  await expect(page.getByText(tr('Running'), { exact: true })).toBeVisible()
})

test('restarts the container', async ({ page, tr }) => {
  await open(page, '', 'ready')
  await page.getByRole('button', { name: tr('Restart'), exact: true }).click()
  await expect(page.getByRole('button', { name: tr('Restart'), exact: true })).toBeEnabled(slow)
})

test('shows the log, only its errors, and downloads it', async ({ page, tr }) => {
  await open(page, '#/log', 'ready')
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
    tr('The container stopped by itself (exit code {code}).', { code: 3 }),
  )
  await expect(page.getByText('ERROR /icloud is not writable by uid 1001')).toBeVisible()
})

test('follows the change of ports the website asks for', async ({ page, tr }) => {
  await open(page, '#/jobs/j0001', 'ready', 'job-ports')
  await expect(page.getByRole('heading', { name: tr('Changing the ports') })).toBeVisible()
  await expect(page.getByText(tr('Asked for on the Vault for iCloud website'))).toBeVisible()
  await expect(
    page.getByText(
      tr('Website {fromHttp} → {http}, HTTPS {fromHttps} → {https}', {
        fromHttp: 8484,
        http: 8484,
        fromHttps: 8485,
        https: 9443,
      }),
    ),
  ).toBeVisible()
})

test('says the router changed the address, and how to keep it', async ({ page, tr }) => {
  await open(page, '', 'ready', 'moved')
  await expect(page.getByText(tr('The router changed the address'))).toBeVisible()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://192.168.1.57',
  )
  await page.getByRole('button', { name: tr('Got it') }).click()
  await expect(page.getByText(tr('The router changed the address'))).toHaveCount(0)
})
