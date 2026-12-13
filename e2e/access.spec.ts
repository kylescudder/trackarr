import { test, expect } from '@playwright/test'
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
