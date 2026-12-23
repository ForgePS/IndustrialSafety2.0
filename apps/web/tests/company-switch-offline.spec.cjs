/**
 * Changing company with no connection, in the full site's header and on the Field app's Me page: the page stays, with
 * what was typed on it, and says it can't tell yet. Once the connection is back it asks the server, says the company
 * didn't change, and trying again works. An answer cut partway is company-switch-confirm.spec.cjs.
 *
 * Run from apps/web, after tests/setup-support-smoke.mjs (it puts the test employee in a second company):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/company-switch-offline.spec.cjs --reporter=line
 */
const { test, expect } = require('@playwright/test')

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const HOME_ORG = '20000000-0000-4000-8000-000000000100'
const OUTSIDE_ORG = '30000000-0000-4000-8000-000000000100'
const MESSAGE = 'The company didn’t change. Check your connection and try again.'
const NOT_CONFIRMED = 'We couldn’t confirm whether the company changed.'

test.setTimeout(180000)
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })

const signIn = async page => {
  await page.goto(ROOT + '/auth/login')
  await page.locator('input[name="email"]').fill('user@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.includes('/auth/login'), { timeout: 60000 })
}

const switchWorks = async (page, company) => {
  await company.selectOption(OUTSIDE_ORG)
  await expect.poll(async () => (await page.context().cookies()).some(cookie => cookie.value === OUTSIDE_ORG), { message: 'the picked company is open', timeout: 45000 }).toBe(true)
  await page.goto(ROOT + '/dashboard', { waitUntil: 'load' })
  await expect(page.getByRole('combobox', { name: 'Active company' })).toHaveValue(OUTSIDE_ORG)
}

test('the header: no connection keeps the page and what was typed, says so, and works when back', async ({ page }) => {
  await signIn(page)
  await page.goto(ROOT + '/corrective-actions/create', { waitUntil: 'load' })

  const company = page.getByRole('combobox', { name: 'Active company' })
  const title = page.locator('input[name="title"]')
  const dialog = page.getByRole('alertdialog')

  await expect(company).toBeEnabled({ timeout: 45000 })
  await title.fill('Typed before the connection dropped')

  // Twice: it can be tried again.
  for (let attempt = 1; attempt <= 2; attempt++) {
    await page.context().setOffline(true)
    await company.selectOption(OUTSIDE_ORG)
    await expect(dialog).toContainText(NOT_CONFIRMED)
    await expect(page.getByText(MESSAGE)).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Check now' }).click()
    await expect(dialog).toContainText(NOT_CONFIRMED)

    await page.context().setOffline(false)
    await expect(page.getByText(MESSAGE).first()).toBeVisible({ timeout: 20000 })
    await expect(dialog).toHaveCount(0)
    await expect(company).toBeEnabled()
    await expect(company).toHaveValue(HOME_ORG)
    await expect(title).toHaveValue('Typed before the connection dropped')
  }

  await switchWorks(page, company)
})

test('Me: no connection keeps the page, says so beside the box, and works when back', async ({ page }) => {
  await signIn(page)
  await page.goto(ROOT + '/field/me', { waitUntil: 'load' })

  // The message is part of the box's label, so of its name too.
  const company = page.getByRole('combobox', { name: /^Company/ })

  await expect(company).toBeEnabled({ timeout: 45000 })
  await page.context().setOffline(true)

  for (let attempt = 1; attempt <= 2; attempt++) {
    await company.selectOption(OUTSIDE_ORG)
    await expect(page.getByRole('alert').filter({ hasText: NOT_CONFIRMED })).toBeVisible()
    await expect(page.getByText(MESSAGE)).toHaveCount(0)
    await expect(company).toBeEnabled()
    await expect(company).toHaveValue(HOME_ORG)
  }

  await page.context().setOffline(false)
  await expect(page.getByRole('alert').filter({ hasText: MESSAGE })).toBeVisible({ timeout: 20000 })
  await switchWorks(page, company)
})

for (const [place, address, name] of [['the header', '/corrective-actions/create', 'Active company'], ['Me', '/field/me', 'Company']]) {
  test(`${place}: a redirect in answer to the change is followed, not taken for a failure`, async ({ page }) => {
    await signIn(page)
    await page.goto(ROOT + address, { waitUntil: 'load' })

    const company = page.getByRole('combobox', { name, exact: true })

    await expect(company).toBeEnabled({ timeout: 45000 })

    // As when the action itself redirects: the same answer, with the header that says where to.
    await page.route('**' + address, async route => {
      if (!route.request().headers()['next-action']) return route.continue()
      const response = await route.fetch()

      await route.fulfill({ response, headers: { ...response.headers(), 'x-action-redirect': new URL(ROOT + '/my-profile').pathname + ';push' } })
    })
    await company.selectOption(OUTSIDE_ORG)
    await page.waitForURL(url => url.pathname.endsWith('/my-profile'), { timeout: 45000 })
    await expect(page.getByText(MESSAGE)).toHaveCount(0)
  })
}
