/**
 * Port slice 44 browser checks: 1.0's forklift, crane and machine safety records, in a throwaway company (see
 * port-s26-shared.cjs).
 *
 * - An owner reaches them from each module's overview, searches, pages, and opens one with every field.
 * - Someone limited to a location sees only that location's, and can't open another's by its address.
 * - The person a record is about shows it. A module without records shows no way in.
 * - No sideways scrolling at 390 px.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/port-s44-legacy-records.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, addMember, addPerson, asMember, cleanUp, newCompany, newUser, psql } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const t = { north: crypto.randomUUID(), south: crypto.randomUUID(), plan: crypto.randomUUID() }

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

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

test.beforeAll(async () => {
  t.owner = await newUser('S44 Owner')
  t.org = await newCompany('PW-S44 company', t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.alice = await asMember(t.org, 'Alice', { role: 'employee', locations: [t.org.north] })
  t.person = (await addPerson(t.org, 'Alice', { user: t.alice, location: t.org.north })).id
  psql(`
    insert into public.forge_legacy_records (id, organization_id, module, title, category, status, location_id, location_text, personnel_id, details, search_text, created_at, updated_at) values
      ('${t.north}', '${t.org.id}', 'forklifts', 'Operator evaluation', 'Operators', 'Draft', '${t.org.north}', 'Dock 3', '${t.person}', '[{"label": "Truck class", "value": "IV"}, {"label": "Remarks", "value": "50%_done"}]', 'operator evaluation operators draft dock 3 iv 50%_done', '2026-05-04', '2026-05-05'),
      ('${t.south}', '${t.org.id}', 'forklifts', 'South truck', null, 'Active', '${t.org.south}', null, null, '[]', 'south truck active', '2026-05-03', '2026-05-03'),
      ('${t.plan}', '${t.org.id}', 'cranes', 'Lift the boiler', 'Lift plans', 'Approved', null, null, null, '[]', 'lift the boiler lift plans approved', '2026-05-08', '2026-05-08');
    insert into public.forge_legacy_records (organization_id, module, title, search_text, created_at, updated_at)
    select '${t.org.id}', 'forklifts', 'Truck ' || n, 'truck ' || n, '2026-01-01', '2026-01-01' from generate_series(1, 30) n;`)
})

test.afterAll(async () => {
  baseExpect(await cleanUp()).toEqual([])
})

test('an owner reads, searches and pages the records', async ({ page }) => {
  await login(page, t.owner)
  await go(page, '/forklifts')
  await expect(page.locator('[data-legacy-records-link]')).toContainText('32 records were copied')
  await page.locator('[data-legacy-records-link] a').click()
  await expect(page.locator('[data-legacy-total="32"]')).toBeVisible({ timeout: 240000 })
  await expect(page.locator('[data-legacy-record]')).toHaveCount(25)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await page.getByRole('link', { name: 'Next' }).click()
  await expect(page.locator('[data-legacy-record]')).toHaveCount(7)

  // "%" and "_" are looked for as typed.
  await go(page, '/forklifts/records?q=' + encodeURIComponent('50%_ evaluation'))
  await expect(page.locator('[data-legacy-total="1"]')).toBeVisible()
  await go(page, '/forklifts/records?q=' + encodeURIComponent('t%k'))
  await expect(page.getByText('No records match.')).toBeVisible()

  await go(page, '/forklifts/records/' + t.north)
  await expect(page.getByRole('heading', { name: 'Operator evaluation' })).toBeVisible()
  await expect(page.locator('[data-legacy-section="Record"]')).toContainText('Dock 3')
  await expect(page.locator('[data-legacy-section="Details"]')).toContainText('Truck class')
  await expect(page.locator('main').getByRole('button', { name: /save|edit|delete/i })).toHaveCount(0)
})

test('cranes has its own, and machines, with none, shows no way in', async ({ page }) => {
  await login(page, t.owner)
  await go(page, '/cranes')
  await expect(page.locator('[data-legacy-records-link]')).toContainText('1 record was copied')
  await go(page, '/cranes/records')
  await expect(row(page, 'Lift the boiler')).toBeVisible()
  await go(page, '/cranes/records/' + t.north)
  await expect(page.getByText('Operator evaluation')).toHaveCount(0)
  await go(page, '/machines')
  await expect(page.getByRole('heading', { name: 'Machine Safety' })).toBeVisible()
  await expect(page.locator('[data-legacy-records-link]')).toHaveCount(0)
  await go(page, '/machines/records')
  await expect(page.getByText('No records from Forge 1.0.')).toBeVisible()
})

test("someone limited to a location sees only that location's", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()

  await login(page, t.alice)
  await go(page, '/forklifts/records')
  await expect(page.locator('[data-legacy-total="1"]')).toBeVisible()
  await expect(row(page, 'Operator evaluation')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
  await go(page, '/forklifts/records/' + t.south)
  await expect(page.getByText('South truck')).toHaveCount(0)
  await page.context().close()
})

test('the person it is about shows it', async ({ page }) => {
  await login(page, t.owner)
  await go(page, '/personnel/' + t.person)
  await expect(page.getByTestId('personnel-legacy-records')).toContainText('Operator evaluation')
  // `next dev` can lose a click made just after a page loads; a production build does not.
  await page.waitForLoadState('networkidle')
  await page.getByTestId('personnel-legacy-records').getByRole('link', { name: 'Operator evaluation' }).click()
  await page.waitForURL('**/forklifts/records/' + t.north, { timeout: 240000 })
})
