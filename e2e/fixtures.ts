import {
  test as base,
  expect,
  type APIRequestContext,
  type Page
} from '@playwright/test'
import postgres from 'postgres'

// Ports are chosen by e2e/run.ts, so read them rather than assuming any.
// (e2e/serve.ts refuses to start without them.)
// The app's origin, as the browser sees it (localhost: see e2e/serve.ts).
export const origin = `http://localhost:${process.env.E2E_PORT}`
const embyPort = process.env.E2E_EMBY_PORT
// The fake Emby's test-only control endpoint (e2e/serve.ts). It is part of
// the stand-in, not of Trackarr.
const control = `http://127.0.0.1:${embyPort}/control`

const send = async (
  request: APIRequestContext,
  data: object,
  endpoint = control
) => expect(await request.post(endpoint, { data })).toBeOK()

export type EmbyMode =
  '' | 'idle' | 'empty' | 'removed' | 'long' | 'unauthorized' | 'failing'

const embyState = async (request: APIRequestContext) =>
  (await (await request.get(control)).json()) as {
    mode: EmbyMode
    requests: string[]
  }

export const emby = {
  // '' is the default log with a film playing; see e2e/serve.ts for the rest.
  reset: (request: APIRequestContext, mode: EmbyMode = '') =>
    send(request, { mode }),
  // Every request Trackarr made since the last reset, path and query.
  requests: async (request: APIRequestContext) =>
    (await embyState(request)).requests,
  mode: async (request: APIRequestContext) => (await embyState(request)).mode
}

// The throwaway e2e database that bun run test:e2e created.
export async function withDatabase<T>(
  action: (sql: ReturnType<typeof postgres>) => Promise<T>
) {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('E2E_DATABASE_URL is set by bun run test:e2e.')
  const sql = postgres(url, {
    max: 1,
    connect_timeout: 2,
    onnotice: () => {}
  })
  try {
    return await action(sql)
  } finally {
    await sql.end()
  }
}

// The fake Brevo e2e/run.ts started, standing in for the sign-in mailbox.
const brevoControl = `http://127.0.0.1:${process.env.E2E_BREVO_PORT}/control`
export interface SentEmail {
  to: string
  subject: string
  text: string
  html: string
}
export const mail = {
  // Trackarr sends the email before it answers the request, so once the page
  // has its answer the inbox is complete.
  inbox: async (request: APIRequestContext, to: string) =>
    (
      (await (await request.get(brevoControl, { params: { to } })).json()) as {
        messages: SentEmail[]
      }
    ).messages,
  // While failing, Brevo refuses every email with a server error.
  fail: (request: APIRequestContext, fail: boolean) =>
    send(request, { fail }, brevoControl),
  failing: async (request: APIRequestContext) =>
    (
      (await (await request.get(brevoControl)).json()) as {
        failing: boolean
      }
    ).failing
}

// Every spec imports `test` from here. The `auto` fixture runs for every test
// in every file (a top-level test.beforeEach in a shared file would register
// only for the first spec that imports it): it puts the fake Emby back on its
// default log and Brevo back to sending, checks they really are, and does the
// same afterwards, so no test depends on the order the specs run in.
export const test = base.extend<{ cleanStart: void }>({
  cleanStart: [
    async ({ playwright }, run) => {
      const request = await playwright.request.newContext()
      const reset = async () => {
        await emby.reset(request)
        await mail.fail(request, false)
      }
      try {
        await reset()
        expect(
          await emby.mode(request),
          'fake Emby starts on its default log'
        ).toBe('')
        expect(
          await emby.requests(request),
          'fake Emby starts with no requests'
        ).toEqual([])
        expect(await mail.failing(request), 'fake Brevo starts sending').toBe(
          false
        )
        await run()
      } finally {
        await reset()
        await request.dispose()
      }
    },
    { auto: true }
  ]
})
export { expect }

// The email sign-in addresses for this project (see e2e/run.ts).
export function emailUsers(project: string) {
  const users = JSON.parse(process.env.E2E_EMAIL_USERS ?? '{}')[project]
  if (!users) throw new Error('E2E_EMAIL_USERS is set by bun run test:e2e.')
  return users as { member: string; invited: string; undelivered: string }
}

// The sign-in forms are rendered on the server and only take typing once
// React has hydrated them; hydration clears anything typed before. A slow
// browser (WebKit in CI) shows this, so wait for the page to finish loading
// its scripts and first requests before typing into a freshly loaded form.
export const formReady = (page: Page) => page.waitForLoadState('networkidle')

// The page fits the screen it is shown on: nothing pushes it wider than the
// viewport, which on a phone would mean scrolling sideways to read it.
export async function expectNoSidewaysScroll(page: Page, label: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }))
  expect(scrollWidth, `${label} is wider than the screen`).toBeLessThanOrEqual(
    clientWidth
  )
}
