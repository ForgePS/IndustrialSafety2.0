/**
 * Company Settings > Locations: add, edit, deactivate and reactivate; and a person or department keeps a location or
 * division that was deactivated after it was assigned.
 *
 * Run: pnpm exec playwright test apps/web/tests/port-company-locations.spec.cjs --reporter=line --workers=1
 */
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const RUN = Date.now().toString().slice(-6)
const NAME = `PW-LOC ${RUN}`
const made = { people: [], divisions: [] }

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const login = async (page, email = 'admin@forge2.local') => {
  await page.goto(baseURL + '/auth/login', { timeout: 120000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 120000 })
  await page.waitForLoadState('networkidle')
}

const locationNamed = async name => (await rest(`locations?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(name)}&select=*`))[0]

test.afterAll(async () => {
  for (const id of made.people) {
    await rest(`forge_personnel_employment_events?personnel_id=eq.${id}`, { method: 'DELETE' }).catch(() => {})
    await rest(`forge_personnel?id=eq.${id}`, { method: 'DELETE' }).catch(() => {})
  }

  for (const table of ['forge_departments', 'locations', 'divisions']) {
    await rest(`${table}?organization_id=eq.${ORG}&name=like.${encodeURIComponent(NAME + '*')}`, { method: 'DELETE' }).catch(() => {})
  }
})

test('a location is added, edited, deactivated and reactivated', async ({ page }) => {
  await login(page)
  await open(page, '/company/settings')
  await page.getByRole('link', { name: 'Manage locations' }).click()
  await expect(page.getByRole('heading', { name: 'Locations', exact: true })).toBeVisible({ timeout: 60000 })

  // The country has to be a two-letter code.
  await page.locator('#location-name').fill(NAME)
  await page.locator('#location-code').fill(`L${RUN}`)
  await page.locator('#location-city').fill('Stuttgart')
  await page.locator('#location-state_region').fill('AR')
  await page.locator('#location-country_code').fill('U')
  await page.getByRole('button', { name: 'Add Location' }).click()
  await expect(page.getByText('Country should be a two-letter code, for example US.')).toBeVisible({ timeout: 30000 })
  await page.locator('#location-country_code').fill('us')
  await page.getByRole('button', { name: 'Add Location' }).click()
  const row = page.getByTestId(`location-row-${NAME}`)

  await expect(row).toContainText(`(L${RUN})`, { timeout: 30000 })
  await expect(row).toContainText('Stuttgart, AR')
  await expect(page.locator('#location-name')).toHaveValue('')
  expect(await locationNamed(NAME)).toMatchObject({ code: `L${RUN}`, country_code: 'US', is_active: true, address_line_1: null, division_id: null })

  // The same name or code in another case is refused.
  await page.locator('#location-name').fill(NAME.toLowerCase())
  await page.getByRole('button', { name: 'Add Location' }).click()
  await expect(page.getByText('A location with this name already exists.')).toBeVisible({ timeout: 30000 })
  await page.locator('#location-name').fill(`${NAME} B`)
  await page.locator('#location-code').fill(`l${RUN}`)
  await page.getByRole('button', { name: 'Add Location' }).click()
  await expect(page.getByText('Another location already uses this code.')).toBeVisible({ timeout: 30000 })

  // Editing keeps what isn't changed.
  await row.getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('#location-city')).toHaveValue('Stuttgart')
  await page.locator('#location-address_line_1').fill('1 Mill Rd')
  await page.getByRole('button', { name: 'Save Location' }).click()
  await expect(row).toContainText('1 Mill Rd, Stuttgart, AR', { timeout: 30000 })
  const saved = await locationNamed(NAME)

  expect(saved).toMatchObject({ code: `L${RUN}`, address_line_1: '1 Mill Rd', city: 'Stuttgart' })

  // Nothing uses it, so it is deactivated at once and no longer offered.
  await row.getByRole('button', { name: 'Deactivate' }).click()
  await expect(row).toContainText('Inactive', { timeout: 30000 })
  await open(page, '/personnel/structure')
  await expect(page.locator('#department-location')).not.toContainText(NAME)
  await open(page, '/company/locations')
  await row.getByRole('button', { name: 'Reactivate' }).click()
  await expect(row).not.toContainText('Inactive', { timeout: 30000 })

  const log = await rest(`forge_creator_audit_log?entity_id=eq.${saved.id}&select=action&order=created_at`)

  expect(log.map(item => item.action)).toEqual(['location.created', 'location.updated', 'location.deactivated', 'location.reactivated'])
})

test('a location in use asks first, and its people and departments keep it', async ({ page }) => {
  const location = await locationNamed(NAME)
  const [division] = await rest('divisions', { method: 'POST', body: { organization_id: ORG, name: `${NAME} Div` } })

  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: 'Lee', last_name: NAME, employee_number: `LOC-${RUN}`, employment_status: 'active', location_id: location.id, division_id: division.id }
  })

  made.people.push(person.id)
  await rest('forge_departments', { method: 'POST', body: { organization_id: ORG, name: `${NAME} Dept`, location_id: location.id } })

  await login(page)
  await open(page, '/company/locations')
  const row = page.getByTestId(`location-row-${NAME}`)

  await row.getByRole('button', { name: 'Deactivate' }).click()
  await expect(row).toContainText('Used by 1 person and 1 department.')
  await row.getByRole('button', { name: 'Keep active' }).click()
  expect((await locationNamed(NAME)).is_active).toBe(true)
  await row.getByRole('button', { name: 'Deactivate' }).click()
  await row.getByRole('button', { name: 'Deactivate anyway' }).click()
  await expect(row).toContainText('Inactive', { timeout: 30000 })
  await rest(`divisions?id=eq.${division.id}`, { method: 'PATCH', body: { is_active: false } })

  // The person still shows both, and can be saved.
  await open(page, `/personnel/${person.id}`)
  await expect(page.locator('#location_id')).toHaveValue(location.id)
  await expect(page.locator('#location_id option:checked')).toHaveText(`${NAME} (L${RUN}) (inactive)`)
  await expect(page.locator('#division_id option:checked')).toHaveText(`${NAME} Div (inactive)`)
  await page.locator('#job_title').fill('Welder')
  await page.getByRole('button', { name: 'Save Personnel' }).click()
  await expect(page.getByText('Personnel record updated.')).toBeVisible({ timeout: 30000 })
  expect((await rest(`forge_personnel?id=eq.${person.id}&select=job_title,location_id,division_id`))[0]).toEqual({ job_title: 'Welder', location_id: location.id, division_id: division.id })

  // So can the department, but neither is offered to anyone new.
  await open(page, '/personnel/structure')
  const department = page.getByTestId(`department-row-${NAME} Dept`)

  await expect(department).toContainText(NAME)
  await expect(page.locator('#department-location')).not.toContainText(NAME)
  await department.getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('#department-location option:checked')).toHaveText(`${NAME} (L${RUN}) (inactive)`)
  await open(page, '/personnel/create')
  await expect(page.locator('#location_id')).not.toContainText(NAME)
})

test('someone without company settings rights cannot open it', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await page.goto(baseURL + '/company/locations')
  await page.waitForURL(url => !url.pathname.startsWith('/company/locations'), { timeout: 60000 })
})
