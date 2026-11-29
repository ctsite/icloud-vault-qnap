import { expect, goToHash, open, test } from './fixtures'

const slow = { timeout: 20_000 }

/**
 * The domain name: saved at once from the settings without creating the
 * container again, chosen in the install, and what the page opens and says
 * with it.
 */

test('saves a name at once, without creating the container again, and opens the website by it', async ({
  page,
  tr,
}) => {
  await open(page, '#/settings', 'ready')
  const row = page.locator('#row-domain')
  await expect(row).toContainText(tr('None; the address is used'))
  await row
    .getByRole('button', {
      name: tr('{action}: {name}', { action: tr('Enter a name'), name: tr('Domain name') }),
    })
    .click()
  const field = page.getByRole('textbox', { name: tr('Domain name') })
  await field.fill('Photos.Example.com')
  await expect(row.getByText(tr('Points to Vault for iCloud'))).toBeVisible()
  await expect(row).toContainText('http://photos.example.com:8484')
  await expect(page.getByRole('region', { name: tr('Changes not applied yet') })).toHaveCount(0)
  await field.press('Enter')
  await expect(page.getByText(tr('The domain name is saved'))).toBeVisible()
  await expect(field).toHaveCount(0)
  await expect(row).toContainText('photos.example.com')
  await expect(row.getByText(tr('Points to Vault for iCloud'))).toBeVisible()
  await expect(page.getByText(tr('Changed'), { exact: true })).toHaveCount(0)
  await expect(
    page.getByText(
      tr('Changes to {name} the next time the container is created', {
        name: 'photos.example.com',
      }),
    ),
  ).toBeVisible()

  await goToHash(page, '#/')
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://photos.example.com:8484',
  )
  await expect(
    page.getByText(
      tr('The address uses the name you set; it points to Vault for iCloud ({address}).', {
        address: '192.168.1.20',
      }),
    ),
  ).toBeVisible()
  await expect(
    page.getByText(
      tr('The domain name is {name}; this page opens the website with it', {
        name: 'photos.example.com',
      }),
    ),
  ).toBeVisible()

  // Cleared: the address again.
  await goToHash(page, '#/settings')
  await row.getByRole('button', { name: tr('Edit: {name}', { name: tr('Domain name') }) }).click()
  await field.fill('')
  await row.getByRole('button', { name: tr('Save') }).click()
  await expect(page.getByText(tr('The domain name is removed'))).toBeVisible()
  await expect(row).toContainText(tr('None; the address is used'))
})

test('keeps the changes not applied yet when a name is saved', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready')
  await page.getByRole('button', { name: tr('Edit: {name}', { name: tr('NAS user') }) }).click()
  await page.getByRole('combobox', { name: tr('Run as') }).selectOption('ming')
  const bar = page.getByRole('region', { name: tr('Changes not applied yet') })
  await expect(bar).toBeVisible()
  const row = page.locator('#row-domain')
  await row
    .getByRole('button', {
      name: tr('{action}: {name}', { action: tr('Enter a name'), name: tr('Domain name') }),
    })
    .click()
  await page.getByRole('textbox', { name: tr('Domain name') }).fill('album.example.com')
  await expect(row.getByText(tr('Points to another address'), { exact: true })).toBeVisible()
  await row.getByRole('button', { name: tr('Save') }).click()
  await expect(page.getByText(tr('The domain name is saved'))).toBeVisible()
  await expect(bar).toBeVisible()
  await expect(page.getByText(tr('Changed'), { exact: true })).toHaveCount(1)

  // Applying them makes a container that takes the name as its host name, and "Open" uses it.
  await bar.getByRole('button', { name: tr('Apply the changes') }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: tr('Apply the changes') })
    .click()
  await expect(page.getByRole('heading', { name: tr('The changes are applied') })).toBeVisible(slow)
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://album.example.com:8484',
  )
  await page.getByRole('link', { name: tr('Back to the settings') }).click()
  await expect(page.locator('#row-domain')).toContainText('album.example.com')
  await expect(
    page.getByText(
      tr('Changes to {name} the next time the container is created', {
        name: 'album.example.com',
      }),
    ),
  ).toHaveCount(0)
})

test('will not save a name that is not one, and cancels without saving', async ({ page, tr }) => {
  await open(page, '#/settings', 'ready', 'domain')
  const row = page.locator('#row-domain')
  await row.getByRole('button', { name: tr('Edit: {name}', { name: tr('Domain name') }) }).click()
  const field = page.getByRole('textbox', { name: tr('Domain name') })
  await expect(field).toHaveValue('photos.example.com')
  await field.fill('192.168.1.50')
  await expect(
    page.getByText(
      tr('This is an address, not a name. Enter a name, for example photos.example.com.'),
    ),
  ).toBeVisible()
  await row.getByRole('button', { name: tr('Save') }).click()
  await expect(field).toBeFocused()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await row.getByRole('button', { name: tr('Cancel') }).click()
  await expect(field).toHaveCount(0)
  await expect(row).toContainText('photos.example.com')
})

test('says what to change when the name points elsewhere, and opens the website by its address', async ({
  page,
  tr,
}) => {
  await open(page, '', 'ready', 'domain-elsewhere')
  await expect(
    page.getByText(
      tr(
        "The address uses the name you set, but it points to {at} now, not to Vault for iCloud's {address}, so the address may not open the website.",
        { at: '192.168.1.8', address: '192.168.1.20' },
      ),
      { exact: false },
    ),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: tr('Open by the address') })).toHaveAttribute(
    'href',
    'http://127.0.0.1:8484',
  )
  await page.getByRole('button', { name: tr('Change the settings') }).click()
  await expect(page).toHaveURL(/#\/settings\/domain$/)
  const row = page.locator('#row-domain')
  await expect(page.getByRole('textbox', { name: tr('Domain name') })).toHaveValue(
    'photos.example.com',
  )
  await expect(
    row.getByText(
      tr('{name} points to {at} now; the website is at {address}.', {
        name: 'photos.example.com',
        at: '192.168.1.8',
        address: '192.168.1.20',
      }),
      { exact: false },
    ),
  ).toBeVisible()
})

test('installs with a name, and opens the website by it when it is done', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await page.getByRole('button', { name: tr('Next') }).click()
  const more = page.getByRole('button', { name: tr('Have a domain of your own?') })
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  const field = page.getByRole('textbox', { name: tr('Domain name') })
  await field.fill('family.example.com')
  await expect(page.getByText(tr('This name is not found'))).toBeVisible()
  await expect(page.getByRole('button', { name: tr('Copy the record') })).toBeVisible()
  await expect(page.locator('figure')).toContainText('http://family.example.com:8484')
  // Closed again, the name is not used; open, it is still there.
  await more.click()
  await expect(page.locator('figure')).not.toContainText('family.example.com')
  await more.click()
  await expect(field).toHaveValue('family.example.com')
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByRole('button', { name: tr('Edit the domain name') })).toBeVisible()
  await expect(page.getByRole('main')).toContainText('http://family.example.com:8484')
  await page.getByRole('button', { name: tr('Install and start') }).click()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://family.example.com:8484',
    slow,
  )
  await goToHash(page, '#/settings')
  await expect(page.locator('#row-domain')).toContainText('family.example.com')
  await expect(page.locator('#row-domain')).toContainText(
    tr('Not found; press “Edit” to see which record to add'),
  )
})

test('compares the name with an address the router has not given yet', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await page.getByRole('button', { name: tr('Next') }).click()
  await page.getByRole('radio', { name: tr('Use its own address') }).check()
  await page.getByRole('button', { name: tr('Have a domain of your own?') }).click()
  await page.getByRole('textbox', { name: tr('Domain name') }).fill('photos.example.com')
  await expect(
    page.getByText(
      tr(
        'It points to {at} now. After the install, point it to the address the router gives; the status page shows that address and whether the name points to it.',
        { at: '192.168.1.20' },
      ),
    ),
  ).toBeVisible()
  await expect(
    page.getByText(
      tr(
        'The router chooses the address; the status page shows it after the install. Point the name to it then.',
      ),
    ),
  ).toBeVisible()
  // A fixed address not typed in full yet is nothing to compare with.
  await page.getByRole('radio', { name: tr('Fixed address') }).check()
  await expect(page.getByText(tr('This name is found'))).toHaveCount(0)
  await page.locator('input[id$="-ip"]').fill('192.168.1')
  await expect(page.getByText(tr('Looking the name up…'))).toHaveCount(0)
  await page.locator('input[id$="-ip"]').fill('192.168.1.50')
  await expect(page.getByText(tr('Points to another address'), { exact: true })).toBeVisible()
  await expect(
    page.getByText(tr('The address opens it as well: {url}', { url: 'http://192.168.1.50' })),
  ).toBeVisible()
})
