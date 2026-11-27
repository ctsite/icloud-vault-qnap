import { defineConfig } from '@playwright/test'

/**
 * Full-stack tests: the production build (`npm run build`, no mock) against
 * the real manager, run as a CGI by a small server that stands in for QTS's
 * web server, with stand-ins of Docker, QTS's sign-in and GitHub around it
 * (manager/tests/bridge.rs). Build the page first; the bridge is a Rust test
 * that cargo builds and starts. `ICVQ_BRIDGE_PORT` picks the port.
 */
const port = Number(process.env.ICVQ_BRIDGE_PORT ?? 4191)

export default defineConfig({
  testDir: './e2e-manager',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['line']],
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${port}/IcloudVault/`,
    channel: 'chrome',
    headless: true,
    timezoneId: 'Asia/Taipei',
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
  },
  webServer: {
    command: `cargo test --test bridge -- --ignored --nocapture`,
    cwd: '..',
    env: { ICVQ_BRIDGE_PORT: String(port) },
    url: `http://127.0.0.1:${port}/IcloudVault/`,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: 'pipe',
  },
})
