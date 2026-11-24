import type { Page } from '@playwright/test'

import { expect, open, tabTo, test, type Translate } from './fixtures'

function dataField(page: Page, tr: Translate) {
  return page.getByRole('textbox', { name: `${tr('Data')} /data` })
}

function cacheField(page: Page, tr: Translate) {
  return page.getByRole('textbox', { name: `${tr('Cache')} /cache` })
}

function photoField(page: Page, tr: Translate, number: number, mount: string) {
  return page.getByRole('textbox', {
    name: tr('{label}, in the container {mount}', {
      label: tr('Photo folder {number}', { number }),
      mount,
    }),
  })
}

test('installs with the keyboard alone', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await expect(page.getByRole('heading', { name: tr('Install Vault for iCloud') })).toBeVisible()

  // The data folder, chosen in the folder browser.
  const browse = page.getByRole('button', {
    name: tr('Choose folder: {label}', { label: tr('Data') }),
  })
  await tabTo(page, browse)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: tr('Choose the data folder') })).toBeFocused()
  const archive = page.getByRole('button', { name: 'Archive', exact: true })
  await tabTo(page, archive)
  await page.keyboard.press('ArrowRight')
  const backups = page.getByRole('button', { name: 'Backups', exact: true })
  await expect(backups).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('button', { name: 'iCloud', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Space')
  await expect(backups).toHaveAttribute('aria-pressed', 'true')
  await tabTo(page, page.getByRole('button', { name: tr('Choose “{name}”', { name: 'Backups' }) }))
  await page.keyboard.press('Enter')
  await expect(browse).toBeFocused()
  await expect(dataField(page, tr)).toHaveValue('/share/Archive/Backups')

  // Escape closes the browser and gives the focus back.
  const browseCache = page.getByRole('button', {
    name: tr('Choose folder: {label}', { label: tr('Cache') }),
  })
  await tabTo(page, browseCache)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: tr('Choose the cache folder') })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: tr('Choose the cache folder') })).toHaveCount(0)
  await expect(browseCache).toBeFocused()

  await tabTo(page, page.getByRole('button', { name: tr('Next') }))
  await page.keyboard.press('Enter')

  // The port and the user.
  await expect(page.getByRole('heading', { name: tr('Install Vault for iCloud') })).toBeFocused()
  const port = page.getByRole('textbox', { name: tr('Port on the NAS') })
  await tabTo(page, port)
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('8090')
  await expect(page.getByText(tr('This port is free'))).toBeVisible()
  const user = page.getByRole('combobox', { name: tr('Run as') })
  await tabTo(page, user)
  await page.keyboard.type('m')
  await expect(user).toHaveValue('ming')
  await tabTo(page, page.getByRole('button', { name: tr('Next') }))
  await page.keyboard.press('Enter')

  // The summary, then create and start.
  await expect(page.getByText('/share/Archive/Backups → /data')).toBeVisible()
  await expect(page.getByText(tr('NAS {port} → container {port}', { port: 8090 }))).toBeVisible()
  await expect(
    page.getByText(tr('{name} (UID {uid}, GID {gid})', { name: 'ming', uid: 1002, gid: 100 })),
  ).toBeVisible()
  await tabTo(page, page.getByRole('button', { name: tr('Create and start') }))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/jobs\//)
  await expect(
    page.getByRole('heading', { name: tr('Vault for iCloud {version}', { version: '1.3.2' }) }),
  ).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByText('7KQ2-RM9X-HN3S', { exact: true })).toBeVisible()
  await expect(page.getByText(tr('Vault for iCloud is installed'))).toBeVisible()
})

test('refuses folders outside /share, chosen twice or inside each other', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await dataField(page, tr).fill('/etc/config')
  await cacheField(page, tr).fill('/share/.qpkg/cache')
  await photoField(page, tr, 1, '/photos').fill('/share/Container/icloud-vault')
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(dataField(page, tr)).toBeFocused()
  await expect(dataField(page, tr)).toHaveAttribute('aria-invalid', 'true')
  await expect(
    page.getByText(tr('Only folders under {path} can be used', { path: '/share' })),
  ).toBeVisible()
  await expect(page.getByText(tr("System folders can't be used"))).toBeVisible()

  await dataField(page, tr).fill('/share/Container/icloud-vault/data')
  await cacheField(page, tr).fill('/share/Container/icloud-vault/data/')
  await expect(page.getByText(tr('The same folder is chosen twice'))).toBeVisible()
  await cacheField(page, tr).fill('/share/Container/cache')
  await expect(
    page.getByText(tr("A chosen folder can't be inside another chosen folder")).first(),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  // Refused: the focus goes to the first field in error.
  await expect(dataField(page, tr)).toBeFocused()
  await expect(page.getByRole('textbox', { name: tr('Port on the NAS') })).toHaveCount(0)

  await photoField(page, tr, 1, '/photos').fill('/share/Photos/iCloud')
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByRole('textbox', { name: tr('Port on the NAS') })).toBeVisible()
})

test('adds a photo folder with its own container path, and makes a new folder', async ({
  page,
  tr,
}) => {
  await open(page, '', 'fresh')
  await page.getByRole('button', { name: tr('Add a photo folder') }).click()
  await expect(page.getByRole('heading', { name: tr('Choose a photo folder') })).toBeVisible()
  await page.getByRole('button', { name: tr('Open {name}', { name: 'Archive' }) }).click()
  await page.getByRole('button', { name: tr('New folder'), exact: true }).click()
  await page.getByLabel(tr('New folder in {name}', { name: 'Archive' })).fill('Mum')
  await page.getByRole('button', { name: tr('Create'), exact: true }).click()
  await expect(page.getByRole('button', { name: 'Mum', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByRole('button', { name: tr('Choose “{name}”', { name: 'Mum' }) }).click()
  await expect(photoField(page, tr, 2, '/photos2')).toHaveValue('/share/Archive/Mum')

  // A third, then the second goes: the third keeps /photos3.
  await page.getByRole('button', { name: tr('Add a photo folder') }).click()
  await page.getByRole('button', { name: tr('Close') }).click()
  await photoField(page, tr, 3, '/photos3').fill('/share/Public')
  await page
    .getByRole('button', { name: tr('Remove photo folder {number}', { number: 2 }) })
    .click()
  await expect(photoField(page, tr, 2, '/photos3')).toHaveValue('/share/Public')
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByText(tr('This port is free'))).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByText('/share/Public → /photos3')).toBeVisible()
})

test('refuses a port that QTS uses', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await page.getByRole('button', { name: tr('Next') }).click()
  const port = page.getByRole('textbox', { name: tr('Port on the NAS') })
  await port.fill('8080')
  await expect(page.getByText(tr('QTS uses this port'))).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(port).toBeFocused()
  await port.fill('80')
  await expect(
    page.getByText(tr('Enter a port from {min} to {max}', { min: 1024, max: 65535 })),
  ).toBeVisible()
  await port.fill('8484')
  await expect(page.getByText(tr('This port is free'))).toBeVisible()
  await page.getByRole('combobox', { name: tr('Run as') }).selectOption('admin')
  await expect(
    page.getByText(
      tr(
        'admin runs the service as root, with full access to the NAS. Choose a regular user unless you need that.',
      ),
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByRole('button', { name: tr('Create and start') })).toBeVisible()
  // "Change" goes back to the step with the field.
  await page.getByRole('button', { name: tr('Change the port') }).click()
  await expect(port).toHaveValue('8484')
})

test('says why the install failed and goes back to the same folders', async ({ page, tr }) => {
  await open(page, '', 'fresh', 'fail-install-port')
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByText(tr('This port is free'))).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await page.getByRole('button', { name: tr('Create and start') }).click()
  const alert = page.getByRole('alert')
  await expect(alert.getByText(tr("Vault for iCloud wasn't installed"))).toBeVisible({
    timeout: 15_000,
  })
  await expect(alert).toContainText(tr('Something else on the NAS took the port in the meantime.'))
  await expect(page.getByText(/port is already allocated/)).toBeVisible()
  await alert.getByRole('link', { name: tr('Back to the settings') }).click()
  await expect(
    page.getByText(
      tr(
        "These are the settings of the install that didn't finish. Change what the error was about, then create the container again.",
      ),
    ),
  ).toBeVisible()
  await expect(dataField(page, tr)).toHaveValue('/share/Container/icloud-vault/data')
})

test('offers the folders of a removed container, and says their data is used', async ({
  page,
  tr,
}) => {
  await open(page, '', 'reinstall')
  await expect(
    page.getByText(
      tr(
        'This folder already holds Vault for iCloud data (version {version}); the new container continues with it',
        {
          version: '1.3.2',
        },
      ),
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByText(tr('This port is free'))).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await page.getByRole('button', { name: tr('Create and start') }).click()
  // The data already has an administrator: no setup code.
  await expect(
    page.getByRole('heading', { name: tr('Vault for iCloud {version}', { version: '1.3.2' }) }),
  ).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    page.getByRole('heading', { name: tr('The website has no administrator yet') }),
  ).toHaveCount(0)
})
