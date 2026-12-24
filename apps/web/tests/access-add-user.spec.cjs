/**
 * Add User on Forge Creator's Personnel Access page, in a throwaway company (see port-s26-shared.cjs).
 *
 * - A Forge owner adds somebody new, who is listed with the role and can then open the company.
 * - Adding them again says they are already there. A person Forge knows joins without a second user.
 * - Forge support staff who can't change access don't get the button, and a company's own owner can't open the page.
 * - No sideways scrolling at 390 px.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/access-add-user.spec.cjs --reporter=line --workers=1
 */
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, RUN, addMember, cleanUp, newCompany, newUser, psql } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const EMAIL = `pw-add-user-${RUN}@example.test`.toLowerCase()
const t = {}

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

const open = page => page.goto(`${BASE}/admin/creator/tenants/${t.org.id}/access/users`, { timeout: 240000 })
const form = page => page.locator('[data-add-user]')

const openForm = page =>
  expect(async () => {
    await page.getByRole('button', { name: 'Add User' }).click({ timeout: 1000 })
    await expect(form(page)).toBeVisible({ timeout: 1000 })
  }).toPass()

const add = async (page, email, name) => {
  await form(page).getByLabel('Email').fill(email)
  await form(page).getByLabel('Name').fill(name)
  await form(page).getByLabel('Role').selectOption({ label: t.role })
  await form(page).getByRole('button', { name: 'Add User' }).click()
}

const platformRole = (user, role) => psql(`insert into public.forge_platform_users (user_id, platform_role, is_active) values ('${user.id}', '${role}', true);`)

test.beforeAll(async () => {
  t.owner = await newUser('Add User Owner')
  t.forge = await newUser('Add User Forge')
  t.support = await newUser('Add User Support')
  t.known = await newUser('Add User Known')
  t.org = await newCompany('PW-Add user company', t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  platformRole(t.forge, 'forge_owner')
  platformRole(t.support, 'forge_support')
  t.role = psql(`select name from public.forge_tenant_roles where organization_id = '${t.org.id}' and role_key = 'employee';`)
})

test.afterAll(async () => {
  const people = [t.forge, t.support].filter(Boolean).map(user => `'${user.id}'`)

  if (people.length) psql(`delete from public.forge_platform_users where user_id in (${people.join(',')});`)
  const problems = await cleanUp()

  psql(`delete from auth.users where email = '${EMAIL}';`)
  baseExpect(problems).toEqual([])
  baseExpect(psql(`select count(*) from public.users where email = '${EMAIL}';`)).toBe('0')
})

test('a Forge owner adds somebody new, and somebody Forge already knows', async ({ page }) => {
  await login(page, t.forge)
  await open(page)
  await openForm(page)
  await add(page, EMAIL.toUpperCase(), 'Newly Added')
  // The first save waits for a development server to compile it.
  await expect(form(page).getByRole('status')).toContainText('was added', { timeout: 120000 })
  const row = page.getByRole('row').filter({ hasText: EMAIL })

  await expect(row).toContainText('Newly Added')
  await expect(row).toContainText(t.role)
  await expect(row).toContainText('Active')

  await add(page, EMAIL, 'Newly Added')
  await expect(form(page).getByRole('alert')).toHaveText('That person is already in this company.')

  await add(page, t.known.email, 'Another Name')
  await expect(form(page).getByRole('status')).toContainText('was added')
  await expect(page.getByRole('row').filter({ hasText: t.known.email })).toContainText('Add User Known')
  baseExpect(psql(`select count(*) from public.users where email = '${t.known.email}';`)).toBe('1')

  await page.setViewportSize({ width: 390, height: 800 })
  baseExpect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
})

test('the person added can open the company', async ({ page }) => {
  await login(page, t.known)
  await page.goto(`${BASE}/dashboard`, { timeout: 240000 })
  await expect(page.getByRole('main')).toContainText('PW-Add user company')
})

test('people who may not change access do not get it', async ({ browser }) => {
  const support = await (await browser.newContext()).newPage()

  await login(support, t.support)
  await open(support)
  await expect(support.getByRole('heading', { name: 'Personnel Access' })).toBeVisible()
  await expect(support.getByRole('button', { name: 'Add User' })).toHaveCount(0)

  const owner = await (await browser.newContext()).newPage()

  await login(owner, t.owner)
  await open(owner)
  await owner.waitForURL(/not-authorized/, { timeout: 240000 })
})
