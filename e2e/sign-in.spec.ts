import { test, expect } from '@playwright/test'
import { formReady } from './fixtures'

// The sign-in steps type the throwaway member's password, so keep them out of
// traces. The final screenshot is taken after the form has gone.
test.use({ trace: 'off' })

test('a member signs in with their password after a wrong one is refused', async ({
  browser
}, info) => {
  // Signed out, with a client address of its own (Cloudflare sets this header
  // in production) so each project gets its own sign-in rate-limit budget.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'mobile' ? '192.0.2.2' : '192.0.2.1'
    }
  })
  try {
    const page = await context.newPage()
    await page.goto('/')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2F/)
    await expect(page.getByText('Sign in to Trackarr')).toBeVisible()

    // The eye button reveals and hides the password, and shows its icon.
    const password = page.locator('#password')
    await expect(password).toHaveAttribute('type', 'password')
    const show = page.getByRole('button', { name: 'Show password' })
    await expect(show.locator('svg')).toBeVisible()
    await show.click()
    await expect(password).toHaveAttribute('type', 'text')
    const hide = page.getByRole('button', { name: 'Hide password' })
    await expect(hide.locator('svg')).toBeVisible()
    await hide.click()
    await expect(password).toHaveAttribute('type', 'password')

    const signIn = page.getByRole('button', { name: 'Sign In', exact: true })
    await page.locator('#email').fill(process.env.E2E_USERNAME!)
    await password.fill('not-the-password-' + info.project.name)
    await signIn.click()
    await expect(page.getByText('Invalid email or password')).toBeVisible()
    await expect(page).toHaveURL(/\/auth\/sign-in/)
    expect((await context.cookies()).map((c) => c.name)).not.toContainEqual(
      expect.stringContaining('session_token')
    )

    await password.fill(process.env.E2E_PASSWORD!)
    await signIn.click()
    await expect(page).toHaveURL(/\/$/)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Trackarr' })
    ).toBeVisible()
    await expect(page.getByText('Sign in to Trackarr')).toHaveCount(0)

    await info.attach('signed in', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })
  } finally {
    await context.close()
  }
})

test('an address that is no longer allowed cannot sign in, even with the right password', async ({
  browser
}, info) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'mobile' ? '192.0.2.42' : '192.0.2.41'
    }
  })
  try {
    const page = await context.newPage()
    await page.goto('/auth/sign-in?redirectTo=%2Fprofile')
    await formReady(page)
    await page.locator('#email').fill(process.env.E2E_OUTSIDER_USERNAME!)
    await page.locator('#password').fill(process.env.E2E_OUTSIDER_PASSWORD!)
    await page.getByRole('button', { name: 'Sign In', exact: true }).click()
    await expect(
      page.getByText('This account does not have access.')
    ).toBeVisible()
    await expect(page).toHaveURL(/\/auth\/sign-in/)
    await expect(page.getByText('Sign in to Trackarr')).toBeVisible()
    expect((await context.cookies()).map((c) => c.name)).not.toContainEqual(
      expect.stringContaining('session_token')
    )
    expect((await page.request.get('/api/profile')).status()).toBe(401)
    const profile = await page.request.get('/profile', { maxRedirects: 0 })
    expect([302, 307]).toContain(profile.status())

    await info.attach('former member refused', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })
  } finally {
    await context.close()
  }
})

// The app's scripts. Holding them keeps a page as the server sent it, as on a
// slow phone before React has taken over the form.
const SCRIPTS = /\.js(\?|$)/

test('sign-in forms wait for the page to load, so nothing typed is lost and Enter never puts a password in the address', async ({
  browser,
  browserName
}, info) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] }
  })
  try {
    const page = await context.newPage()
    // Routing also turns off the browser cache, so every load fetches them.
    let scripts = Promise.resolve()
    await page.route(SCRIPTS, async (route) => {
      await scripts
      await route.continue()
    })
    for (const { path, fields, submit } of [
      {
        path: '/auth/sign-in',
        fields: ['#email', '#password'],
        submit: 'Sign In'
      },
      { path: '/auth/email-otp', fields: ['#email'], submit: 'Send code' },
      {
        path: '/auth/magic-link',
        fields: ['#email'],
        submit: 'Send Magic Link'
      }
    ]) {
      let release = () => {}
      scripts = new Promise<void>((resolve) => (release = resolve))
      try {
        await page.goto(path, { waitUntil: 'commit' })
        // Plain HTML: typing could be lost, and Enter would submit the form
        // as a GET with the password in the address. So nothing is usable.
        for (const field of fields)
          await expect(page.locator(field), path).toBeDisabled()
        await expect(
          page.getByRole('button', { name: submit, exact: true }),
          path
        ).toBeDisabled()
        // WebKit won't take a screenshot while the page's scripts are held.
        if (path === '/auth/sign-in' && browserName !== 'webkit')
          await info.attach('sign-in form before the page has loaded', {
            body: await page.screenshot(),
            contentType: 'image/png'
          })
      } finally {
        release()
      }

      // Once loaded, the form takes what is typed and keeps it.
      const email = `early-${info.project.name}@example.test`
      await page.locator('#email').fill(email)
      await page.waitForLoadState('networkidle')
      await expect(page.locator('#email'), path).toHaveValue(email)
      await expect(
        page.getByRole('button', { name: submit, exact: true }),
        path
      ).toBeEnabled()
      expect(new URL(page.url()).search, path).toBe('')
    }
  } finally {
    await context.close()
  }
})
