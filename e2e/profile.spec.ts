import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import sharp from 'sharp'

// A 12 MP photo, the size iPhones save by default. Random pixels don't
// compress, so the cropped 512 px upload is well over 100 KB, like a real
// photo; a flat colour compressed to a few KB and hid an 8 KB body limit.
const photo = () => {
  const width = 4032
  const height = 3024
  return sharp(randomBytes(width * height * 3), {
    raw: { width, height, channels: 3 }
  })
    .jpeg({ quality: 90 })
    .toBuffer()
}

for (const iphoneLimit of [false, true])
  test(`uploads and removes a profile photo${iphoneLimit ? ' when createImageBitmap refuses it, as iOS Safari does' : ''}`, async ({
    page
  }, info) => {
    if (iphoneLimit)
      await page.addInitScript(() => {
        window.createImageBitmap = (image: ImageBitmapSource) =>
          Promise.reject(
            new DOMException(
              `iOS decode limit for ${image.constructor.name}`,
              'InvalidStateError'
            )
          )
      })
    // The server must accept a realistically sized upload (a body limit
    // once cut these off with an empty 413).
    const upload = page.waitForResponse(
      (r) =>
        r.url().endsWith('/api/profile/avatar') &&
        r.request().method() === 'PUT'
    )
    await page.goto('/profile')
    await page.getByRole('button', { name: 'Sign out' }).waitFor()
    await page.locator('input[type=file]').setInputFiles({
      name: 'IMG_0001.jpg',
      mimeType: 'image/jpeg',
      buffer: await photo()
    })
    expect((await upload).status()).toBe(200)
    const avatar = page.locator('img[src^="/api/profile/avatar?v="]').first()
    await expect(avatar).toBeVisible()
    const response = await page.request.get((await avatar.getAttribute('src'))!)
    expect(response.headers()['content-type']).toBe('image/jpeg')
    expect((await sharp(await response.body()).metadata()).width).toBe(256)
    await page.screenshot({
      path: info.outputPath('profile-photo.png'),
      fullPage: true
    })
    await page.getByRole('button', { name: 'Change avatar' }).click()
    await page.getByRole('menuitem', { name: /delete|remove/i }).click()
    await expect(avatar).toHaveCount(0)
  })

test('when the sign-in check is refused, the profile says so and checks again on request', async ({
  browser
}, info) => {
  // The member's session, from a client address of its own (Cloudflare sets
  // this header in production), so using up its rate limit affects no other
  // test. Hosts are 5 apart, leaving room for more projects.
  const project = info.config.projects.findIndex(
    (p) => p.name === info.project.name
  )
  const context = await browser.newContext({
    extraHTTPHeaders: { 'cf-connecting-ip': `192.0.2.${120 + project}` }
  })
  try {
    // Use up Better Auth's real limit of 60 session checks a minute.
    let status = 200
    for (let i = 0; i < 61 && status !== 429; i++)
      status = (await context.request.get('/api/auth/get-session')).status()
    expect(status).toBe(429)

    const page = await context.newPage()
    const refused = page.waitForResponse(
      (r) => r.url().includes('/api/auth/get-session') && r.status() === 429
    )
    await page.goto('/profile')
    await refused
    // Said at once, not after Better Auth UI's retries, and the member, who
    // is signed in, is not sent to sign in.
    const alert = page.getByRole('alert')
    await expect(alert).toContainText(
      'Trackarr couldn’t check that you’re signed in. Please try again in a moment.'
    )
    await expect(page).toHaveURL(/\/profile$/)
    await info.attach('sign-in check refused', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })

    // A new client address stands in for the minute passing.
    await context.setExtraHTTPHeaders({
      'cf-connecting-ip': `192.0.2.${125 + project}`
    })
    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByLabel('Verified email')).toHaveValue(
      process.env.E2E_USERNAME!
    )
    await expect(alert).toHaveCount(0)
    await expect(page).toHaveURL(/\/profile$/)
  } finally {
    await context.close()
  }
})
