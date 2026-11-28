import { defineConfig, type Project } from '@playwright/test'

/**
 * End-to-end tests run against the e2e build (`npm run build:e2e`, the mock
 * manager API included), served the way QTS serves the package: under
 * /IcloudVault/ with the package's headers (scripts/serve.ts). They use the
 * installed Google Chrome; no browser is downloaded.
 *
 * Every test runs eight times: 1440 and 390 px wide, light and dark,
 * Traditional Chinese and English. `ICV_E2E_PORT` lets several checkouts
 * run their tests at once.
 */
const port = Number(process.env.ICV_E2E_PORT ?? 4190)

const widths = [
  { name: '1440', viewport: { width: 1440, height: 900 }, phone: false },
  { name: '390', viewport: { width: 390, height: 844 }, phone: true },
] as const
const themes = ['light', 'dark'] as const
const languages = [
  { name: 'zh', locale: 'zh-TW' },
  { name: 'en', locale: 'en-US' },
] as const

const projects: Project[] = []
for (const language of languages) {
  for (const width of widths) {
    for (const theme of themes) {
      projects.push({
        name: `${width.name}-${theme}-${language.name}`,
        use: {
          channel: 'chrome',
          viewport: width.viewport,
          colorScheme: theme,
          locale: language.locale,
          ...(width.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
        },
      })
    }
  }
}

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.ICV_E2E_WORKERS ? Number(process.env.ICV_E2E_WORKERS) : 8,
  reporter: [['line']],
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: `http://127.0.0.1:${port}/IcloudVault/`,
    channel: 'chrome',
    headless: true,
    timezoneId: 'Asia/Taipei',
    trace: 'retain-on-failure',
  },
  projects,
  webServer: {
    command: `node scripts/serve.ts dist-e2e --port ${port}`,
    url: `http://127.0.0.1:${port}/IcloudVault/`,
    // Never test against a server someone else started (possibly another build).
    reuseExistingServer: false,
    timeout: 30_000,
  },
})
