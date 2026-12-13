import { expect, test } from '@playwright/test'

// Signed-out visitors to an unknown address go to sign-in (access.spec.ts);
// a signed-in member is told there's nothing there and given the way back.
test('an unknown address says there is no page there and links back to the timeline', async ({
  page
}, info) => {
  const response = await page.goto('/no-such-page')
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { level: 1, name: 'There’s no page here' })
  ).toBeVisible()
  await expect(
    page.getByText('Nothing in Trackarr lives at /no-such-page.')
  ).toBeVisible()
  await page.screenshot({
    path: info.outputPath('not-found.png'),
    fullPage: true
  })

  await page.getByRole('link', { name: 'Back to the timeline' }).click()
  await expect(page).toHaveURL('/')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trackarr' })
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Timeline' }).getByRole('listitem')
  ).not.toHaveCount(0)
})
