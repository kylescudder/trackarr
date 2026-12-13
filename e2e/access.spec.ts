import { readFile } from 'node:fs/promises'
import { emby, expect, test, withDatabase } from './fixtures'
import postgres from 'postgres'

test.use({ storageState: { cookies: [], origins: [] }, trace: 'off' })

test('signed-out direct links only render sign-in, while data and posters stay private', async ({
  page,
  request
}, info) => {
  for (const path of ['/', '/profile', '/unknown-page']) {
    const response = await request.get(path, { maxRedirects: 0 })
    expect([302, 307]).toContain(response.status())
    expect(response.headers().location).toMatch(/^\/auth\/sign-in\?redirectTo=/)
    expect(await response.text()).not.toContain('Your profile')
    await page.goto(path)
    await expect(page).toHaveURL(/\/auth\/sign-in/)
    await expect(page.getByText('Sign in to Trackarr')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Sign out', exact: true })
    ).toHaveCount(0)
  }
  for (const path of [
    '/api/activity',
    '/api/now-playing',
    '/api/poster/10',
    '/api/profile',
    '/api/profile/avatar'
  ]) {
    expect((await request.get(path)).status()).toBe(401)
  }
  expect((await request.get('/api/health')).status()).toBe(200)
  // Refused before Trackarr asks Emby for anything.
  expect(await emby.requests(request)).toEqual([])
  await page.screenshot({
    path: info.outputPath('signed-out-login-only.png'),
    fullPage: true
  })
})

test('an expired session cannot render Profile or read the log', async ({
  page
}, info) => {
  const signed = await page.request.post('/api/auth/sign-in/email', {
    headers: {
      Origin: process.env.APP_ORIGIN!,
      'cf-connecting-ip':
        info.project.name === 'desktop' ? '192.0.2.31' : '192.0.2.32'
    },
    data: {
      email: process.env.E2E_USERNAME,
      password: process.env.E2E_PASSWORD
    }
  })
  expect(signed.ok()).toBe(true)
  await page.goto('/profile')
  await expect(
    page.getByRole('button', { name: 'Sign out', exact: true })
  ).toBeVisible()
  const session = await (await page.request.get('/api/auth/get-session')).json()
  const sql = postgres(process.env.E2E_DATABASE_URL!, {
    max: 1,
    connect_timeout: 2,
    onnotice: () => {}
  })
  try {
    await sql`UPDATE auth_session SET expires_at = now() - interval '1 minute' WHERE id = ${session.session.id}`
  } finally {
    await sql.end()
  }
  const expiredPage = await page.request.get('/profile', { maxRedirects: 0 })
  expect([302, 307]).toContain(expiredPage.status())
  expect(await expiredPage.text()).not.toContain('Your profile')
  await page.reload()
  await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2Fprofile/)
  expect((await page.request.get('/api/activity')).status()).toBe(401)
  await page.screenshot({
    path: info.outputPath('expired-session-login.png'),
    fullPage: true
  })
})

test('health answers without a session or Emby, and says which build is running', async ({
  request
}) => {
  // Liveness only: an Emby outage must not fail the container's health check.
  await emby.reset(request, 'failing')
  const response = await request.get('/api/health')
  expect(response.status()).toBe(200)
  const body = await response.json()
  expect(body).toEqual({ status: 'ok', revision: expect.any(String) })
  expect(body.revision).not.toBe('')
  expect(response.headers()['cache-control']).toBe('no-store')
  expect(response.headers()['x-trackarr-revision']).toBe(body.revision)
  expect(await emby.requests(request)).toEqual([])
})

// A signed-in browser's copy of its session cookie.
async function sessionCookie() {
  const state = JSON.parse(await readFile('state/e2e/auth.json', 'utf8')) as {
    cookies: { name: string; value: string; domain: string; path: string }[]
  }
  const cookie = state.cookies.find((c) => c.name.endsWith('session_token'))
  if (!cookie) throw new Error('state/e2e/auth.json has no session cookie')
  return cookie
}

test('a tampered or bare session cookie is refused', async ({ browser }) => {
  const real = await sessionCookie()
  // Better Auth signs the cookie: "<token>.<signature>", URL-encoded.
  const [token, signature] = decodeURIComponent(real.value).split('.')
  expect(signature, 'the session cookie is signed').toBeTruthy()
  // The first character: every bit of it is signature. (The last one before
  // the '=' padding carries padding bits, so changing it can decode to the
  // same bytes and still verify.)
  const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)
  for (const [label, value] of [
    ['a changed signature', encodeURIComponent(`${token}.${flipped}`)],
    ['the token without its signature', token],
    [
      'another token with the real signature',
      encodeURIComponent(
        `${token[0] === 'x' ? 'y' : 'x'}${token.slice(1)}.${signature}`
      )
    ]
  ]) {
    const context = await browser.newContext({
      storageState: { cookies: [{ ...real, value } as never], origins: [] }
    })
    try {
      expect((await context.request.get('/api/activity')).status(), label).toBe(
        401
      )
      const page = await context.newPage()
      await page.goto('/')
      await expect(page, label).toHaveURL(/\/auth\/sign-in\?redirectTo=%2F/)
    } finally {
      await context.close()
    }
  }
  // The genuine cookie still works, so the refusals above are the tampering.
  const genuine = await browser.newContext({
    storageState: { cookies: [real as never], origins: [] }
  })
  try {
    expect((await genuine.request.get('/api/activity')).status()).toBe(200)
  } finally {
    await genuine.close()
  }
})

test('a session deleted on the server is refused, though the browser still has its cookie', async ({
  browser
}, info) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'cf-connecting-ip': `192.0.2.${140 + info.config.projects.findIndex((p) => p.name === info.project.name)}`
    }
  })
  try {
    const signed = await context.request.post('/api/auth/sign-in/email', {
      headers: { Origin: process.env.APP_ORIGIN! },
      data: {
        email: process.env.E2E_USERNAME,
        password: process.env.E2E_PASSWORD
      }
    })
    expect(signed.ok()).toBe(true)
    expect((await context.request.get('/api/activity')).status()).toBe(200)
    const { session } = await (
      await context.request.get('/api/auth/get-session')
    ).json()
    await withDatabase(
      (sql) => sql`DELETE FROM auth_session WHERE id = ${session.id}`
    )
    expect(
      (await context.cookies()).some((c) => c.name.endsWith('session_token'))
    ).toBe(true)
    expect((await context.request.get('/api/activity')).status()).toBe(401)
    expect((await context.request.get('/api/now-playing')).status()).toBe(401)
    const page = await context.newPage()
    await page.goto('/profile')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2Fprofile/)
  } finally {
    await context.close()
  }
})
