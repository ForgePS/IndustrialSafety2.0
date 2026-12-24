/**
 * The Field app's company box on Me: a company picked while the page is still loading is the one that opens. Before,
 * such a pick was lost, and the box named the picked company while the old one stayed open.
 *
 * Run from apps/web, after tests/setup-support-smoke.mjs (it puts the test employee in a second company):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-company-pick.spec.cjs --reporter=line
 */
const { test, expect } = require('@playwright/test')

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const HOME_ORG = '20000000-0000-4000-8000-000000000100'
const OUTSIDE_ORG = '30000000-0000-4000-8000-000000000100'

test.setTimeout(180000)

// The Field app's service worker would answer for the scripts that this test holds back.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })

test('a company picked while Me is loading is the one that opens', async ({ page }) => {
  await page.goto(ROOT + '/auth/login')
  await page.locator('input[name="email"]').fill('user@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.includes('/auth/login'), { timeout: 60000 })

  // The page is shown, but its scripts are still on their way.
  let arrive
  const arrived = new Promise(resolve => (arrive = resolve))

  await page.route('**/_next/static/**/*.js', async route => {
    await arrived
    await route.continue()
  })
  await page.goto(ROOT + '/field/me', { waitUntil: 'commit' })

  const company = page.getByRole('combobox', { name: 'Company', exact: true })

  await expect(company).toBeVisible({ timeout: 60000 })
  await expect(company).toHaveValue(HOME_ORG)

  // Picks as soon as the box lets it: now, or once the page can act on it.
  const picked = company.selectOption(OUTSIDE_ORG, { timeout: 60000 })

  await page.waitForTimeout(1500)
  arrive()
  await picked

  await expect.poll(async () => (await page.context().cookies()).some(cookie => cookie.value === OUTSIDE_ORG), { message: 'the picked company is open', timeout: 45000 }).toBe(true)
  // Its own page opens by itself.
  await expect(page.locator(`[data-page-company="${OUTSIDE_ORG}"]`)).toBeAttached({ timeout: 45000 })
  await page.waitForLoadState('load')
  await page.goto(ROOT + '/dashboard', { waitUntil: 'load' })
  await expect(page.getByRole('combobox', { name: 'Active company' })).toHaveValue(OUTSIDE_ORG)
})
