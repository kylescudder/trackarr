import type { BrowserContext } from '@playwright/test'
import { expect, formReady, test } from './fixtures'

// Signing in types the throwaway member's password, so keep it out of traces.
test.use({ trace: 'off' })

const sessionCookies = async (context: BrowserContext) =>
  (await context.cookies()).filter((c) => c.name.includes('session_token'))

test('a member stays signed in across tabs and reloads, and signing out ends the session on the server', async ({
  browser
}, info) => {
  // A session of its own, so signing out leaves the shared one untouched.
  // Its own client address keeps the sign-in rate limit on but separate.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'mobile' ? '192.0.2.52' : '192.0.2.51'
    }
  })
  let signedOutToken: Awaited<ReturnType<typeof sessionCookies>> = []
  try {
    const page = await context.newPage()
    await page.goto('/auth/sign-in?redirectTo=%2F')
    await formReady(page)
    await page.locator('#email').fill(process.env.E2E_USERNAME!)
    await page.locator('#password').fill(process.env.E2E_PASSWORD!)
    await page.getByRole('button', { name: 'Sign In', exact: true }).click()
    const timeline = (p = page) =>
      p.getByRole('heading', { level: 1, name: 'Trackarr' })
    await expect(timeline()).toBeVisible()

    // The session persists across a reload and in a second tab.
    await page.reload()
    await expect(timeline()).toBeVisible()
    const secondTab = await context.newPage()
    await secondTab.goto('/')
    await expect(timeline(secondTab)).toBeVisible()
    signedOutToken = await sessionCookies(context)
    expect(signedOutToken).toHaveLength(1)

    await page.goto('/profile')
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2F/)
    await expect(page.getByText('Sign in to Trackarr')).toBeVisible()
    expect(await sessionCookies(context)).toEqual([])

    // Nothing private is reachable from either tab any more.
    expect((await context.request.get('/api/activity')).status()).toBe(401)
    expect((await context.request.get('/api/now-playing')).status()).toBe(401)
    await page.goBack()
    await expect(page).toHaveURL(/\/auth\/sign-in/)
    await expect(timeline()).toHaveCount(0)
    await secondTab.reload()
    await expect(secondTab).toHaveURL(/\/auth\/sign-in/)
    await expect(timeline(secondTab)).toHaveCount(0)

    await info.attach('signed out', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png'
    })
  } finally {
    await context.close()
  }

  // A copy of the old cookie is refused too: sign-out revoked the session on
  // the server rather than only deleting it from the browser.
  const replay = await browser.newContext({
    storageState: { cookies: signedOutToken, origins: [] }
  })
  try {
    expect((await replay.request.get('/api/activity')).status()).toBe(401)
    const page = await replay.newPage()
    await page.goto('/')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2F/)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Trackarr' })
    ).toHaveCount(0)
  } finally {
    await replay.close()
  }
})
