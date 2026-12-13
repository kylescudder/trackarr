import { defineConfig, devices } from '@playwright/test'
// Run through `bun run test:e2e`, which provisions a throwaway database and a
// signed-in member, and picks free ports, before Playwright starts.
// Without them (for example when an editor lists the tests) the config still
// loads; e2e/serve.ts and e2e/setup.ts refuse to run.
// localhost, not 127.0.0.1: WebAuthn refuses IP addresses as relying-party
// IDs, and the passkey test needs one. The server still binds 127.0.0.1.
const baseURL = `http://localhost:${process.env.E2E_PORT ?? 0}`
// The timeline groups watches by the browser's local day, and some of what
// it draws (an hour cut out between two of today's watches, the time since the
// last watch) only appears once enough of today has passed. Run the browsers
// in a fixed-offset zone where it is mid-afternoon when the run starts, so
// those checks always run, whatever the time on the machine. Etc/GMT names
// have no daylight saving, and their sign is the reverse of the offset.
const offset = 14 - new Date().getUTCHours()
const timezoneId =
  offset === 0
    ? 'Etc/GMT'
    : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`
export default defineConfig({
  globalSetup: './e2e/setup.ts',
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  // A committed test.only would silently drop the rest of the suite.
  forbidOnly: !!process.env.CI,
  // No retries, and a test that only passes on a retry still fails the run.
  retries: 0,
  failOnFlakyTests: true,
  reporter: [
    // First, so the reports below are written without the run's secrets.
    ['./e2e/redact.ts'],
    ['list'],
    ['html', { outputFolder: 'state/e2e/playwright-report', open: 'never' }],
    // Read by e2e/verify-results.ts after a full run.
    ['json', { outputFile: 'state/e2e/results.json' }]
  ],
  outputDir: 'state/e2e/test-results',
  use: {
    baseURL,
    timezoneId,
    storageState: 'state/e2e/auth.json',
    screenshot: 'on',
    trace: 'retain-on-failure'
  },
  // Each project is its own client (Cloudflare sets cf-connecting-ip in
  // production), so Better Auth's per-client rate limits, which stay on, count
  // one project's requests at a time. Shared, three projects' session checks
  // went over 60 a minute. Tests that sign in use addresses of their own.
  projects: [
    {
      name: 'desktop',
      use: {
        browserName: 'chromium',
        viewport: { width: 1440, height: 1000 },
        extraHTTPHeaders: { 'cf-connecting-ip': '192.0.2.101' }
      }
    },
    {
      name: 'mobile',
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        extraHTTPHeaders: { 'cf-connecting-ip': '192.0.2.102' }
      },
      // A phone has no hardware keyboard.
      testIgnore: /keyboard\.spec\.ts$/
    },
    {
      // Safari's engine with an iPhone's screen, touch and user agent. Closer
      // to iOS Safari than the Chromium phone viewport, but not the real
      // thing: WebKit on Linux or macOS is not Safari on an iPhone.
      name: 'iphone',
      use: {
        ...devices['iPhone 15'],
        extraHTTPHeaders: { 'cf-connecting-ip': '192.0.2.103' }
      },
      // The passkey test drives Chromium's virtual authenticator over CDP,
      // which WebKit doesn't have, and a phone has no hardware keyboard.
      testIgnore: /(passkey|keyboard)\.spec\.ts$/
    }
  ],
  webServer: {
    command: 'bun e2e/serve.ts',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false
  }
})
