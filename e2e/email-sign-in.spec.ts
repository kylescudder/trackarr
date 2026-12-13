import type { Browser, TestInfo } from '@playwright/test'
import {
  emailUsers,
  expect,
  formReady,
  mail,
  origin,
  test,
  withDatabase
} from './fixtures'

// Sign-in by emailed code and by emailed link, end to end: the real form,
// Better Auth and the production server, with Brevo replaced by the fake in
// e2e/brevo.ts so the test can read the email a member would get.
// The steps carry one-time codes and links, so keep them out of traces.
test.use({ trace: 'off' })

const SEND_CODE = '/api/auth/email-otp/send-verification-otp'
const SEND_LINK = '/api/auth/sign-in/magic-link'

// A signed-out browser with a client address of its own (Cloudflare sets this
// header in production), so each test in each project has its own sign-in
// rate-limit budget. Hosts are 5 apart, leaving room for more projects.
async function signedOut(browser: Browser, info: TestInfo, host: number) {
  const project = info.config.projects.findIndex(
    (p) => p.name === info.project.name
  )
  return browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { 'cf-connecting-ip': `192.0.2.${host + project}` }
  })
}
const sessionCookies = async (context: Awaited<ReturnType<typeof signedOut>>) =>
  (await context.cookies())
    .map((cookie) => cookie.name)
    .filter((name) => name.includes('session_token'))

test('an invited member signs in for the first time with an emailed code, after a wrong code is refused', async ({
  browser,
  request
}, info) => {
  const { invited } = emailUsers(info.project.name)
  const context = await signedOut(browser, info, 60)
  try {
    const page = await context.newPage()
    await page.goto('/')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2F/)
    await page
      .getByRole('link', { name: 'Continue with Email Code', exact: true })
      .click()
    await expect(page).toHaveURL(/\/auth\/email-otp/)
    await formReady(page)

    // Typed as a person might; the code goes to the normalised address.
    await page.locator('#email').fill(invited.toUpperCase())
    const sent = page.waitForResponse((r) => r.url().endsWith(SEND_CODE))
    await page.getByRole('button', { name: 'Send code', exact: true }).click()
    expect((await sent).status()).toBe(200)
    const verify = page.getByRole('button', {
      name: 'Verify code',
      exact: true
    })
    await expect(verify).toBeVisible()

    const messages = await mail.inbox(request, invited)
    expect(messages).toHaveLength(1)
    const [email] = messages
    const code = email.subject.match(
      /^(\d{6}) is your Trackarr sign-in code$/
    )?.[1]
    expect(code).toBeDefined()
    expect(email.html).toContain(code)
    expect(email.text).toContain(`Your Trackarr sign-in code is ${code}.`)

    // A wrong code is refused and no session starts.
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
    const codeField = page.getByLabel('Code', { exact: true })
    await codeField.fill(wrong)
    await verify.click()
    await expect(page.getByRole('alert')).toHaveText(
      'That code could not be verified. Check the code or request a new one.'
    )
    expect(await sessionCookies(context)).toEqual([])

    // Cleared first, as a person would before typing the right one.
    await codeField.clear()
    await codeField.fill(code!)
    await verify.click()
    await expect(page).toHaveURL(/\/$/)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Trackarr' })
    ).toBeVisible()
    expect((await context.request.get('/api/activity')).status()).toBe(200)
    await info.attach('signed in with an emailed code', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })

    // The first sign-in created a verified account for the invited address.
    const [account] = await withDatabase(
      (sql) =>
        sql`SELECT email_verified FROM auth_user WHERE email = ${invited}`
    )
    expect(account).toEqual({ email_verified: true })
  } finally {
    await context.close()
  }
})

test('a member signs in with an emailed link, which works only once', async ({
  browser,
  request
}, info) => {
  const { member } = emailUsers(info.project.name)
  const context = await signedOut(browser, info, 65)
  const replay = await signedOut(browser, info, 70)
  try {
    const page = await context.newPage()
    await page.goto('/profile')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2Fprofile/)
    await page
      .getByRole('link', { name: 'Continue with Magic Link', exact: true })
      .click()
    await expect(page).toHaveURL(/\/auth\/magic-link/)
    await formReady(page)
    await page.locator('#email').fill(member)
    const sent = page.waitForResponse((r) => r.url().endsWith(SEND_LINK))
    await page.getByRole('button', { name: /send magic link/i }).click()
    expect((await sent).status()).toBe(200)
    await expect(page.getByText(/check your email/i)).toBeVisible()

    const messages = await mail.inbox(request, member)
    expect(messages).toHaveLength(1)
    expect(messages[0].subject).toBe('Your Trackarr sign-in link')
    const link = messages[0].text.match(/https?:\/\/\S+/)?.[0]
    expect(link).toBeDefined()
    // The link leads back to this site and only this site.
    expect(new URL(link!).origin).toBe(origin)
    expect(messages[0].html).toContain(link!.replace(/&/g, '&amp;'))

    await page.goto(link!)
    await expect(page).toHaveURL(/\/profile$/)
    await expect(page.getByLabel('Verified email')).toHaveValue(member)
    expect(await sessionCookies(context)).not.toEqual([])
    await info.attach('signed in with an emailed link', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })

    // Someone opening the same link later gets no session.
    const second = await replay.newPage()
    await second.goto(link!)
    await expect(second).toHaveURL(/\/auth\/sign-in/)
    expect(await sessionCookies(replay)).toEqual([])
    expect((await replay.request.get('/api/activity')).status()).toBe(401)
  } finally {
    await replay.close()
    await context.close()
  }
})

test('an address that is not allowed gets the same answer and no email', async ({
  browser,
  request
}, info) => {
  const outsider = process.env.E2E_OUTSIDER_USERNAME!
  const context = await signedOut(browser, info, 75)
  try {
    const page = await context.newPage()
    await page.goto('/auth/email-otp')
    await formReady(page)
    await page.locator('#email').fill(outsider)
    const sentCode = page.waitForResponse((r) => r.url().endsWith(SEND_CODE))
    await page.getByRole('button', { name: 'Send code', exact: true }).click()
    expect((await sentCode).status()).toBe(200)
    await expect(
      page.getByRole('button', { name: 'Verify code', exact: true })
    ).toBeVisible()

    await page.goto('/auth/magic-link')
    await formReady(page)
    await page.locator('#email').fill(outsider)
    const sentLink = page.waitForResponse((r) => r.url().endsWith(SEND_LINK))
    await page.getByRole('button', { name: /send magic link/i }).click()
    expect((await sentLink).status()).toBe(200)
    await expect(page.getByText(/check your email/i)).toBeVisible()

    expect(await mail.inbox(request, outsider)).toEqual([])
  } finally {
    await context.close()
  }
})

test('when the email cannot be sent, the magic-link page says so and starts no session', async ({
  browser,
  request
}, info) => {
  const { undelivered } = emailUsers(info.project.name)
  const context = await signedOut(browser, info, 80)
  await mail.fail(request, true)
  try {
    const page = await context.newPage()
    await page.goto('/auth/magic-link')
    await formReady(page)
    await page.locator('#email').fill(undelivered)
    const sent = page.waitForResponse((r) => r.url().endsWith(SEND_LINK))
    await page.getByRole('button', { name: /send magic link/i }).click()
    expect((await sent).status()).toBe(503)
    await expect(
      page.getByText(
        'The sign-in email could not be sent. Please try again later.'
      )
    ).toBeVisible()
    await expect(page.getByText(/check your email/i)).toHaveCount(0)
    await expect(page).toHaveURL(/\/auth\/magic-link/)
    expect(await mail.inbox(request, undelivered)).toEqual([])
    expect(await sessionCookies(context)).toEqual([])
    await info.attach('email could not be sent', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })
  } finally {
    await mail.fail(request, false)
    await context.close()
  }
})

test('when the code email cannot be sent, the page says so, and the member can ask again once email works', async ({
  browser,
  request
}, info) => {
  const { undelivered } = emailUsers(info.project.name)
  const context = await signedOut(browser, info, 85)
  await mail.fail(request, true)
  try {
    const page = await context.newPage()
    await page.goto('/auth/email-otp')
    await formReady(page)
    await page.locator('#email').fill(undelivered)
    const sendCode = page.getByRole('button', {
      name: 'Send code',
      exact: true
    })
    const verify = page.getByRole('button', {
      name: 'Verify code',
      exact: true
    })
    const refused = page.waitForResponse((r) => r.url().endsWith(SEND_CODE))
    await sendCode.click()
    expect((await refused).status()).toBe(503)
    await expect(page.getByRole('alert')).toHaveText(
      'The sign-in email could not be sent. Please try again later.'
    )
    await expect(verify).toHaveCount(0)
    expect(await mail.inbox(request, undelivered)).toEqual([])
    expect(await sessionCookies(context)).toEqual([])
    await info.attach('code email could not be sent', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })

    // The refused email didn't use up the address's one email a minute, so
    // asking again straight away sends a code.
    await mail.fail(request, false)
    const sent = page.waitForResponse((r) => r.url().endsWith(SEND_CODE))
    await sendCode.click()
    expect((await sent).status()).toBe(200)
    await expect(verify).toBeVisible()
    expect(await mail.inbox(request, undelivered)).toHaveLength(1)
  } finally {
    await mail.fail(request, false)
    await context.close()
  }
})
