import { expect, type Locator, type Page } from '@playwright/test'

import type { Scenario, Translate } from './fixtures'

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
      await expect(page.getByText('first-run setup code: 7KQ2-RM9X-HN3S')).toBeVisible()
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
  // The install wizard
  {
    name: 'wizard-folders',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Install Vault for iCloud'))).toBeVisible()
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
          name: tr('Choose folder: {label}', { label: tr('Photo folder {number}', { number: 1 }) }),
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
      await page.getByRole('textbox', { name: `${tr('Data')} /data` }).fill('/etc/config')
      await page
        .getByRole('textbox', { name: `${tr('Cache')} /cache` })
        .fill('/share/Photos/iCloud/cache')
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(
        page.getByText(tr('Only folders under {path} can be used', { path: '/share' })),
      ).toBeVisible()
    },
  },
  {
    name: 'wizard-port-user',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free'))).toBeVisible()
    },
  },
  {
    name: 'wizard-port-taken',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await page.getByRole('textbox', { name: tr('Port on the NAS') }).fill('8080')
      await page.getByRole('combobox', { name: tr('Run as') }).selectOption('admin')
      await expect(page.getByText(tr('QTS uses this port'))).toBeVisible()
    },
  },
  {
    name: 'wizard-summary',
    hash: '',
    scenario: 'fresh',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByText(tr('This port is free'))).toBeVisible()
      await page.getByRole('button', { name: tr('Next') }).click()
      await expect(page.getByRole('button', { name: tr('Create and start') })).toBeVisible()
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
            {
              version: '1.3.2',
            },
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
      await expect(heading(page, tr('Installing Vault for iCloud'))).toBeVisible()
    },
  },
  {
    name: 'install-failed',
    hash: job,
    scenario: 'reinstall',
    tweaks: ['job-install-failed'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(tr('Something else on the NAS took the port in the meantime.'), {
          exact: false,
        }),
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
          tr('Nothing changed: the service kept running {version}.', { version: '1.3.2' }),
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
    ready: async (page) => {
      await expect(page.getByText("Ming's iCloud: sync finished, 50 new items")).toBeVisible()
    },
  },
  {
    name: 'settings-changed',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('textbox', { name: tr('Port on the NAS') }).fill('8090')
      await expect(page.getByText(tr('This port is free'))).toBeVisible()
      await expect(
        page.getByText(tr('Apply {count} changes?', { count: 1 }).replace(/changes\?$/, 'change?')),
      ).toBeVisible()
    },
  },
  {
    name: 'settings-port-taken',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: ['port-8090-taken'],
    ready: async (page, tr) => {
      await page.getByRole('textbox', { name: tr('Port on the NAS') }).fill('8090')
      await expect(
        page.getByText(
          tr('Another container uses this port ({name})', { name: 'media-server' }),
        ),
      ).toBeVisible()
    },
  },
  {
    name: 'settings-errors-only',
    hash: '#/settings',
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
  {
    name: 'settings-stop-confirm',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: [],
    ready: async (page, tr) => {
      await page.getByRole('button', { name: tr('Stop'), exact: true }).click()
      await expect(
        page.getByRole('alertdialog', { name: tr('Stop Vault for iCloud?') }),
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
  {
    name: 'apply-running',
    hash: job,
    scenario: 'ready',
    tweaks: ['job-applying'],
    ready: async (page, tr) => {
      await expect(heading(page, tr('Applying the new settings'))).toBeVisible()
    },
  },
  {
    name: 'apply-rolled-back',
    hash: job,
    scenario: 'ready',
    tweaks: ['job-apply-rolled-back'],
    ready: async (page, tr) => {
      await expect(
        page.getByText(tr("The new settings didn't work; the previous ones are back")),
      ).toBeVisible()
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
    ['folder_unwritable', 'port_in_use', 'out_of_memory', 'exited', 'docker_error'],
  ],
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
    name: 'settings-restarting',
    hash: '#/settings',
    scenario: 'ready',
    tweaks: ['held-restart-running'],
    ready: async (page, tr) => {
      await expect(page.getByRole('status').filter({ hasText: tr('Restarting…') })).toBeVisible()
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
      await page.goto('./#/')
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
        page.getByText(tr('Needs package {version} first', { version: '1.3.0' })),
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
      await page.goto('./#/')
      await expect(
        page.getByText(
          tr(
            "These are the settings of the install that didn't finish. Change what the error was about, then create the container again.",
          ),
        ),
      ).toBeVisible()
    },
  },
)
