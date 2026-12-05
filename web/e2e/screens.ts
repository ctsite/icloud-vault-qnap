import { expect, type Locator, type Page } from '@playwright/test'

import { goToHash, type Scenario, type Translate } from './fixtures'

/** One screen in one state: how to get there, and what proves it is ready. */
export interface Screen {
  name: string
  hash: string
  scenario: Scenario
  tweaks: string[]
  ready: (page: Page, tr: Translate) => Promise<void>
  /** A request fails on purpose (the NAS is out of reach). */
  offline?: boolean
}

function heading(page: Page, name: string): Locator {
  return page.getByRole('heading', { name, exact: true })
}

const job = '#/jobs/j0001'

/** Every screen and state of the page. */
export const screens: Screen[] = [
  // The status
  {
    name: 'status',
    hash: '',
    scenario: 'running',
    tweaks: [],
    ready: async (page, tr) => {
      await expect(page.getByText('7KQ2-RM9X-HN3S', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Upgrade everything') })).toBeVisible()
    },
  },
  {
    name: 'status-up-to-date',
    hash: '',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Up to date')).first()).toBeVisible()
      await expect(
        page.getByRole('heading', { name: tr('The website has no administrator yet') }),
      ).toHaveCount(0)
    },
  },
  {
    name: 'status-service-update',
    hash: '',
    scenario: 'ready',
    tweaks: ['service-update'],
    ready: async (page, tr) => {
      await expect(page.getByRole('button', { name: tr('Upgrade the service') })).toBeVisible()
    },
  },
  {
    name: 'status-package-update',
    hash: '',
    scenario: 'ready',
    tweaks: ['package-update'],
    ready: async (page, tr) => {
      await expect(page.getByRole('button', { name: tr('Upgrade the package') })).toBeVisible()
    },
  },
  {
    name: 'status-both-updates',
    hash: '',
    scenario: 'ready',
    tweaks: ['both-updates'],
    ready: async (page, tr) => {
      await expect(page.getByRole('button', { name: tr('Upgrade the service only') })).toBeEnabled()
    },
  },
  {
    name: 'status-check-failed',
    hash: '',
    scenario: 'ready',
    tweaks: ['check-failed'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('GitHub could not be reached'))).toBeVisible()
    },
  },
  {
    name: 'status-stopped',
    hash: '',
    scenario: 'ready',
    tweaks: ['stopped'],
    ready: async (page, tr) => {
      await expect(page.getByRole('button', { name: tr('Start'), exact: true })).toBeVisible()
    },
  },
  {
    name: 'status-exited',
    hash: '',
    scenario: 'ready',
    tweaks: ['exited'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Stopped with an error'), { exact: true })).toBeVisible()
    },
  },
  {
    name: 'status-starting',
    hash: '',
    scenario: 'ready',
    tweaks: ['starting'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Starting'), { exact: true })).toBeVisible()
    },
  },
  {
    name: 'status-unhealthy',
    hash: '',
    scenario: 'ready',
    tweaks: ['unhealthy'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Not responding'), { exact: true })).toBeVisible()
    },
  },
  {
    name: 'status-restarting',
    hash: '',
    scenario: 'ready',
    tweaks: ['restarting'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Restarting'), { exact: true })).toBeVisible()
    },
  },
  {
    name: 'status-long-paths',
    hash: '',
    scenario: 'ready',
    tweaks: ['long-paths'],
    ready: async (page) => {
      await expect(
        page.getByText('/share/Archive/iCloud/Family members with a very long folder name'),
      ).toBeVisible()
    },
  },
  {
    name: 'status-own-fixed',
    hash: '',
    scenario: 'ready',
    tweaks: ['own-fixed'],
    ready: async (page, tr) => {
      await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
        'href',
        'http://192.168.1.50',
      )
    },
  },
  {
    name: 'status-own-dhcp',
    hash: '',
    scenario: 'ready',
    tweaks: ['own-dhcp'],
    ready: async (page, tr) => {
      await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
        'href',
        'http://192.168.1.57',
      )
    },
  },
  {
    name: 'status-moved',
    hash: '',
    scenario: 'ready',
    tweaks: ['moved'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('The router changed the address'))).toBeVisible()
    },
  },
  {
    name: 'status-mapped',
    hash: '',
    scenario: 'ready',
    tweaks: ['mapped', 'more-folders'],
    ready: async (page) => {
      await expect(page.getByText('/share/Web/certs/photos.example.com').first()).toBeVisible()
    },
  },
  {
    name: 'status-name',
    hash: '',
    scenario: 'ready',
    tweaks: ['own-fixed', 'domain'],
    ready: async (page, tr) => {
      await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
        'href',
        'http://photos.example.com',
      )
      await expect(
        page.getByText(
          tr('The address uses the name you set; it points to Vault for iCloud ({address}).', {
            address: '192.168.1.50',
          }),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'status-name-elsewhere',
    hash: '',
    scenario: 'ready',
    tweaks: ['domain-elsewhere'],
    ready: async (page, tr) => {
      await expect(page.getByRole('link', { name: tr('Open by the address') })).toHaveAttribute(
        'href',
        'http://127.0.0.1:8484',
      )
      await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
        'href',
        'http://photos.example.com:8484',
      )
    },
  },
  {
    name: 'status-name-missing',
    hash: '',
    scenario: 'ready',
    tweaks: ['own-dhcp', 'domain-missing'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr('Add an A record in the DNS or the router that points it to {address}.', {
            address: '192.168.1.57',
          }),
          { exact: false },
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'status-name-unchecked',
    hash: '',
    scenario: 'ready',
    tweaks: ['domain-slow'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr(
            "The address uses the name you set, but the NAS's DNS did not answer just now, so whether it opens the website is not known.",
          ),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'status-name-moved',
    hash: '',
    scenario: 'ready',
    tweaks: ['moved', 'domain'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr('The name {name} needs to point to the new address too.', {
            name: 'photos.example.com',
          }),
          { exact: false },
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'status-name-long',
    hash: '',
    scenario: 'ready',
    tweaks: ['domain-long'],
    ready: async (page, tr) => {
      await expect(page.getByRole('link', { name: tr('Open Vault for iCloud') })).toHaveAttribute(
        'href',
        'http://family-photo-album.living-room-nas.home.example.com:8484',
      )
      await expect(page.getByText(tr('Looking the name up…'))).toHaveCount(0)
    },
  },
  {
    name: 'status-name-stopped',
    hash: '',
    scenario: 'ready',
    tweaks: ['domain', 'stopped'],
    ready: async (page, tr) => {
      await expect(page.getByRole('button', { name: tr('Start'), exact: true })).toBeVisible()
      await expect(page.getByText(tr('Once started, the website is here'))).toBeVisible()
    },
  },
  {
    name: 'status-stop-confirm',
    hash: '',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Stop'), exact: true }).click()
      await expect(
        page.getByRole('alertdialog', { name: tr('Stop Vault for iCloud?') }),
      ).toBeVisible()
    },
  },
  // The install
  {
    name: 'wizard-folders',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Where things go on the NAS'))).toBeVisible()
    },
  },
  {
    name: 'wizard-browser',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page
        .getByRole('button', {
          name: tr('Choose folder: {label}', { label: tr('Backup folder') }),
        })
        .click()
      await expect(
        page.getByRole('button', { name: tr('Choose “{name}”', { name: 'iCloud' }) }),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-errors',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('textbox', { name: tr('Data'), exact: true }).fill('/etc/config')
      await page
        .getByRole('textbox', { name: tr('Cache'), exact: true })
        .fill('/share/Photos/iCloud/cache')
      await page.getByRole('combobox', { name: tr('Run as') }).selectOption('admin')
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(
        page.getByText(tr('Only folders under {path} can be used', { path: '/share' })),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-more-folders',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page
        .getByRole('textbox', { name: tr('HTTPS certificate folder'), exact: true })
        .fill('/share/Web/certs/photos.example.com')
      await page.getByRole('button', { name: tr('Add another folder') }).click()
      await page.getByRole('button', { name: tr('Open {name}', { name: 'Public' }) }).click()
      await page.getByRole('button', { name: 'scan-inbox', exact: true }).click()
      await page
        .getByRole('button', { name: tr('Choose “{name}”', { name: 'scan-inbox' }) })
        .click()
      await expect(
        page.getByRole('textbox', { name: tr('Place inside Vault for iCloud') }),
      ).toHaveValue('/mnt/scan-inbox')
    },
  },
  {
    name: 'wizard-network',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free')).nth(1)).toBeVisible()
    },
  },
  {
    name: 'wizard-port-taken',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('textbox', { name: tr('Website: port on the NAS') }).fill('8080')
      await expect(
        page.getByText(tr("QTS's own pages use this port. Choose another one.")),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-own-dhcp',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await expect(page.getByRole('radio', { name: tr('Automatic (DHCP)') })).toBeChecked()
    },
  },
  {
    name: 'wizard-own-fixed',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await page.getByRole('radio', { name: tr('Fixed address') }).check()
      await page.locator('input[id$="-ip"]').fill('192.168.1.50')
      await expect(page.getByText(tr('No device is using this address right now'))).toBeVisible()
    },
  },
  {
    name: 'wizard-own-taken',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await page.getByRole('radio', { name: tr('Fixed address') }).check()
      await page.locator('input[id$="-ip"]').fill('192.168.1.40')
      await expect(page.getByRole('button', { name: tr('Check again') })).toBeVisible()
    },
  },
  {
    name: 'wizard-no-networks',
    hash: '',
    scenario: 'fresh',
    tweaks: ['no-networks'],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(
        page.getByText(
          tr(
            'The NAS has no virtual switch on a physical network for an own address. Check Network & Virtual Switch in QTS.',
          ),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-summary',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free')).nth(1)).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByRole('button', { name: tr('Install and start') })).toBeVisible()
    },
  },
  // What an install pulls: the newest release this package can run, or the built-in version and why.
  ...(
    [
      ['wizard-summary-newest', 'install-newest-fits', '1.3.4', null],
      ['wizard-summary-older', 'install-newest-out-of-range', '1.3.3', null],
      [
        'wizard-summary-unreachable',
        'install-github-down',
        '1.3.2',
        "GitHub couldn't be reached, so the install uses {version}, the version built into this package.",
      ],
      [
        'wizard-summary-rate-limited',
        'install-rate-limited',
        '1.3.2',
        "GitHub's rate limit was reached, so the install uses {version}, the version built into this package.",
      ],
      [
        'wizard-summary-none-fits',
        'install-none-fits',
        '1.3.2',
        'No release on GitHub runs with this package, so the install uses {version}, the version built into it.',
      ],
    ] as const
  ).map(([name, tweak, version, why]): Screen => ({
    name,
    hash: '',
    scenario: 'fresh',
    tweaks: [tweak],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free')).nth(1)).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(
        page.getByText(tr('Vault for iCloud {version}', { version }), { exact: true }),
      ).toBeVisible()
      if (why) await expect(page.getByText(tr(why, { version }))).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Install and start') })).toBeEnabled()
    },
  })),
  {
    name: 'wizard-summary-checking',
    hash: '',
    scenario: 'fresh',
    tweaks: ['install-checking'],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free')).nth(1)).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(
        page.getByText(tr('Checking for the newest version…'), { exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Install and start') })).toBeDisabled()
    },
  },
  {
    name: 'wizard-version-changed',
    hash: '',
    scenario: 'fresh',
    tweaks: ['install-version-changes'],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free')).nth(1)).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('button', { name: tr('Install and start') }).click()
      await expect(
        page.getByText(
          tr('The version to install is now {version}. Check it, then install again.', {
            version: '1.3.4',
          }),
        ),
      ).toBeVisible()
      await expect(
        page.getByText(tr('Vault for iCloud {version}', { version: '1.3.4' }), { exact: true }),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-data-newer',
    hash: '',
    scenario: 'fresh',
    tweaks: ['install-data-newer', 'install-github-down'],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free')).nth(1)).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('button', { name: tr('Install and start') }).click()
      await expect(
        page.getByText(
          tr(
            "This folder holds data of Vault for iCloud {version}, newer than {installs}, the version built into this package, and GitHub can't be asked for a newer one right now. Try again later, or choose another folder.",
            { version: '1.3.5', installs: '1.3.2' },
          ),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-summary-own',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await page.getByRole('radio', { name: tr('Fixed address') }).check()
      await page.locator('input[id$="-ip"]').fill('192.168.1.50')
      await expect(page.getByText(tr('No device is using this address right now'))).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByRole('button', { name: tr('Install and start') })).toBeVisible()
    },
  },
  {
    name: 'wizard-network-name',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await page.getByRole('radio', { name: tr('Fixed address') }).check()
      await page.locator('input[id$="-ip"]').fill('192.168.1.50')
      await page.getByRole('button', { name: tr('Have a domain of your own?') }).click()
      await page.getByRole('textbox', { name: tr('Domain name') }).fill('vault.example.com')
      await expect(page.getByText(tr('Points to Vault for iCloud'))).toBeVisible()
      await expect(page.getByText(tr('No device is using this address right now'))).toBeVisible()
    },
  },
  {
    name: 'wizard-network-name-dhcp',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await page.getByRole('button', { name: tr('Have a domain of your own?') }).click()
      await page.getByRole('textbox', { name: tr('Domain name') }).fill('album.example.com')
      await expect(page.getByText(tr('This name is found'))).toBeVisible()
    },
  },
  {
    name: 'wizard-network-name-missing',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('button', { name: tr('Have a domain of your own?') }).click()
      await page.getByRole('textbox', { name: tr('Domain name') }).fill('family.example.com')
      await expect(page.getByRole('button', { name: tr('Copy the record') })).toBeVisible()
    },
  },
  {
    name: 'wizard-network-name-error',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('button', { name: tr('Have a domain of your own?') }).click()
      await page.getByRole('textbox', { name: tr('Domain name') }).fill('photos')
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByRole('textbox', { name: tr('Domain name') })).toBeFocused()
      await expect(
        page.getByText(
          tr('Enter the whole name, with at least one dot, for example photos.example.com.'),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-summary-name',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('button', { name: tr('Have a domain of your own?') }).click()
      await page.getByRole('textbox', { name: tr('Domain name') }).fill('photos.example.com')
      await expect(page.getByText(tr('Points to Vault for iCloud'))).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByRole('button', { name: tr('Install and start') })).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Edit the domain name') })).toBeVisible()
    },
  },
  {
    name: 'wizard-reinstall',
    hash: '',
    scenario: 'reinstall',
    tweaks: [],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr(
            'This folder already holds Vault for iCloud data (version {version}); the new container continues with it',
            { version: '1.3.2' },
          ),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'install-running',
    hash: job,
    scenario: 'fresh',
    tweaks: ['job-installing'],
    ready: async (page, tr) => {
      await expect(
        heading(page, tr('Installing Vault for iCloud {version}', { version: '1.3.2' })),
      ).toBeVisible()
    },
  },
  {
    name: 'install-dhcp',
    hash: job,
    scenario: 'fresh',
    tweaks: ['job-install-dhcp'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Get an address from the router')).first()).toBeVisible()
    },
  },
  {
    name: 'install-no-address',
    hash: job,
    scenario: 'fresh',
    tweaks: ['job-install-no-address'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('The router gave no address')).first()).toBeVisible()
    },
  },
  {
    name: 'install-failed',
    hash: job,
    scenario: 'reinstall',
    tweaks: ['job-install-failed'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr('Something else on the NAS took port {port} in the meantime.', { port: 8484 }),
          { exact: false },
        ),
      ).toBeVisible()
    },
  },
  // Service upgrades
  {
    name: 'upgrade-downloading',
    hash: job,
    scenario: 'running',
    tweaks: ['job-upgrade-downloading'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr(
            'Vault for iCloud keeps running while the new version downloads. You can leave this page; the upgrade goes on.',
          ),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'upgrade-running',
    hash: job,
    scenario: 'running',
    tweaks: ['job-upgrading'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr('Waiting for the health check, {seconds} / {limit} seconds', {
            seconds: 18,
            limit: 120,
          }),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'upgrade-done',
    hash: job,
    scenario: 'running',
    tweaks: ['job-upgrade-done'],
    ready: async (page, tr) => {
      await expect(
        page.getByRole('status').getByText(tr('Upgraded to {version}', { version: '1.4.0' })),
      ).toBeVisible()
    },
  },
  {
    name: 'upgrade-rolled-back',
    hash: job,
    scenario: 'running',
    tweaks: ['job-rolled-back'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(tr("The upgrade didn't finish; {version} is back", { version: '1.3.2' })),
      ).toBeVisible()
    },
  },
  {
    name: 'upgrade-health-timeout',
    hash: job,
    scenario: 'running',
    tweaks: ['job-health-timeout'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr("The new version didn't pass its health check within {seconds} seconds.", {
            seconds: 120,
          }),
          { exact: false },
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'upgrade-download-failed',
    hash: job,
    scenario: 'running',
    tweaks: ['job-upgrade-failed'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(
          tr('Nothing changed: Vault for iCloud kept running {version}.', { version: '1.3.2' }),
          { exact: false },
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'upgrade-from-website',
    hash: '',
    scenario: 'running',
    tweaks: ['job-service-waiting'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Asked for on the Vault for iCloud website'))).toBeVisible()
      await expect(
        page.getByText(tr('Vault for iCloud is pausing its syncs and backing up its database.')),
      ).toBeVisible()
    },
  },
  // The package's own upgrade
  {
    name: 'package-upgrading',
    hash: job,
    scenario: 'running',
    tweaks: ['job-package-upgrading'],
    ready: async (page, tr) => {
      await expect(
        heading(page, tr('Next: upgrade the service to {version}', { version: '1.4.0' })),
      ).toBeVisible()
    },
  },
  {
    name: 'package-checksum',
    hash: job,
    scenario: 'running',
    tweaks: ['job-package-checksum'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr("The package wasn't upgraded"))).toBeVisible()
    },
  },
  {
    name: 'package-refused',
    hash: job,
    scenario: 'running',
    tweaks: ['job-package-refused'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(tr('QTS refused the package because it has no valid digital signature.'), {
          exact: false,
        }),
      ).toBeVisible()
    },
  },
  // Settings
  {
    name: 'settings',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Settings'))).toBeVisible()
      await expect(page.getByText('/share/Photos/iCloud').first()).toBeVisible()
    },
  },
  {
    name: 'settings-address',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page
        .getByRole('button', { name: tr('Edit: {name}', { name: tr("The website's address") }) })
        .click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await page.getByRole('radio', { name: tr('Fixed address') }).check()
      await page.locator('input[id$="-ip"]').fill('192.168.1.50')
      await expect(page.getByText(tr('No device is using this address right now'))).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Apply the changes') })).toBeVisible()
    },
  },
  {
    name: 'settings-confirm',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page
        .getByRole('button', { name: tr('Edit: {name}', { name: tr("The website's address") }) })
        .click()
      await page.getByRole('radio', { name: tr('Use its own address') }).check()
      await page.getByRole('radio', { name: tr('Fixed address') }).check()
      await page.locator('input[id$="-ip"]').fill('192.168.1.50')
      await expect(page.getByText(tr('No device is using this address right now'))).toBeVisible()
      await page.getByRole('button', { name: tr('Apply the changes') }).click()
      await expect(page.getByRole('alertdialog')).toBeVisible()
    },
  },
  {
    name: 'settings-port-taken',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: ['port-8090-taken'],
    ready: async (page, tr) => {
      await page
        .getByRole('button', { name: tr('Edit: {name}', { name: tr('Port mapping') }) })
        .click()
      await page.getByRole('textbox', { name: tr('Website: port on the NAS') }).fill('8090')
      await expect(
        page.getByText(
          tr('The container {name} uses this port. Choose another one.', { name: 'media-server' }),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'settings-own',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: ['own-dhcp', 'more-folders'],
    ready: async (page) => {
      await expect(page.getByText('/mnt/scan-inbox').first()).toBeVisible()
    },
  },
  {
    name: 'settings-name',
    hash: '#/settings/domain',
    scenario: 'ready',
    tweaks: ['domain-elsewhere'],
    ready: async (page, tr) => {
      await expect(page.getByRole('textbox', { name: tr('Domain name') })).toHaveValue(
        'photos.example.com',
      )
      await expect(page.getByText(tr('Points to another address'), { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Save') })).toBeVisible()
    },
  },
  {
    name: 'settings-name-missing',
    hash: '#/settings/domain',
    scenario: 'ready',
    tweaks: ['domain-missing'],
    ready: async (page, tr) => {
      await expect(page.getByRole('button', { name: tr('Copy the record') })).toBeVisible()
    },
  },
  {
    name: 'settings-name-unchecked',
    hash: '#/settings/domain',
    scenario: 'ready',
    tweaks: ['domain-slow'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr("Couldn't look the name up"), { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Check again') })).toBeVisible()
    },
  },
  {
    name: 'settings-name-saved',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: ['domain'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Points to Vault for iCloud'))).toBeVisible()
      await expect(
        page.getByText(
          tr('Changes to {name} the next time the container is created', {
            name: 'photos.example.com',
          }),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'settings-name-error',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page
        .getByRole('button', {
          name: tr('{action}: {name}', { action: tr('Enter a name'), name: tr('Domain name') }),
        })
        .click()
      await page.getByRole('textbox', { name: tr('Domain name') }).fill('photos_1.example.com')
      await page.getByRole('button', { name: tr('Save') }).click()
      await expect(page.getByRole('textbox', { name: tr('Domain name') })).toBeFocused()
      await expect(
        page.getByText(
          tr(
            'The name can only use letters, digits, hyphens and dots, for example photos.example.com.',
          ),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'settings-folders',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Edit: {name}', { name: tr('Cache') }) }).click()
      await page
        .getByRole('textbox', { name: tr('Cache'), exact: true })
        .fill('/share/Container/cache')
      await page.getByRole('button', { name: tr('Add another folder') }).click()
      // The folder browser: beside the fields when wide, over them on a phone.
      await expect(
        page.getByRole('button', { name: tr('Open {name}', { name: 'Public' }) }),
      ).toBeVisible()
    },
  },
  {
    name: 'settings-remove-confirm',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Remove the container'), exact: true }).click()
      await expect(
        page.getByRole('alertdialog', { name: tr('Remove the container?') }),
      ).toBeVisible()
    },
  },
  // The log
  {
    name: 'log',
    hash: '#/log',
    scenario: 'ready',
    tweaks: [],
    ready: async (page) => {
      await expect(page.getByText("Ming's iCloud: sync finished, 50 new items")).toBeVisible()
    },
  },
  {
    name: 'log-errors-only',
    hash: '#/log',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('radio', { name: tr('Errors only') }).click()
      await expect(
        page.getByText(
          "Dad's iCloud: 5 failures in a row; syncing paused, administrators notified",
        ),
      ).toBeVisible()
      await expect(page.getByText('Database schema is up to date')).toHaveCount(0)
    },
  },
  // Applying changes
  {
    name: 'apply-running',
    hash: job,
    scenario: 'ready',
    tweaks: ['job-applying'],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Applying the changes'))).toBeVisible()
    },
  },
  {
    name: 'apply-done',
    hash: job,
    scenario: 'ready',
    tweaks: ['job-apply-done'],
    ready: async (page, tr) => {
      await expect(heading(page, tr('The changes are applied'))).toBeVisible()
    },
  },
  {
    name: 'apply-rolled-back',
    hash: job,
    scenario: 'ready',
    tweaks: ['job-apply-rolled-back'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(tr("The changes weren't applied; the previous settings are back")),
      ).toBeVisible()
    },
  },
  {
    name: 'apply-taken',
    hash: job,
    scenario: 'ready',
    tweaks: ['job-apply-taken'],
    ready: async (page, tr) => {
      await expect(page.getByRole('link', { name: tr('Choose another address') })).toBeVisible()
    },
  },
  {
    name: 'ports-running',
    hash: job,
    scenario: 'ready',
    tweaks: ['job-ports'],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Changing the ports'))).toBeVisible()
    },
  },
  // Page-wide states
  {
    name: 'access-expired',
    hash: '',
    scenario: 'running',
    tweaks: ['expired'],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Your QTS session has ended'))).toBeVisible()
    },
  },
  {
    name: 'access-not-admin',
    hash: '',
    scenario: 'running',
    tweaks: ['not-admin'],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Only for administrators'))).toBeVisible()
    },
  },
  {
    name: 'access-docker-down',
    hash: '',
    scenario: 'running',
    tweaks: ['docker-down'],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Container Station is not running'))).toBeVisible()
    },
  },
  {
    name: 'access-qts-down',
    hash: '',
    scenario: 'running',
    tweaks: ['qts-down'],
    ready: async (page, tr) => {
      await expect(heading(page, tr("Can't confirm your sign-in right now"))).toBeVisible()
    },
  },
  {
    name: 'access-offline',
    hash: '',
    scenario: 'running',
    tweaks: ['offline'],
    offline: true,
    ready: async (page, tr) => {
      await expect(heading(page, tr("Can't reach the NAS"))).toBeVisible()
    },
  },
]

/**
 * Every failure reason of docs/api.md on the job kinds it can end, held at
 * the end: the job page with its alert, steps and log.
 */
const failures: [kind: string, scenario: Scenario, reasons: string[]][] = [
  [
    'install',
    'fresh',
    [
      'download_failed',
      'disk_full',
      'network_missing',
      'folder_unwritable',
      'health_timeout',
      'out_of_memory',
      'exited',
      'docker_error',
      'unknown',
    ],
  ],
  ['upgrade', 'running', ['disk_full', 'exited', 'docker_error', 'unknown']],
  ['package', 'running', ['download_failed', 'disk_full', 'install_failed', 'unknown']],
  [
    'apply',
    'ready',
    [
      'folder_unwritable',
      'port_in_use',
      'network_missing',
      'out_of_memory',
      'exited',
      'docker_error',
    ],
  ],
  ['ports', 'ready', ['health_timeout', 'out_of_memory', 'docker_error']],
  ['start', 'ready', ['exited', 'docker_error']],
  ['restart', 'ready', ['exited', 'unknown']],
  ['stop', 'ready', ['docker_error']],
  ['remove', 'ready', ['docker_error']],
]

for (const [kind, scenario, reasons] of failures) {
  for (const reason of reasons) {
    screens.push({
      name: `failed-${kind}-${reason.replaceAll('_', '-')}`,
      hash: job,
      scenario,
      tweaks: [`held-${kind}-${reason}`],
      ready: async (page, tr) => {
        await expect(page.getByRole('alert')).toBeVisible()
        await expect(page.getByRole('list', { name: tr('Steps') })).toBeVisible()
        await expect(page.getByRole('heading', { name: tr('Log'), exact: true })).toBeVisible()
      },
    })
  }
}

screens.push(
  {
    name: 'status-stopping',
    hash: '',
    scenario: 'ready',
    tweaks: ['held-stop-running'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Stopping…'))).toBeVisible()
    },
  },
  {
    name: 'status-starting-job',
    hash: '',
    scenario: 'ready',
    tweaks: ['stopped', 'held-start-running'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Starting…'))).toBeVisible()
    },
  },
  {
    name: 'status-restarting-job',
    hash: '',
    scenario: 'ready',
    tweaks: ['held-restart-running'],
    ready: async (page, tr) => {
      await expect(page.getByText(tr('Restarting…'))).toBeVisible()
      await expect(page.getByRole('button', { name: tr('Restart'), exact: true })).toBeDisabled()
    },
  },
  {
    name: 'settings-removing',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: ['held-remove-running'],
    ready: async (page, tr) => {
      await expect(page.getByRole('status').filter({ hasText: tr('Removing…') })).toBeVisible()
    },
  },
  {
    name: 'status-job-banner',
    hash: '#/',
    scenario: 'running',
    tweaks: ['job-upgrading'],
    ready: async (page, tr) => {
      // The job takes the page; coming back to the status shows the way to it.
      await expect(page).toHaveURL(/#\/jobs\//)
      await goToHash(page, '#/')
      await expect(page.getByRole('link', { name: tr('Show progress') })).toBeVisible()
    },
  },
  {
    name: 'upgrade-cancelled',
    hash: job,
    scenario: 'running',
    tweaks: ['job-cancelled'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(tr('Vault for iCloud cancelled its upgrade before anything changed.')),
      ).toBeVisible()
    },
  },
  {
    name: 'status-service-blocked',
    hash: '',
    scenario: 'ready',
    tweaks: ['service-blocked'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(tr('Needs package {version}, which is not out yet', { version: '1.3.0' })),
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: tr('Upgrade the service only') }),
      ).toBeDisabled()
    },
  },
  {
    name: 'install-failed-retry',
    hash: '',
    scenario: 'fresh',
    tweaks: ['held-install-port_in_use'],
    ready: async (page, tr) => {
      await goToHash(page, '#/')
      await expect(
        page.getByText(
          tr(
            "These are the settings of the install that didn't finish. Change what the error was about, then install again.",
          ),
        ),
      ).toBeVisible()
    },
  },
)
