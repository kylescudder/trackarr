import { expect, test, type Locator, type Page } from '@playwright/test'
import { emby } from './fixtures'

// Desktop only (see playwright.config.ts): a phone has no hardware keyboard.
const bars = (page: Page) =>
  page
    .getByRole('region', { name: 'Timeline' })
    .locator('ol > li')
    .filter({ has: page.locator('article') })

// Moves focus with Tab alone, as someone without a mouse would, and fails if
// the control can't be reached.
async function tabTo(page: Page, target: Locator) {
  for (let presses = 0; presses < 30; presses++) {
    if (await target.evaluate((node) => node === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

// Keyboard focus is drawn, not just set.
const ringed = (target: Locator) =>
  target.evaluate((node) => {
    const style = getComputedStyle(node)
    return style.boxShadow !== 'none' || style.outlineStyle !== 'none'
  })

test.beforeEach(async ({ request }) => {
  await emby.reset(request)
})

test('the timeline is filtered and extended from the keyboard alone', async ({
  page
}) => {
  await page.goto('/')
  await expect(bars(page)).toHaveCount(3)

  // A pen in the key toggles with Space or Enter, and keeps focus.
  const sam = page
    .getByRole('group', { name: 'Who' })
    .getByRole('button', { name: 'sam' })
  await tabTo(page, sam)
  expect(await ringed(sam)).toBe(true)
  await page.keyboard.press('Space')
  await expect(sam).toHaveAttribute('aria-pressed', 'true')
  await expect(bars(page)).toHaveCount(1)
  await expect(sam).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(sam).toHaveAttribute('aria-pressed', 'false')
  await expect(bars(page)).toHaveCount(3)

  const episodes = page.getByRole('button', { name: 'Episodes' })
  await tabTo(page, episodes)
  expect(await ringed(episodes)).toBe(true)
  await page.keyboard.press('Enter')
  await expect(episodes).toHaveAttribute('aria-pressed', 'true')
  await expect(bars(page)).toHaveCount(1)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  const everything = page.getByRole('button', { name: 'Everything' })
  await expect(everything).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(bars(page)).toHaveCount(3)

  const search = page.getByRole('searchbox', { name: 'Find a title' })
  await tabTo(page, search)
  await page.keyboard.type('natural')
  await expect(bars(page)).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await expect(bars(page)).toHaveCount(3)

  const short = page.getByLabel('Include plays under 2 minutes (1)')
  await tabTo(page, short)
  await page.keyboard.press('Space')
  await expect(short).toBeChecked()
  await expect(bars(page)).toHaveCount(4)

  const more = page.getByRole('button', { name: 'Show the past 14 days' })
  await tabTo(page, more)
  expect(await ringed(more)).toBe(true)
  await page.keyboard.press('Enter')
  await expect(page.getByText('S6 E5, Hello Goodbye')).toBeVisible()
})

test('the account menu opens from the keyboard and reaches the profile', async ({
  page
}) => {
  await page.goto('/')
  await expect(bars(page)).toHaveCount(3)
  const account = page.getByRole('button', { name: 'Account' })
  await tabTo(page, account)
  await page.keyboard.press('Enter')
  const profile = page.getByRole('menuitem', { name: 'Profile' })
  await expect(profile).toBeVisible()
  // Escape closes the menu and gives focus back to the button.
  await page.keyboard.press('Escape')
  await expect(profile).toBeHidden()
  await expect(account).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(profile).toBeVisible()
  for (let presses = 0; presses < 5; presses++) {
    if (await profile.evaluate((node) => node === document.activeElement)) break
    await page.keyboard.press('ArrowDown')
  }
  await expect(profile).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/profile')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Your profile' })
  ).toBeVisible()

  // And back again from the profile's first link.
  const back = page.getByRole('link', { name: 'Back to the timeline' })
  await tabTo(page, back)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/')
})
