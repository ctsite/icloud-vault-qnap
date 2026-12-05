import type { Page, TestInfo } from '@playwright/test'

import { enT, expect, open, tabTo, test, zhT, type Translate } from './fixtures'

const slow = { timeout: 20_000 }

function folder(page: Page, tr: Translate, name: string) {
  return page.getByRole('textbox', { name: tr(name), exact: true })
}

/** A text with a context (`Address_ip`): its own entry in Chinese, the English otherwise. */
function inContext(testInfo: TestInfo, english: string, context: string): string {
  return testInfo.project.use.locale === 'zh-TW' ? zhT(`${english}_${context}`) : enT(english)
}

async function toNetwork(page: Page, tr: Translate) {
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByRole('textbox', { name: tr('Website: port on the NAS') })).toBeVisible()
}

test('installs with the keyboard alone', async ({ page, tr }, testInfo) => {
  await open(page, '', 'fresh')
  await expect(page.getByRole('heading', { name: tr('Where things go on the NAS') })).toBeVisible()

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
  await expect(folder(page, tr, 'Data')).toHaveValue('/share/Archive/Backups')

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

  // The run-as user is chosen with the folders.
  const user = page.getByRole('combobox', { name: tr('Run as') })
  await tabTo(page, user)
  await page.keyboard.type('m')
  await expect(user).toHaveValue('ming')

  await tabTo(page, page.getByRole('button', { name: tr('Next') }))
  await page.keyboard.press('Enter')

  // The network: the NAS's address, with another port on the NAS.
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toBeFocused()
  await expect(title).toHaveText(inContext(testInfo, "The website's address", 'step'))
  const port = page.getByRole('textbox', { name: tr('Website: port on the NAS') })
  await tabTo(page, port)
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('8090')
  await expect(page.getByText(tr('This port is free')).first()).toBeVisible()
  await expect(page.getByText('127.0.0.1:8090').first()).toBeVisible()
  await tabTo(page, page.getByRole('button', { name: tr('Next') }))
  await page.keyboard.press('Enter')

  // The summary, then install.
  await expect(page.getByRole('heading', { name: tr('Check, then install') })).toBeFocused()
  await expect(page.getByText('/share/Archive/Backups', { exact: true })).toBeVisible()
  await expect(
    page.getByText(
      tr("NAS {a} maps to the website's {b}, NAS {c} maps to HTTPS's {d}", {
        a: 8090,
        b: 8484,
        c: 8485,
        d: 8485,
      }),
    ),
  ).toBeVisible()
  await expect(
    page.getByText(tr('{name} (UID {uid}, GID {gid})', { name: 'ming', uid: 1002, gid: 100 })),
  ).toBeVisible()
  await tabTo(page, page.getByRole('button', { name: tr('Install and start') }))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/jobs\//)
  await expect(page.getByText(tr('Vault for iCloud is installed'))).toBeVisible(slow)
  await expect(page.getByText('7KQ2-RM9X-HN3S', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://127.0.0.1:8090',
  )
})

test('refuses folders outside /share, chosen twice or inside each other', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await folder(page, tr, 'Data').fill('/etc/config')
  await folder(page, tr, 'Cache').fill('/share/.qpkg/cache')
  await folder(page, tr, 'Backup folder').fill('/share/Container/icloud-vault')
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(folder(page, tr, 'Data')).toBeFocused()
  await expect(folder(page, tr, 'Data')).toHaveAttribute('aria-invalid', 'true')
  await expect(
    page.getByText(tr('Only folders under {path} can be used', { path: '/share' })),
  ).toBeVisible()
  await expect(page.getByText(tr("System folders can't be used"))).toBeVisible()

  await folder(page, tr, 'Data').fill('/share/Container/icloud-vault/data')
  await folder(page, tr, 'Cache').fill('/share/Container/icloud-vault/data/')
  await expect(page.getByText(tr('The same folder is chosen twice')).first()).toBeVisible()
  await folder(page, tr, 'Cache').fill('/share/Container/cache')
  await expect(
    page.getByText(tr("A chosen folder can't be inside another chosen folder")).first(),
  ).toBeVisible()
  // Marked as unavailable, yet it still answers: it shows where the problem is.
  await page.getByRole('button', { name: tr('Next') }).click({ force: true })
  // Refused: the focus goes to the first field in error.
  await expect(folder(page, tr, 'Data')).toBeFocused()

  await folder(page, tr, 'Backup folder').fill('/share/Photos/iCloud')
  await toNetwork(page, tr)
})

test('adds a backup folder and makes a new folder for it', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await page.getByRole('button', { name: tr('Add another backup folder') }).click()
  await page.getByRole('button', { name: tr('Open {name}', { name: 'Archive' }) }).click()
  await page.getByRole('button', { name: tr('New folder'), exact: true }).click()
  await page.getByLabel(tr('New folder in {name}', { name: 'Archive' })).fill('Mum')
  await page.getByRole('button', { name: tr('Create'), exact: true }).click()
  await expect(page.getByRole('button', { name: 'Mum', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByRole('button', { name: tr('Choose “{name}”', { name: 'Mum' }) }).click()
  await expect(
    page.getByRole('textbox', { name: tr('Backup folder {number}', { number: 2 }) }),
  ).toHaveValue('/share/Archive/Mum')
  await page
    .getByRole('button', { name: tr('Remove backup folder {number}', { number: 1 }) })
    .click()
  await expect(folder(page, tr, 'Backup folder')).toHaveValue('/share/Archive/Mum')
  await toNetwork(page, tr)
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByText('/share/Archive/Mum', { exact: true })).toBeVisible()
})

test('refuses a port on the NAS that QTS uses, one below 1024, or the same twice', async ({
  page,
  tr,
}) => {
  await open(page, '', 'fresh')
  await toNetwork(page, tr)
  const port = page.getByRole('textbox', { name: tr('Website: port on the NAS') })
  await port.fill('8080')
  await expect(
    page.getByText(tr("QTS's own pages use this port. Choose another one.")),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(port).toBeFocused()
  await port.fill('80')
  await expect(
    page.getByText(
      tr('The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.'),
    ),
  ).toBeVisible()
  await port.fill('8485')
  await expect(
    page.getByText(tr("The website and HTTPS can't use the same port on the NAS.")).first(),
  ).toBeVisible()
  await port.fill('8484')
  await expect(page.getByText(tr('This port is free')).first()).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByRole('button', { name: tr('Install and start') })).toBeVisible()
  // "Edit" goes back to the step with the field.
  await page.getByRole('button', { name: tr('Edit the network') }).click()
  await expect(port).toHaveValue('8484')
})

test('installs with a fixed address of its own, once no device answers at it', async ({
  page,
  tr,
}, testInfo) => {
  await open(page, '', 'fresh')
  await toNetwork(page, tr)
  await page.getByRole('radio', { name: tr('Use its own address') }).check()
  await page.getByRole('radio', { name: tr('Fixed address') }).check()
  const address = page.getByRole('textbox', { name: inContext(testInfo, 'Address', 'ip') })
  await address.fill('192.168.1.40')
  await expect(
    page.getByText(
      tr('A device is using this address right now (MAC address {mac}). Choose another one.', {
        mac: 'a4:83:e7:12:9c:01',
      }),
    ),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: tr('Check again') })).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(address).toBeFocused()
  await address.fill('192.168.1.20')
  await expect(
    page.getByText(
      tr("This is the NAS's own address. To share it, choose “Use the NAS's address” instead."),
    ),
  ).toBeVisible()
  // Its own address: the web's own ports, and no number after the address.
  await expect(page.getByRole('textbox', { name: tr('Website'), exact: true })).toHaveValue('80')
  // Next while the address is still being checked goes on once the check answers.
  await address.fill('192.168.1.50')
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(
    page.getByText(tr('Its own address, fixed at {address}', { address: '192.168.1.50' })),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Install and start') }).click()
  await expect(page.getByText(tr('Vault for iCloud is installed'))).toBeVisible(slow)
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://192.168.1.50',
  )
})

test('installs with an address from the router, and shows the MAC address to reserve', async ({
  page,
  tr,
}) => {
  await open(page, '', 'fresh')
  await toNetwork(page, tr)
  await page.getByRole('radio', { name: tr('Use its own address') }).check()
  await expect(page.getByRole('radio', { name: tr('Automatic (DHCP)') })).toBeChecked()
  await expect(
    page.getByText(
      tr(
        'To keep it from changing, reserve the address in your router for this MAC address: {mac}',
        {
          mac: '02:42:5e:7a:21:0c',
        },
      ),
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByText(tr('Its own address, from the router (DHCP)'))).toBeVisible()
  await page.getByRole('button', { name: tr('Install and start') }).click()
  await expect(page.getByText(tr('Get an address from the router')).first()).toBeVisible()
  await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
    'href',
    'http://192.168.1.57',
    { timeout: 90_000 },
  )
})

test('reads certificates and another folder, read-only', async ({ page, tr }) => {
  await open(page, '', 'fresh')
  await folder(page, tr, 'HTTPS certificate folder').fill('/share/Web/certs/photos.example.com')
  await expect(
    page.getByText(
      tr(
        'Found {count} certificate or key files, such as {fileName}; the run-as user {user} can read them.',
        { count: 3, fileName: 'fullchain.pem', user: 'photos' },
      ),
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: tr('Add another folder') }).click()
  await page.getByRole('button', { name: tr('Open {name}', { name: 'Public' }) }).click()
  await page.getByRole('button', { name: 'scan-inbox', exact: true }).click()
  await page.getByRole('button', { name: tr('Choose “{name}”', { name: 'scan-inbox' }) }).click()
  const place = page.getByRole('textbox', { name: tr('Place inside Vault for iCloud') })
  await expect(place).toHaveValue('/mnt/scan-inbox')
  await expect(page.getByRole('switch', { name: tr('Read-only') })).toBeChecked()
  // A place Vault for iCloud keeps for itself.
  await place.fill('/data/inbox')
  await expect(place).toHaveAttribute('aria-invalid', 'true')
  await place.fill('/mnt/scan-inbox')
  await expect(place).not.toHaveAttribute('aria-invalid', 'true')
  await toNetwork(page, tr)
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByText('/share/Web/certs/photos.example.com').first()).toBeVisible()
  await expect(page.getByText('/share/Public/scan-inbox').first()).toBeVisible()
})

test('says why the install failed and goes back to the same settings', async ({ page, tr }) => {
  await open(page, '', 'fresh', 'fail-install-port')
  await toNetwork(page, tr)
  await expect(page.getByText(tr('This port is free')).first()).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await page.getByRole('button', { name: tr('Install and start') }).click()
  const alert = page.getByRole('alert')
  await expect(alert.getByText(tr("The install didn't finish"))).toBeVisible(slow)
  await expect(alert).toContainText(
    tr('Something else on the NAS took port {port} in the meantime.', { port: 8484 }),
  )
  await expect(page.getByText(/port is already allocated/)).toBeVisible()
  await alert.getByRole('link', { name: tr('Back to the install settings') }).click()
  await expect(
    page.getByText(
      tr(
        "These are the settings of the install that didn't finish. Change what the error was about, then install again.",
      ),
    ),
  ).toBeVisible()
  await expect(folder(page, tr, 'Data')).toHaveValue('/share/Container/icloud-vault/data')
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
        { version: '1.3.2' },
      ),
    ),
  ).toBeVisible()
  await toNetwork(page, tr)
  await expect(page.getByText(tr('This port is free')).first()).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await page.getByRole('button', { name: tr('Install and start') }).click()
  // The data already has an administrator: no setup code.
  await expect(
    page.getByRole('heading', { name: tr('Vault for iCloud {version}', { version: '1.3.2' }) }),
  ).toBeVisible(slow)
  await expect(
    page.getByRole('heading', { name: tr('The website has no administrator yet') }),
  ).toHaveCount(0)
})

/** Why an install pulls the version built into the package, one sentence for each reason. */
const fallbacks = {
  unchecked:
    "GitHub hasn't answered yet, so the install uses {version}, the version built into this package.",
  unreachable:
    "GitHub couldn't be reached, so the install uses {version}, the version built into this package.",
  rateLimited:
    "GitHub's rate limit was reached, so the install uses {version}, the version built into this package.",
  noneFits:
    'No release on GitHub runs with this package, so the install uses {version}, the version built into it.',
}

async function expectNoFallback(page: Page, tr: Translate, version: string) {
  for (const sentence of Object.values(fallbacks)) {
    await expect(page.getByText(tr(sentence, { version }))).toHaveCount(0)
  }
}

/** From the first step to the summary, with the suggested folders and network. */
async function toSummary(page: Page, tr: Translate) {
  await toNetwork(page, tr)
  await expect(page.getByText(tr('This port is free')).first()).toBeVisible()
  await page.getByRole('button', { name: tr('Next') }).click()
  await expect(page.getByRole('heading', { name: tr('Check, then install') })).toBeVisible()
}

test('installs the newest release this package can run', async ({ page, tr }) => {
  // GitHub has 1.4.0, outside the versions this package runs: 1.3.3 is the newest that fits.
  await open(page, '', 'fresh', 'install-newest-out-of-range')
  await toSummary(page, tr)
  const version = page.getByText(tr('Vault for iCloud {version}', { version: '1.3.3' }), {
    exact: true,
  })
  await expect(version).toBeVisible()
  await expectNoFallback(page, tr, '1.3.3')
  await page.getByRole('button', { name: tr('Install and start') }).click()
  await expect(
    page.getByRole('heading', {
      name: tr('Installing Vault for iCloud {version}', { version: '1.3.3' }),
    }),
  ).toBeVisible()
  await expect(page.getByText(tr('Vault for iCloud is installed'))).toBeVisible(slow)
  await expect(
    page.getByRole('heading', { name: tr('Vault for iCloud {version}', { version: '1.3.3' }) }),
  ).toBeVisible()
})

test('passes over a release that needs a newer package', async ({ page, tr }) => {
  await open(page, '', 'fresh', 'install-needs-package')
  await toSummary(page, tr)
  await expect(
    page.getByText(tr('Vault for iCloud {version}', { version: '1.3.3' }), { exact: true }),
  ).toBeVisible()
  await expectNoFallback(page, tr, '1.3.3')
})

test('installs the version built into the package when GitHub cannot be asked', async ({
  page,
  tr,
}) => {
  const cases: [string, string][] = [
    ['install-github-down', fallbacks.unreachable],
    ['install-rate-limited', fallbacks.rateLimited],
    ['install-none-fits', fallbacks.noneFits],
  ]
  for (const [tweak, why] of cases) {
    await open(page, '', 'fresh', tweak)
    await toSummary(page, tr)
    await expect(
      page.getByText(tr('Vault for iCloud {version}', { version: '1.3.2' }), { exact: true }),
    ).toBeVisible()
    await expect(page.getByText(tr(why, { version: '1.3.2' }))).toBeVisible()
  }
  await page.getByRole('button', { name: tr('Install and start') }).click()
  await expect(
    page.getByRole('heading', {
      name: tr('Installing Vault for iCloud {version}', { version: '1.3.2' }),
    }),
  ).toBeVisible()
})

test('installs only the version it showed', async ({ page, tr }) => {
  // Another check brings 1.3.4 in just as Install is pressed.
  await open(page, '', 'fresh', 'install-version-changes')
  await toSummary(page, tr)
  const shown = (version: string) =>
    page.getByText(tr('Vault for iCloud {version}', { version }), { exact: true })
  await expect(shown('1.3.2')).toBeVisible()
  const install = page.getByRole('button', { name: tr('Install and start') })
  await install.click()
  await expect(page.getByRole('alert')).toHaveText(
    tr('The version to install is now {version}. Check it, then install again.', {
      version: '1.3.4',
    }),
  )
  await expect(shown('1.3.4')).toBeVisible()
  await expect(page).not.toHaveURL(/#\/jobs\//)
  await install.click()
  await expect(
    page.getByRole('heading', {
      name: tr('Installing Vault for iCloud {version}', { version: '1.3.4' }),
    }),
  ).toBeVisible()
})

test('waits for GitHub at most 15 seconds', async ({ page, tr }) => {
  await page.clock.install()
  await open(page, '', 'fresh', 'install-checking')
  await toSummary(page, tr)
  const install = page.getByRole('button', { name: tr('Install and start') })
  await expect(
    page.getByText(tr('Checking for the newest version…'), { exact: true }),
  ).toBeVisible()
  await expect(install).toBeDisabled()
  await page.clock.fastForward(15_000)
  await expect(page.getByText(tr(fallbacks.unchecked, { version: '1.3.2' }))).toBeVisible()
  await expect(install).toBeEnabled()
  // The answer that comes later still counts: GitHub's 1.3.2, without the sentence.
  await page.clock.fastForward(60_000)
  await expect(page.getByText(tr(fallbacks.unchecked, { version: '1.3.2' }))).toHaveCount(0)
})

test('refuses a data folder last run by a newer version', async ({ page, tr }) => {
  await open(page, '', 'fresh', 'install-data-newer')
  await toSummary(page, tr)
  await page.getByRole('button', { name: tr('Install and start') }).click()
  await expect(page.getByRole('heading', { name: tr('Where things go on the NAS') })).toBeVisible()
  await expect(folder(page, tr, 'Data')).toHaveAttribute('aria-invalid', 'true')
  await expect(
    page.getByText(
      tr(
        'This folder holds data of Vault for iCloud {version}, newer than {installs}, the newest version this package can install. Install a newer package first, or choose another folder.',
        { version: '1.3.5', installs: '1.3.2' },
      ),
    ),
  ).toBeVisible()
})
