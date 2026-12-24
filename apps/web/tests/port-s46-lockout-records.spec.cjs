/**
 * Port slice 46 browser checks: 1.0's lockouts, in a throwaway company (see port-s26-shared.cjs). Searching and paging
 * are checked by port-s44-legacy-records.spec.cjs.
 *
 * - The Lockouts page leads to them, open or history, and one opens with its steps on their own lines.
 * - Someone limited to a location sees only that location's, and none by its address.
 * - No sideways scrolling at 390 px.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/port-s46-lockout-records.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, addMember, asMember, cleanUp, newCompany, newUser, psql } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const ids = { north: crypto.randomUUID(), south: crypto.randomUUID() }
const t = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const login = async (page, user) => {
  await page.goto(BASE + '/auth/login', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  await page.locator('input[name="email"]').fill(user.email)
  await page.locator('input[name="password"]').fill(PASSWORD)
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const go = (page, path) => page.goto(BASE + path, { timeout: 240000 })
const row = (page, title) => page.locator(`[data-legacy-record="${title}"]`)
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test.beforeAll(async () => {
  t.owner = await newUser('S46 Owner')
  t.org = await newCompany('PW-S46 company', t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.alice = await asMember(t.org, 'Alice', { role: 'supervisor', locations: [t.org.north] })
  const details = JSON.stringify([{ label: 'Authorized employee', value: 'Lee' }, { label: 'Steps', value: '1. Stop the pump\n2. Lock the breaker' }])

  psql(`insert into public.forge_legacy_records (id, organization_id, module, title, status, location_id, details, search_text, created_at, updated_at) values ${['north', 'south'].map(place => `('${ids[place]}', '${t.org.id}', 'loto', 'Lockout ${place}', 'Closed', '${t.org[place]}', '${details}', 'lockout ${place}', '2026-05-04', '2026-05-05')`).join(', ')};`)
})

test.afterAll(async () => {
  baseExpect(await cleanUp()).toEqual([])
})

test('the Lockouts page leads to them, and one opens with its steps', async ({ page }) => {
  await login(page, t.owner)
  for (const path of ['/loto/lockouts', '/loto/lockouts?view=history']) {
    await go(page, path)
    await expect(page.locator('[data-legacy-records-link]')).toContainText('2 records were copied')
  }
  // `next dev` can lose a click made just after a page loads; a production build does not.
  await page.waitForLoadState('networkidle')
  await page.locator('[data-legacy-records-link] a').click()
  await page.waitForURL('**/loto/records', { timeout: 240000 })
  await expect(page.locator('[data-legacy-record]')).toHaveCount(2)
  await page.waitForLoadState('networkidle')
  await row(page, 'Lockout south').getByRole('link').click()
  await page.waitForURL('**/loto/records/' + ids.south, { timeout: 240000 })
  await expect(page.getByRole('heading', { name: 'Lockout south' })).toBeVisible()
  const steps = page.locator('[data-legacy-section="Details"] dd').filter({ hasText: 'Stop the pump' })

  expect((await steps.innerText()).split('\n')).toEqual(['1. Stop the pump', '2. Lock the breaker'])
})

test("someone limited to a location sees only that location's", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()

  await login(page, t.alice)
  await go(page, '/loto/lockouts')
  await expect(page.locator('[data-legacy-records-link]')).toContainText('1 record was copied')
  await go(page, '/loto/records')
  await expect(row(page, 'Lockout north')).toBeVisible()
  await expect(row(page, 'Lockout south')).toHaveCount(0)
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  await go(page, '/loto/records/' + ids.north)
  await expect(page.getByRole('heading', { name: 'Lockout north' })).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  await go(page, '/loto/records/' + ids.south)
  await expect(page.getByRole('heading', { name: 'Lockout south' })).toHaveCount(0)
  await page.context().close()
})
