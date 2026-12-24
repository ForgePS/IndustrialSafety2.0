/**
 * Port slice 45 browser checks: 1.0's records in the other eleven modules, in a throwaway company (see
 * port-s26-shared.cjs). Searching, paging and one record's page are checked by port-s44-legacy-records.spec.cjs.
 *
 * - Each module's overview leads an owner to its own records only, and each opens.
 * - Someone limited to a location sees only that location's, in every module they may view.
 * - A person's page lists their records from every module the viewer may see, and no others.
 * - No sideways scrolling at 390 px.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/port-s45-legacy-records.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, addMember, addPerson, asMember, cleanUp, newCompany, newUser, psql } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const PATHS = {
  hot_work: '/permits/hot-work',
  confined_space: '/permits/confined-space',
  heights: '/permits/working-at-heights',
  electrical: '/permits/electrical',
  chemicals: '/chemicals',
  warehouse: '/warehouse',
  manufacturing: '/manufacturing',
  contractors: '/contractors',
  process_safety: '/process-safety',
  environmental: '/environmental',
  emergency_response: '/emergency'
}
const MODULES = Object.keys(PATHS)
const ids = Object.fromEntries(MODULES.map(module => [module, { north: crypto.randomUUID(), south: crypto.randomUUID() }]))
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

test.beforeAll(async () => {
  t.owner = await newUser('S45 Owner')
  t.org = await newCompany('PW-S45 company', t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.alice = await asMember(t.org, 'Alice', { role: 'employee', locations: [t.org.north] })
  t.person = (await addPerson(t.org, 'Alice', { user: t.alice, location: t.org.north })).id
  const rows = MODULES.flatMap(module => ['north', 'south'].map(place => `('${ids[module][place]}', '${t.org.id}', '${module}', '${module} ${place}', '${t.org[place]}', '${t.person}', '${module} ${place}', '2026-05-04', '2026-05-05')`))

  psql(`insert into public.forge_legacy_records (id, organization_id, module, title, location_id, personnel_id, search_text, created_at, updated_at) values ${rows.join(', ')};`)
})

test.afterAll(async () => {
  baseExpect(await cleanUp()).toEqual([])
})

test("each module's overview leads to its own records, and each opens", async ({ page }) => {
  await login(page, t.owner)
  for (const module of MODULES) {
    await go(page, PATHS[module])
    await expect(page.locator('[data-legacy-records-link]'), module).toContainText('2 records were copied')
    await expect(page.locator('[data-legacy-records-link] a')).toHaveAttribute('href', new RegExp(PATHS[module] + '/records$'))
    await go(page, PATHS[module] + '/records')
    await expect(page.locator('[data-legacy-record]'), module).toHaveCount(2)
    await row(page, module + ' south').getByRole('link').click()
    await page.waitForURL('**' + PATHS[module] + '/records/' + ids[module].south, { timeout: 240000 })
    await expect(page.getByRole('heading', { name: module + ' south' })).toBeVisible()
  }

  // A record opens only in its own module.
  await go(page, '/permits/hot-work/records/' + ids.heights.north)
  await expect(page.getByRole('heading', { name: 'heights north' })).toHaveCount(0)
})

test("someone limited to a location sees only that location's", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  const seen = []

  await login(page, t.alice)
  for (const module of MODULES) {
    await go(page, PATHS[module] + '/records')
    await expect(row(page, module + ' south')).toHaveCount(0)
    if (await row(page, module + ' north').count()) {
      seen.push(module)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), module).toBeLessThanOrEqual(1)
    }
    await go(page, PATHS[module] + '/records/' + ids[module].south)
    await expect(page.getByRole('heading', { name: module + ' south' })).toHaveCount(0)
  }
  // Which modules an employee may view is the role's to say; high-risk work is one.
  expect(seen).toEqual(expect.arrayContaining(['hot_work', 'confined_space', 'heights', 'electrical']))
  await page.context().close()
})

test("a person's page lists the records about them from every module", async ({ page }) => {
  await login(page, t.owner)
  await go(page, '/personnel/' + t.person)
  const card = page.getByTestId('personnel-legacy-records')

  await expect(card.getByRole('listitem')).toHaveCount(MODULES.length * 2)
  // `next dev` can lose a click made just after a page loads; a production build does not.
  await page.waitForLoadState('networkidle')
  await card.getByRole('link', { name: 'emergency_response north' }).click()
  await page.waitForURL('**/emergency/records/' + ids.emergency_response.north, { timeout: 240000 })
})
