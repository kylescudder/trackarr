import { emby, expect, test } from './fixtures'

// The member check the pages use (getViewer in src/lib/viewer.ts) is a
// server function: the browser calls it over HTTP on every client-side
// navigation. Called without a session, it must say no one is signed in.
test('the signed-in check, replayed without a session, reveals no member', async ({
  page,
  browser
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trackarr' })
  ).toBeVisible()
  // A client-side navigation, so the check goes over the network.
  const call = page.waitForRequest((r) => r.url().includes('/_serverFn/'))
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('menuitem', { name: 'Profile' }).click()
  await expect(page).toHaveURL('/profile')
  const request = await call
  // The browser's own headers, less the ones that identify its session or
  // describe its connection: each replay brings its own cookies.
  const headers = Object.fromEntries(
    Object.entries(await request.allHeaders()).filter(
      ([name]) =>
        !['cookie', 'host', 'content-length', 'connection'].includes(name) &&
        !name.startsWith(':')
    )
  )
  const replay = async (context: { request: typeof page.request }) => {
    const response = await context.request.fetch(request.url(), {
      method: request.method(),
      headers,
      data: request.postDataBuffer() ?? undefined
    })
    return { status: response.status(), body: await response.text() }
  }

  // With the member's session the call names them, so it is the right call.
  const signedIn = await replay(page.context())
  expect(signedIn.status).toBe(200)
  expect(signedIn.body).toContain(process.env.E2E_USERNAME!)

  const signedOut = await browser.newContext({
    storageState: { cookies: [], origins: [] }
  })
  try {
    const anonymous = await replay(signedOut)
    expect(anonymous.body).not.toContain(process.env.E2E_USERNAME!)
    expect(anonymous.body).not.toContain('E2E Tester')
  } finally {
    await signedOut.close()
  }
})

test('an unknown API address is a 404 that reads nothing from Emby', async ({
  request
}) => {
  for (const path of ['/api/nope', '/api/activity/extra', '/api/poster/'])
    expect((await request.get(path)).status(), path).toBe(404)
  expect(await emby.requests(request)).toEqual([])
})
