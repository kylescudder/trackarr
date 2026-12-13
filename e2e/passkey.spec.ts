import type { Page } from '@playwright/test'
import { expect, formReady, test, withDatabase } from './fixtures'

// The steps type the throwaway member's password, so keep them out of traces.
test.use({ trace: 'off' })

// Chromium's virtual authenticator stands in for Touch ID or a phone: it
// holds a discoverable credential and approves user verification. While
// presence is simulated it also answers the sign-in page's passkey autofill
// (a pending conditional WebAuthn request) at once, where a real person would
// pick the passkey first, so the test can pause it.
async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send(
    'WebAuthn.addVirtualAuthenticator',
    {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true
      }
    }
  )
  return {
    credentials: async () =>
      (await cdp.send('WebAuthn.getCredentials', { authenticatorId }))
        .credentials,
    present: (enabled: boolean) =>
      cdp.send('WebAuthn.setAutomaticPresenceSimulation', {
        authenticatorId,
        enabled
      })
  }
}

test('a member adds a passkey, signs out and signs back in with it', async ({
  browser
}, info) => {
  // A fresh session of its own, so signing out leaves the shared one intact,
  // and a client address of its own for the sign-in rate limit.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'mobile' ? '192.0.2.12' : '192.0.2.11'
    }
  })
  const sessionCookies = async () =>
    (await context.cookies())
      .map((c) => c.name)
      .filter((name) => name.includes('session_token'))
  const name = `E2E ${info.project.name} passkey`
  let passed = false
  try {
    const page = await context.newPage()
    const authenticator = await addVirtualAuthenticator(page)
    // Presence comes back on only when the page asks for a passkey other than
    // by autofill (the button's request), just before that request reaches
    // the authenticator. @simplewebauthn aborts the pending autofill request
    // first, so the authenticator answers the button and nothing else.
    // Turning presence on after the click instead races the button's request,
    // and a request already waiting when presence comes on is never answered.
    await page.exposeFunction('beforePasskeyRequest', async () => {
      await authenticator.present(true)
    })
    await page.addInitScript(() => {
      const get = navigator.credentials.get.bind(navigator.credentials)
      navigator.credentials.get = async (options) => {
        if (options?.publicKey && options.mediation !== 'conditional')
          await (
            window as unknown as { beforePasskeyRequest: () => Promise<void> }
          ).beforePasskeyRequest()
        return get(options)
      }
    })

    await page.goto('/auth/sign-in?redirectTo=%2Fprofile')
    // Typing before React hydrates the form is lost (see e2e/fixtures.ts).
    await formReady(page)
    await page.locator('#email').fill(process.env.E2E_USERNAME!)
    await page.locator('#password').fill(process.env.E2E_PASSWORD!)
    await page.getByRole('button', { name: 'Sign In', exact: true }).click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(page.getByText('No passkeys')).toBeVisible()

    await page.getByRole('button', { name: 'Add passkey' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name').fill(name)
    await dialog.getByRole('button', { name: 'Add passkey' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText(name, { exact: true })).toBeVisible()
    await expect(page.getByText('No passkeys')).toHaveCount(0)
    expect(await authenticator.credentials()).toHaveLength(1)
    await info.attach('passkey added', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png'
    })

    // Signing out ends the session in the browser and on the server.
    await authenticator.present(false)
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2F$/)
    expect(await sessionCookies()).toEqual([])
    const refused = await context.request.get('/api/activity')
    expect(refused.status()).toBe(401)
    await expect(page.getByText('Sign in to Trackarr')).toBeVisible()

    // No email or password: the passkey alone signs the member back in.
    // Presence is still off, so the page's passkey autofill waits; the
    // button's request turns it on (see above). With presence on, the
    // authenticator answers the autofill at once, and the page could sign in
    // and leave before the click landed (about 3 runs in 25).
    await page.getByRole('button', { name: 'Continue with Passkey' }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Trackarr' })
    ).toBeVisible()
    expect(await sessionCookies()).not.toEqual([])
    expect((await context.request.get('/api/activity')).status()).toBe(200)
    await info.attach('signed in with passkey', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })

    // Removing it leaves the account as it was, for the other project's run.
    await page.goto('/profile')
    await expect(page).toHaveURL(/\/profile$/)
    await page.getByRole('button', { name: `Delete passkey ${name}` }).click()
    const confirm = page.getByRole('alertdialog')
    await confirm.getByRole('button', { name: 'Delete passkey' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(page.getByText('No passkeys')).toBeVisible()
    passed = true
  } finally {
    // If a step failed, the member's passkey is still there. Remove it, so
    // the next project's run and the profile page's checks start from none.
    // Neither this nor a close error after a timeout may hide the step that
    // failed.
    await withDatabase(
      (sql) => sql`DELETE FROM auth_passkey WHERE name = ${name}
        AND user_id IN (SELECT id FROM auth_user
          WHERE email = ${process.env.E2E_USERNAME!})`
    ).catch((error) => console.error('Could not remove the passkey:', error))
    await context.close().catch((error) => {
      if (passed) throw error
    })
  }
})
