/**
 * Browser checks for the Drug & Alcohol incident type (port of 1.0 Incidents -> Drug/Alcohol): on a draft incident of
 * that type, the supervisor's reasonable suspicion observation shows with 1.0's signs and testing windows; the save is
 * refused without the supervisor's signature and without a consent form, then saves with both (the consent form
 * defaulting to Reasonable suspicion); the submitted incident shows the observation read-only, and the printout has
 * the company logo, every sign with the observed ones checked, the narrative and the signature.
 *
 * Run: pnpm exec playwright test apps/web/tests/incident-reasonable-suspicion.spec.cjs --reporter=line --workers=1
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
  await pad.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 20, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 120, box.y + 90, { steps: 8 })
  await page.mouse.move(box.x + 220, box.y + 50, { steps: 8 })
  await page.mouse.up()
}

const NARRATIVE = `Strong odor of alcohol at the scale house ${RUN}; swaying while standing.`
const fixture = { incident: null }
const stored = async () => (await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}&select=status,incident_type,reasonable_suspicion,drug_alcohol_consents`))[0]

test.beforeAll(async () => {
  const [location] = await rest(`/rest/v1/locations?organization_id=eq.${ORG}&is_active=eq.true&select=id&order=name&limit=1`)
  const [incident] = await rest('/rest/v1/forge_incidents', {
    method: 'POST',
    body: {
      organization_id: ORG,
      incident_number: `INC-RS-${RUN}`,
      status: 'draft',
      incident_type: 'drug_alcohol',
      severity: 'minor',
      location_id: location.id,
      occurred_at: new Date(Date.now() - 3_600_000).toISOString(),
      reported_by_user_id: ADMIN,
      summary: `Reasonable suspicion at the scale house ${RUN}`,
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

test('the observation is refused until signed and a consent form is added, then saves', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/incidents/' + fixture.incident.id)

  const section = page.getByTestId('reasonable-suspicion-section')

  await expect(section).toBeVisible({ timeout: 60000 })
  await expect(section.getByLabel('Observed date / time')).not.toHaveValue('')
  await section.getByLabel('Observed date / time').fill('2026-12-16T07:40')
  await expect(section.getByTestId('reasonable-suspicion-deadlines')).toContainText('alcohol test by 12/16/2026 9:40 AM')
  await expect(section.getByTestId('reasonable-suspicion-deadlines')).toContainText('drug test by 12/17/2026 3:40 PM')

  await section.getByLabel('Yes - DOT rules apply').check()
  await expect(section.getByText('DOT reasonable-suspicion testing must be ordered by a supervisor')).toBeVisible()
  await section.getByLabel('Supervisor has completed reasonable-suspicion training').check()
  await section.getByLabel('Odor of alcohol').check()
  await section.getByLabel('Unsteady gait, stumbling, or swaying').check()
  await section.getByLabel('What did you observe?').fill(NARRATIVE)
  await section.getByLabel('Observing supervisor').fill('Pat Lee')
  await section.locator('#rs-observer-title').fill('Shift Supervisor')
  await section.getByLabel('Employee removed from safety-sensitive duty').check()
  await section.getByLabel('Removed from duty date / time').fill('2026-12-16T07:45')
  await section.getByLabel('Transportation (employee must not drive)').selectOption('company-escort')

  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.getByText('The observing supervisor must sign the observation.')).toBeVisible()

  await sign(page, section.getByTestId('signature-pad').first())
  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.getByText('Add a drug & alcohol consent form for the employee being tested.')).toBeVisible()
  expect((await stored()).reasonable_suspicion).toBeNull()

  const consents = page.getByTestId('drug-alcohol-section')

  await consents.getByRole('button', { name: 'Add consent form' }).click()
  const form = consents.getByTestId('drug-alcohol-consent').first()

  await expect(form.getByLabel('Reason for testing')).toHaveValue('reasonable-suspicion')
  await form.getByRole('combobox', { name: 'Employee' }).fill(`Jo Tester ${RUN}`)
  for (const checkbox of await form.locator('fieldset').first().getByRole('checkbox').all()) await checkbox.check()
  await form.getByRole('checkbox', { name: 'Alcohol', exact: true }).check()
  await sign(page, form.getByTestId('signature-pad').first())

  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.locator('[data-sonner-toast]').last()).toContainText('Incident updated.', { timeout: 30000 })
  await expect.poll(async () => (await stored()).reasonable_suspicion?.observationNarrative, { timeout: 15000 }).toBe(NARRATIVE)

  const saved = await stored()

  expect(saved.incident_type).toBe('drug_alcohol')
  expect(saved.reasonable_suspicion).toMatchObject({
    observedAt: '2026-12-16T07:40',
    indicators: ['odor-alcohol', 'unsteady-gait'],
    dotCovered: true,
    observerTrained: true,
    observerName: 'Pat Lee',
    removedFromDuty: true,
    transportation: 'company-escort'
  })
  expect(saved.reasonable_suspicion.observerSignature).toMatch(/^data:image\/png;base64,/)
  expect(saved.drug_alcohol_consents[0]).toMatchObject({ reason: 'reasonable-suspicion', employeeName: `Jo Tester ${RUN}` })

  // Reload: the saved signature is shown, not a blank pad.
  await open(page, '/incidents/' + fixture.incident.id)
  await expect(section.getByRole('img', { name: 'Supervisor signature' })).toBeVisible({ timeout: 60000 })
})

test('the observation shows on the approved incident and prints with the logo and every sign', async ({ page }) => {
  await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}`, { method: 'PATCH', body: { status: 'approved' }, prefer: 'return=minimal' })
  await login(page, 'admin@forge2.local')

  const uploaded = await page.request.post(baseURL + '/company/settings/logo', {
    headers: { Origin: baseURL },
    multipart: { file: { name: 'logo.png', mimeType: 'image/png', buffer: LOGO_PNG } }
  })

  expect(uploaded.status()).toBe(200)
  await open(page, '/incidents/' + fixture.incident.id)

  const details = page.getByTestId('reasonable-suspicion-details')

  await expect(details).toBeVisible({ timeout: 60000 })
  await expect(details).toContainText('Odor of alcohol; Unsteady gait, stumbling, or swaying')
  await expect(details).toContainText('Pat Lee (Shift Supervisor) - reasonable-suspicion trained')
  await expect(details.getByRole('img', { name: 'Supervisor signature' })).toBeVisible()

  await page.getByTestId('reasonable-suspicion-print-link').click()
  await page.waitForURL(`**/incidents/${fixture.incident.id}/reasonable-suspicion/print`)

  await expect(page.getByTestId('reasonable-suspicion-print-narrative')).toHaveText(NARRATIVE)
  await expect(page.getByTestId('reasonable-suspicion-print-signs').locator('li')).toHaveCount(21)
  await expect(page.getByTestId('reasonable-suspicion-print-signs').locator('li', { hasText: '✓' })).toHaveCount(2)
  await expect(page.getByText(`Jo Tester ${RUN}`)).toBeVisible()
  await expect(page.getByRole('img', { name: 'Supervisor signature' })).toBeVisible()

  const logo = page.getByTestId('reasonable-suspicion-print-logo')

  await expect(logo).toBeVisible()
  expect(await logo.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true)
})
