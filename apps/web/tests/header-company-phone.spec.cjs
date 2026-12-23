/**
 * The open company in the full site's header, on a phone, a tablet and a desktop.
 *
 * Run from apps/web, after tests/setup-support-smoke.mjs (it puts the test employee in a second company):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/header-company-phone.spec.cjs --reporter=line
 */
const { test, expect } = require('@playwright/test')

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const HOME_ORG = '20000000-0000-4000-8000-000000000100'
const OUTSIDE_ORG = '30000000-0000-4000-8000-000000000100'
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, desktop: { width: 1280, height: 800 } }

test.setTimeout(120000)

const open = async (browser, email, viewport) => {
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()

  await page.goto(ROOT + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.includes('/auth/login'), { timeout: 60000 })
  await page.goto(ROOT + '/dashboard', { waitUntil: 'load' })

  return page
}

const sideways = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`someone in two companies sees which is open and changes it on a ${size}`, async ({ browser }) => {
    const page = await open(browser, 'user@forge2.local', viewport)
    const company = page.getByRole('combobox', { name: 'Active company' })

    await expect(company).toHaveCount(1)
    await expect(company).toHaveValue(HOME_ORG)
    await expect(company).toBeInViewport({ ratio: 1 })
    expect(await sideways(page)).toBeLessThanOrEqual(0)

    const height = await page.locator('header').first().evaluate(element => element.getBoundingClientRect().height)

    // One line from 768px up, as before; two below it.
    if (viewport.width >= 768) expect(height).toBeLessThan(70)
    else expect(height).toBeLessThan(120)

    const changed = page.waitForResponse(response => response.request().method() === 'POST' && response.request().headers()['next-action'] !== undefined)

    await company.selectOption(OUTSIDE_ORG)
    expect((await changed).ok()).toBeTruthy()
    await expect(company).toBeEnabled({ timeout: 45000 })
    await page.reload({ waitUntil: 'load' })
    await expect(company).toHaveValue(OUTSIDE_ORG)
    await page.context().close()
  })

  test(`someone in one company sees its name without a control on a ${size}`, async ({ browser }) => {
    const page = await open(browser, 'northstar.admin@forge2.local', viewport)
    const header = page.locator('header').first()

    await expect(header.getByText('Northstar Manufacturing', { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('combobox', { name: 'Active company' })).toHaveCount(0)
    expect(await sideways(page)).toBeLessThanOrEqual(0)

    await page.context().close()
  })
}

test('a company cannot be picked before the page can act on it', async ({ browser }) => {
  const page = await open(browser, 'user@forge2.local', SIZES.phone)
  const company = page.getByRole('combobox', { name: 'Active company' })

  await expect(company).toBeEnabled()

  // The page as it is before its scripts arrive. A pick made then was lost, and the box named the wrong company.
  await page.route('**/_next/static/**/*.js', route => route.abort())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(company).toBeVisible()
  await expect(company).toBeDisabled()
  await expect(company).toHaveValue(HOME_ORG)
  await page.context().close()
})

for (const size of ['phone', 'desktop']) {
  test(`search is readable and opens on a ${size}`, async ({ browser }) => {
    const page = await open(browser, 'northstar.admin@forge2.local', SIZES[size])
    const label = page.locator('header').first().getByText('Search', { exact: true })

    expect(await label.evaluate(element => element.getBoundingClientRect().right <= element.closest('[cmdk-root]').getBoundingClientRect().right)).toBe(true)
    await label.click()
    await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible()
    await page.context().close()
  })
}
