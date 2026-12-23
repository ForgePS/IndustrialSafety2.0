/**
 * Field slice F1 browser check: the Field app's frame, Home, My Work, Report and Me, as an employee on a phone.
 *
 * - On a phone, the dashboard offers the Field app; dismissing it is remembered.
 * - /field shows the five tabs and a due-work summary; an overdue task assigned to the employee is in My Work's
 *   Overdue group, linked to its page.
 * - Report offers only the types the employee may create; Equipment problem is always there.
 * - On a tablet the tabs are a rail down the side.
 * - With field.access denied, /field sends the employee to the full site, and the banner and menu link are gone.
 *
 * The task is tagged "PW-F1 <run>"; clean-up removes it and the permission override.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f1-shell.spec.cjs --reporter=line --workers=1
 */
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TASK_TITLE = `PW-F1 ${RUN} overdue task`
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)
test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'user@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const removeOverride = () =>
  psql(
    `delete from public.forge_user_permission_overrides where organization_id = '${ORG}' and user_id = '${EMPLOYEE}' and permission_id = (select id from public.forge_permission_registry where permission_key = 'field.access');`
  )

let taskId = ''

test.beforeAll(() => {
  removeOverride()
  taskId = psql(
    `insert into public.forge_tasks (organization_id, task_number, title, status, assigned_user_id, location_id, due_at)
     values ('${ORG}', 'PW-F1-${RUN}', '${TASK_TITLE}', 'open', '${EMPLOYEE}', '${LOCATION}', now() - interval '3 days') returning id;`
  ).trim()
})

test.afterAll(() => {
  psql(`delete from public.forge_tasks where organization_id = '${ORG}' and title like 'PW-F1 ${RUN}%';`)
  removeOverride()
})

test('the dashboard offers the Field app on a phone, and remembers a dismissal', async ({ page }) => {
  await login(page)
  await open(page, '/dashboard')

  const banner = page.getByTestId('field-banner')

  await expect(banner).toBeVisible({ timeout: 60000 })
  await expect(banner.getByRole('link')).toHaveAttribute('href', '/field')
  await banner.getByRole('button', { name: 'Dismiss' }).click()
  await expect(banner).toBeHidden()
  await open(page, '/dashboard')
  await expect(page.getByRole('heading', { name: /Dashboard/ })).toBeVisible()
  await expect(page.getByTestId('field-banner')).toBeHidden()
})

test('Home and My Work show the overdue task, with the five tabs', async ({ page }) => {
  await login(page)
  await open(page, '/field')

  const tabs = page.getByRole('navigation', { name: 'Field app' })

  for (const name of ['Home', 'My Work', 'Scan', 'Report', 'Me']) await expect(tabs.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible()
  await expect(tabs.getByRole('link', { name: /^Home/ })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('field-company')).toHaveText(/Cypress Bend Rice Mill/i)
  await expect(page.getByTestId('field-summary')).toContainText(/\d+ overdue/)
  // Home lists the first five due items; older overdue work may come first, so the task is checked in My Work.
  await expect(page.locator('main [data-work-item]').first()).toBeVisible()

  await tabs.getByRole('link', { name: /^My Work/ }).click()
  await page.waitForURL(/\/field\/work$/)

  const overdue = page.locator('[data-work-bucket="overdue"]')

  await expect(overdue.getByRole('link', { name: new RegExp(TASK_TITLE) })).toHaveAttribute('href', `/tasks/${taskId}`)
  await expect(overdue).toContainText('Overdue')

  await open(page, '/field/work?kind=task')
  await expect(page.locator('[data-work-item]').first()).toBeVisible()
  expect(await page.locator('[data-work-item]:not([data-work-item="task"])').count()).toBe(0)
})

test('Report offers only what the employee may create', async ({ page }) => {
  const allowed = new Set(
    psql(
      `select p.permission_key from public.forge_tenant_user_roles ur
       join public.forge_tenant_role_permissions rp on rp.role_id = ur.role_id and rp.allowed
       join public.forge_permission_registry p on p.id = rp.permission_id
       where ur.organization_id = '${ORG}' and ur.user_id = '${EMPLOYEE}';`
    )
      .trim()
      .split('\n')
  )

  await login(page)
  await open(page, '/field/report')
  await expect(page.locator('[data-report-type="equipment"]')).toHaveAttribute('href', '/field/report/equipment')

  for (const [key, permission] of [
    ['incident', 'incidents.create'],
    ['observation', 'observations.create'],
    ['action', 'corrective_actions.create']
  ]) {
    expect(await page.locator(`[data-report-type="${key}"]`).count(), key).toBe(allowed.has(permission) ? 1 : 0)
  }
})

test('Me shows the person and links back to the full site', async ({ page }) => {
  await login(page)
  await open(page, '/field/me')
  await expect(page.getByTestId('field-me-name')).not.toBeEmpty()
  await expect(page.getByTestId('field-full-site')).toHaveAttribute('href', '/dashboard')
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
})

test('on a tablet the tabs are a rail down the side', async ({ page }) => {
  await login(page)
  await page.setViewportSize({ width: 820, height: 1180 })
  await open(page, '/field')

  const box = await page.getByRole('navigation', { name: 'Field app' }).boundingBox()

  expect(box.x).toBe(0)
  expect(box.width).toBeLessThan(120)
  expect(box.height).toBeGreaterThan(800)
})

test('without field.access the Field app is closed', async ({ page }) => {
  psql(
    `insert into public.forge_user_permission_overrides (organization_id, user_id, permission_id, override_state, scope)
     select '${ORG}', '${EMPLOYEE}', id, 'deny', null from public.forge_permission_registry where permission_key = 'field.access'
     on conflict (organization_id, user_id, permission_id) do update set override_state = 'deny';`
  )

  await login(page)
  await open(page, '/field')
  await page.waitForURL(/\/dashboard/)
  await page.evaluate(userId => window.localStorage.removeItem(`forge-field-banner-dismissed:${userId}`), EMPLOYEE)
  await open(page, '/dashboard')
  await expect(page.getByRole('heading', { name: /Dashboard/ })).toBeVisible()
  await expect(page.getByTestId('field-banner')).toBeHidden()
  await page.getByRole('button', { name: /F2|User|^[A-Z]{1,4}$/ }).last().click()
  await expect(page.getByTestId('user-menu-field-app')).toHaveCount(0)
})
