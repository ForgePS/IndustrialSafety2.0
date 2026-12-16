/**
 * Browser checks for the medical refusal acknowledgment on incidents (port of 1.0 Incidents -> Medical Refusals,
 * plus the Patient Statement): fill the acknowledgment on a draft medical refusal incident, the save is refused
 * without the employee signature, it saves with one, the patient statement persists, then shows read-only on the
 * submitted incident and on the printable acknowledgment, which also prints every decision option, both signatures and
 * the company logo set on Company Settings.
 *
 * Run: pnpm exec playwright test apps/web/tests/incident-medical-refusal.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { test, expect } = require('@playwright/test')

const envPath = path.join(__dirname, '../.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-6)
// A small placeholder logo (PNG).
const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAAAcCAIAAAARGi3VAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAzElEQVR4nO2YQQ6AIAwE+4j9/1fx4EUTpUp3pZLO1YQOYyKqtaKL9S8XFcihAjlUoKmBcEY6S+Rg32gdEU0UOdjHZjuKoSIHfiDcSwz4TXcgB8KD2epGXAdmIDyeqmtEd6AFwss9KxopHDiBMLRbbiORAyEQAvtkNdI5RAMhvMPkK4QCIf39j68zHgh/eILEVzsFWu8MeosfaLG3mAH8QCu9B8extb+k4lw8pOHR9GRw6J1iGcyQwME55jFPK49D/ZN2qEAOFcihArU+G60Hix1Of0LKAAAAAElFTkSuQmCC',
  'base64'
)
const STATEMENT = `I twisted my ankle stepping off the dock plate ${RUN}.\nIt feels fine now and I would rather finish my shift.`

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

const rest = async (pathname, { method = 'GET', body, prefer } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: prefer || 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

async function login(page, email) {
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

const open = async (page, url) => {
  await page.goto(baseURL + url)
  await page.waitForLoadState('networkidle')
}

const sign = async (page, pad) => {
  await pad.scrollIntoViewIfNeeded()
  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 20, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 120, box.y + 90, { steps: 8 })
  await page.mouse.move(box.x + 220, box.y + 50, { steps: 8 })
  await page.mouse.up()
}

const fixture = { incident: null }
const stored = async () => (await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}&select=status,medical_refusal`))[0]

test.beforeAll(async () => {
  // The incident form requires a Location.
  const [location] = await rest(`/rest/v1/locations?organization_id=eq.${ORG}&is_active=eq.true&select=id&order=name&limit=1`)
  const [incident] = await rest('/rest/v1/forge_incidents', {
    method: 'POST',
    body: {
      organization_id: ORG,
      incident_number: `INC-MR-${RUN}`,
      status: 'draft',
      incident_type: 'medical_refusal',
      severity: 'minor',
      location_id: location.id,
      occurred_at: new Date(Date.now() - 3_600_000).toISOString(),
      reported_by_user_id: ADMIN,
      summary: `Medical refusal at the dock ${RUN}`,
      created_by: ADMIN
    }
  })

  fixture.incident = incident
})

test.afterAll(async () => {
  await rest(`/rest/v1/organizations?id=eq.${ORG}`, { method: 'PATCH', body: { logo_path: null }, prefer: 'return=minimal' }).catch(() => {})
  if (fixture.incident) {
    await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {})
  }
})

test('the patient fills in the statement and it saves with the acknowledgment', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/incidents/' + fixture.incident.id)

  const section = page.getByTestId('medical-refusal-section')

  await expect(section).toBeVisible({ timeout: 60000 })

  for (const checkbox of await section.locator('fieldset').first().getByRole('checkbox').all()) await checkbox.check()
  await section.getByRole('checkbox', { name: 'First Aid', exact: true }).check()
  await section.getByLabel('I decline all medical evaluation and treatment offered at this time.').check()
  await section.getByLabel('Patient Statement').fill(STATEMENT)
  await section.getByLabel('Employee acknowledges and agrees with the statement above.').check()
  await section.locator('#medical-refusal-employee-signed-at').fill('2026-12-15T09:30')
  await section.locator('#medical-refusal-witness-name').fill('Pat Lee')
  await section.locator('#medical-refusal-witness-title').fill('Shift Supervisor')

  // No employee signature yet: refused, nothing stored.
  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.getByText('Employee signature is required.')).toBeVisible()
  expect((await stored()).medical_refusal).toBeNull()

  await sign(page, section.getByTestId('signature-pad').first())
  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.locator('[data-sonner-toast]').last()).toContainText('Incident updated.', { timeout: 30000 })

  await expect.poll(async () => (await stored()).medical_refusal?.patientStatement, { timeout: 15000 }).toBe(STATEMENT)
  const refusal = (await stored()).medical_refusal

  expect(refusal.employeeDecision).toBe('decline-all')
  expect(refusal.servicesOffered).toEqual(['first-aid'])
  expect(refusal.employeeSignature).toMatch(/^data:image\/png;base64,/)
  expect(refusal.witnessName).toBe('Pat Lee')

  // Reload: the statement is still in the form and the saved signature is shown, not a blank pad.
  await open(page, '/incidents/' + fixture.incident.id)
  await expect(section.getByLabel('Patient Statement')).toHaveValue(STATEMENT)
  await expect(section.getByRole('img', { name: 'Employee signature' })).toBeVisible()
})

test('the statement shows on the submitted incident and on the printed acknowledgment', async ({ page }) => {
  await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}`, { method: 'PATCH', body: { status: 'submitted' }, prefer: 'return=minimal' })
  await login(page, 'admin@forge2.local')
  await open(page, '/incidents/' + fixture.incident.id)

  const details = page.getByTestId('medical-refusal-details')

  await expect(details).toBeVisible({ timeout: 60000 })
  await expect(details.getByTestId('medical-refusal-patient-statement')).toHaveText(STATEMENT)
  await expect(details.getByText('Pat Lee (Shift Supervisor)')).toBeVisible()
  await expect(details.getByRole('img', { name: 'Employee signature' })).toBeVisible()

  await details.getByRole('link', { name: 'Print acknowledgment' }).click()
  await page.waitForURL(`**/incidents/${fixture.incident.id}/medical-refusal/print`)
  await expect(page.getByTestId('medical-refusal-print-statement')).toHaveText(STATEMENT)
  await expect(page.getByRole('heading', { name: 'Medical Evaluation / Treatment Refusal Acknowledgment' })).toBeVisible()
})

test('the printout carries the company logo, every decision option and the signature', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/company/settings')

  const card = page.getByTestId('company-logo')

  await expect(card).toBeVisible({ timeout: 60000 })

  // A file that is not a PNG or JPEG (whatever its name) is refused.
  await card.getByLabel('Logo image').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') })
  await card.getByRole('button', { name: /Upload logo|Replace logo/ }).click()
  await expect(page.getByText('Choose a PNG or JPEG image for the logo.')).toBeVisible({ timeout: 30000 })

  await card.getByLabel('Logo image').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: LOGO_PNG })
  await card.getByRole('button', { name: /Upload logo|Replace logo/ }).click()
  await expect(card.getByTestId('company-logo-image')).toBeVisible({ timeout: 30000 })
  expect((await rest(`/rest/v1/organizations?id=eq.${ORG}&select=logo_path`))[0].logo_path).toMatch(new RegExp(`^${ORG}/logo-.+\\.png$`))

  await open(page, `/incidents/${fixture.incident.id}/medical-refusal/print`)

  const loaded = locator => locator.evaluate(image => image.complete && image.naturalWidth > 0)

  await expect(page.getByTestId('medical-refusal-print-logo')).toBeVisible({ timeout: 60000 })
  expect(await loaded(page.getByTestId('medical-refusal-print-logo'))).toBe(true)
  expect(await loaded(page.getByRole('img', { name: 'Employee signature' }))).toBe(true)

  const decisions = page.getByTestId('medical-refusal-print-decisions').getByRole('listitem')

  await expect(decisions).toHaveCount(4)
  await expect(decisions.nth(2)).toContainText('I decline ambulance transportation and intend to seek medical evaluation by another means.')
  await expect(page.getByText('In your own words, describe what happened')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Additional comments / observations' })).toBeVisible()

  // Removing the logo takes it off the printout.
  await open(page, '/company/settings')
  await card.getByRole('button', { name: 'Remove' }).click()
  await expect(card.getByText('No logo')).toBeVisible({ timeout: 30000 })
  await open(page, `/incidents/${fixture.incident.id}/medical-refusal/print`)
  await expect(page.getByTestId('medical-refusal-print-logo')).toHaveCount(0)
})
