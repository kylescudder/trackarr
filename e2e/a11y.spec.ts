import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { expect, expectNoSidewaysScroll, test, withDatabase } from './fixtures'

// Each page as a member sees it, and sign-in as a visitor does, checked in
// every project (desktop, phone-sized Chromium and iPhone WebKit) for:
// - axe's WCAG 2.1 A and AA rules (names, labels, contrast, landmarks, ARIA);
// - nothing wider than the screen, which on a phone means sideways scrolling.
// The profile's buttons stay disabled (and half transparent, which axe
// skips) until the session loads, then fade in. Checking before that can
// catch a button mid-fade and report it as low contrast.
async function profileReady(page: Page) {
  await page.getByLabel('Verified email').waitFor()
  for (const name of ['Save changes', 'Update password']) {
    await expect(page.getByRole('button', { name })).toBeEnabled()
  }
}

const PAGES = [
  {
    name: 'timeline',
    path: '/',
    ready: (page: Page) =>
      page
        .getByRole('region', { name: 'Timeline' })
        .locator('article')
        .first()
        .waitFor()
  },
  {
    name: 'profile',
    path: '/profile',
    ready: profileReady
  },
  {
    name: 'not found',
    path: '/no-such-page',
    ready: (page: Page) =>
      page
        .getByRole('heading', { level: 1, name: 'There’s no page here' })
        .waitFor()
  }
] as const
const SIGNED_OUT = [
  '/auth/sign-in',
  '/auth/email-otp',
  '/auth/magic-link'
] as const

async function check(page: Page, label: string) {
  // Colours are judged as they settle: a button fading in once the session
  // has loaded is mid-transition, not low contrast. The live pen's endless
  // animation is not a transition, so it doesn't hold this up.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => !(animation instanceof CSSTransition))
  )
  await expectNoSidewaysScroll(page, label)
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(
    violations.map(({ id, help, nodes }) => ({
      id,
      help,
      targets: nodes.map((node) => node.target.join(' '))
    })),
    `${label} has accessibility problems`
  ).toEqual([])
}

test('member pages are accessible and fit the screen', async ({
  page
}, info) => {
  for (const { name, path, ready } of PAGES) {
    await page.goto(path)
    await ready(page)
    await check(page, name)
    await info.attach(name, {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png'
    })
  }
})

test('the profile with a passkey listed is accessible', async ({
  page
}, info) => {
  // A stored passkey row is enough for the list to render; the e2e/passkey
  // spec enrols a real one. Removed again whatever happens.
  const name = `A11y ${info.project.name} passkey`
  await withDatabase(
    (sql) => sql`INSERT INTO auth_passkey
      (id, name, public_key, user_id, credential_id, counter, device_type, backed_up, transports, created_at)
      SELECT ${randomUUID()}, ${name}, 'e2e-not-a-real-key', id, ${randomUUID()}, 0, 'singleDevice', false, 'internal', now()
      FROM auth_user WHERE email = ${process.env.E2E_USERNAME!}`
  )
  try {
    await page.goto('/profile')
    await expect(page.getByText(name, { exact: true })).toBeVisible()
    await profileReady(page)
    await check(page, 'profile with a passkey')
    await info.attach('profile with a passkey', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png'
    })
  } finally {
    await withDatabase(
      (sql) => sql`DELETE FROM auth_passkey WHERE name = ${name}`
    )
  }
})

test.describe('signed out', () => {
  // A visitor's own browser, with the project's screen and engine.
  test.use({ storageState: { cookies: [], origins: [] } })

  test('sign-in pages are accessible and fit the screen', async ({ page }) => {
    for (const path of SIGNED_OUT) {
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      await check(page, path)
    }
  })
})
