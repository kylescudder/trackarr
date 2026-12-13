import type { Page } from '@playwright/test'
import { emby, expect, test } from './fixtures'

// The fake Emby's log (e2e/serve.ts): alex watched a Slow Horses episode,
// skimmed Natural Born Killers for a few seconds, then played Roofman's
// trailer and started Roofman, which is still playing. Yesterday robin watched
// Natural Born Killers and played a song. Ten days ago alex watched another
// episode. Day headings depend on the time of day the run starts, so the
// tests read bars in order instead.

const timeline = (page: Page) => page.getByRole('region', { name: 'Timeline' })
const bars = (page: Page) =>
  timeline(page)
    .locator('ol > li')
    .filter({ has: page.locator('article') })
const nowLine = (page: Page) =>
  timeline(page).locator('p', { hasText: /^Now\./ })
// In the browser's time zone, which playwright.config.ts sets to
// mid-afternoon so the day's watches all fall today. Checked rather than
// assumed, so a change there can't quietly turn the checks below off.
async function expectAfternoon(page: Page) {
  const minutes = await page.evaluate(() => {
    const now = new Date()
    return now.getHours() * 60 + now.getMinutes()
  })
  expect(minutes, 'minutes into the browser’s day').toBeGreaterThan(12 * 60)
}

test('the timeline draws films and episodes to scale, without trailers, music or short plays', async ({
  page
}, info) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trackarr' })
  ).toBeVisible()
  await expect(
    page.getByText(
      '3 watches in the past 7 days. 2 trailers, extras and other plays left out.'
    )
  ).toBeVisible()

  // The chart opens at now, with what is playing.
  await expect(nowLine(page)).toHaveText(
    'Now. Playing Roofman for alex on Living Room, 50 of 126 min in.'
  )

  // Three bars, newest first; the trailer, the song and the few seconds are
  // left out.
  await expect(bars(page)).toHaveCount(3)
  await expect(bars(page).nth(0)).toContainText('Roofman')
  await expect(bars(page).nth(0)).toContainText(/alex, playing for \d+ min/)
  await expect(bars(page).nth(1)).toContainText('Slow Horses')
  await expect(bars(page).nth(1)).toContainText('S6 E6, Judgement')
  await expect(bars(page).nth(1)).toContainText(
    /alex, 1 h 3 min, \d\d:\d\d to \d\d:\d\d/
  )
  await expect(bars(page).nth(2)).toContainText('Natural Born Killers')
  await expect(bars(page).nth(2)).toContainText('robin, 2 h')
  await expect(bars(page).filter({ hasText: /trailer/i })).toHaveCount(0)
  await expect(page.getByText('A Song')).toHaveCount(0)
  await expect(
    bars(page).nth(0).getByRole('img', { name: 'Poster for Roofman' })
  ).toHaveJSProperty('naturalWidth', 250)

  // Bars are as tall as the watch, at 1.5 px a minute.
  const height = async (index: number) =>
    (await bars(page).nth(index).boundingBox())!.height
  expect(await height(1)).toBeCloseTo(63 * 1.5, 0)
  expect(await height(2)).toBeCloseTo(120 * 1.5, 0)
  // The hour between the episode and the film is cut out of the chart.
  await expectAfternoon(page)
  await expect(timeline(page).getByText('1 h earlier')).toBeVisible()

  // Each person draws in their own pen: alex blue, robin green.
  const pen = (index: number) =>
    bars(page)
      .nth(index)
      .locator('article')
      .evaluate((node) => getComputedStyle(node).borderLeftColor)
  expect(await pen(0)).toBe('rgb(47, 79, 216)')
  expect(await pen(2)).toBe('rgb(30, 138, 90)')

  // Short plays are there when asked for.
  await page.getByLabel('Include plays under 2 minutes (1)').check()
  await expect(bars(page)).toHaveCount(4)
  await expect(bars(page).filter({ hasText: 'alex, 1 min' })).toContainText(
    'Natural Born Killers'
  )
  await info.attach('timeline', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png'
  })
})

test('the timeline filters by person, kind and title', async ({ page }) => {
  await page.goto('/')
  await expect(bars(page)).toHaveCount(3)
  const who = page.getByRole('group', { name: 'Who' })
  const robin = who.getByRole('button', { name: 'robin' })

  await robin.click()
  await expect(robin).toHaveAttribute('aria-pressed', 'true')
  await expect(bars(page)).toHaveCount(1)
  await expect(bars(page)).toContainText(['Natural Born Killers'])
  // A filtered chart doesn't claim nothing is playing for everyone else.
  await expect(nowLine(page)).toHaveCount(1)
  // Pressing it again shows everyone.
  await robin.click()
  await expect(robin).toHaveAttribute('aria-pressed', 'false')
  await expect(bars(page)).toHaveCount(3)

  await page.getByRole('button', { name: 'Episodes' }).click()
  await expect(bars(page)).toHaveCount(1)
  await expect(bars(page)).toContainText(['Slow Horses'])

  await page.getByRole('button', { name: 'Films' }).click()
  await expect(bars(page)).toHaveCount(2)
  await page.getByRole('searchbox', { name: 'Find a title' }).fill('natural')
  await expect(bars(page)).toHaveCount(1)
  await page.getByRole('searchbox', { name: 'Find a title' }).fill('nothing')
  await expect(page.getByText('Nothing matches these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Show everything' }).click()
  await expect(bars(page)).toHaveCount(3)
})

test('earlier days load on request', async ({ page, request }) => {
  await page.goto('/')
  await expect(bars(page)).toHaveCount(3)
  await expect(page.getByText('Hello Goodbye')).toHaveCount(0)
  await page.getByRole('button', { name: 'Show the past 14 days' }).click()
  await expect(page.getByText('S6 E5, Hello Goodbye')).toBeVisible()
  await expect(bars(page)).toHaveCount(4)
  await expect(
    page.getByRole('button', { name: 'Show the past 30 days' })
  ).toBeVisible()
  const asked = await emby.requests(request)
  const since = asked
    .filter((path) => path.startsWith('/System/ActivityLog/Entries'))
    .map((path) =>
      Date.parse(new URLSearchParams(path.split('?')[1]).get('MinDate')!)
    )
  // A day before each window, so a watch that began just before it keeps
  // its start time.
  expect(Math.min(...since)).toBeLessThanOrEqual(Date.now() - 15 * 86_400_000)
})

test('with nothing playing, the chart shows the time since the last watch', async ({
  page,
  request
}) => {
  await emby.reset(request, 'idle')
  await page.goto('/')
  await expect(nowLine(page)).toHaveText('Now. Nothing playing.')
  // Roofman never logged a stop, so it is drawn as such, not as playing.
  await expect(bars(page).first()).toContainText('alex, no stop recorded')
  await expectAfternoon(page)
  await expect(timeline(page).getByText(/since the last watch$/)).toBeVisible()
})

test('an empty log says so', async ({ page, request }) => {
  await emby.reset(request, 'empty')
  await page.goto('/')
  await expect(nowLine(page)).toHaveText('Now. Nothing playing.')
  await expect(page.getByText('Nothing watched yet today.')).toBeVisible()
  await expect(
    page.getByText('Nothing watched in the past 7 days')
  ).toBeVisible()
})

test('Emby problems are explained without the key', async ({
  page,
  request
}) => {
  await emby.reset(request, 'unauthorized')
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText(
    'Emby rejected the API key. Check EMBY_API_KEY.'
  )
  await expect(page.getByText('fixture-key')).toHaveCount(0)
  await emby.reset(request, 'failing')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Emby returned HTTP 500. Try again after checking Emby.'
  )
})

test('a film that has left the library is still listed, from the log', async ({
  page,
  request
}) => {
  await emby.reset(request, 'removed')
  await page.goto('/')
  await expect(bars(page)).toHaveCount(4)
  const gone = bars(page).filter({ hasText: 'The Departed Print' })
  await expect(gone).toHaveCount(1)
  await expect(gone).toContainText('robin, 1 h 30 min')
  await expect(gone).toContainText('No longer in Emby')
  // Its poster is found by name through Emby's metadata search, fetched via
  // Emby and resized, never by the ID Emby no longer knows.
  await expect(
    gone.getByRole('img', { name: 'Poster for The Departed Print' })
  ).toHaveJSProperty('naturalWidth', 250)
  const asked = await emby.requests(request)
  expect(asked.filter((path) => path.startsWith('/Items/40/'))).toEqual([])
  // The search itself is cached on the server for a day, so only the first
  // project in a run makes it; the image is fetched each time.
  expect(
    asked.some((path) => path.startsWith('/Items/RemoteSearch/Image?'))
  ).toBe(true)
})

test('a busy log is read past its first page', async ({ page, request }) => {
  await emby.reset(request, 'long')
  await page.goto('/')
  // 700 sign-ins sit in front of the playback entries, which start on the
  // second page Emby returns.
  await expect(bars(page)).toHaveCount(3)
  await expect(bars(page).nth(2)).toContainText('Natural Born Killers')
  const pages = (await emby.requests(request))
    .filter((path) => path.startsWith('/System/ActivityLog/Entries'))
    .map((path) => new URLSearchParams(path.split('?')[1]).get('StartIndex'))
  expect(new Set(pages)).toEqual(new Set(['0', '500']))
})

test('what is playing refreshes by itself, and a stop updates the chart', async ({
  page,
  request
}) => {
  // The browser's timers run on Playwright's clock, so the 15-second poll
  // can be brought forward instead of waited for.
  await page.clock.install()
  await page.goto('/')
  await expect(nowLine(page)).toHaveText(
    'Now. Playing Roofman for alex on Living Room, 50 of 126 min in.'
  )
  await expect(bars(page).nth(0)).toContainText(/alex, playing for \d+ min/)

  // Roofman stops playing on the Emby side; nothing is clicked here.
  await emby.reset(request, 'idle')
  await page.clock.runFor(16_000)
  await expect(nowLine(page)).toHaveText('Now. Nothing playing.')
  // The log is read again when playback changes, so the bar stops too.
  await expect(bars(page).nth(0)).toContainText('alex, no stop recorded')
})
