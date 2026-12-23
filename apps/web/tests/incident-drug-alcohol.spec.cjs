/**
 * Browser checks for the Drug & Alcohol Consent and Test on incidents (port of 1.0 Incidents -> Drug & alcohol
 * consent and test, used for post-accident testing): on a draft incident, add a consent form linked to an employee;
 * the save is refused without the employee signature, saves with one; a second employee typed by name; then both show
 * read-only on the approved incident, and the printout has one page per employee with the company logo, every
 * acknowledgment and the signatures. Each form also prints on its own (from the incident and from the editor), and
 * the incident report printout (/incidents/[id]/print) carries every consent form in full.
 *
 * Run: pnpm exec playwright test apps/web/tests/incident-drug-alcohol.spec.cjs --reporter=line --workers=1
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

const PERSON = { id: '60000000-0000-4000-8000-000000003014', label: 'Shelby Arceneaux (CB-1014)' }
const fixture = { incident: null }
const stored = async () => (await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}&select=status,drug_alcohol_consents`))[0]

test.beforeAll(async () => {
  // The incident form requires a Location.
  const [location] = await rest(`/rest/v1/locations?organization_id=eq.${ORG}&is_active=eq.true&select=id&order=name&limit=1`)
  const [incident] = await rest('/rest/v1/forge_incidents', {
    method: 'POST',
    body: {
      organization_id: ORG,
      incident_number: `INC-DA-${RUN}`,
      status: 'draft',
      incident_type: 'vehicle',
      severity: 'minor',
      location_id: location.id,
      occurred_at: new Date(Date.now() - 3_600_000).toISOString(),
      reported_by_user_id: ADMIN,
      summary: `Forklift struck a rack ${RUN}`,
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

test('a post-accident consent form is refused without a signature and saves with one', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/incidents/' + fixture.incident.id)

  const section = page.getByTestId('drug-alcohol-section')

  await expect(section).toBeVisible({ timeout: 60000 })
  await expect(section).toContainText('No drug and alcohol consent forms yet.')
  await section.getByRole('button', { name: 'Add consent form' }).click()

  const form = section.getByTestId('drug-alcohol-consent').first()

  await form.getByRole('combobox', { name: 'Employee' }).fill(PERSON.label)
  await expect(form.getByText('Linked to the employee profile.')).toBeVisible()
  await expect(form.getByLabel('Reason for testing')).toHaveValue('post-accident')
  await expect(form).toContainText('Following a workplace incident, the company may require drug and/or alcohol testing')

  for (const checkbox of await form.locator('fieldset').first().getByRole('checkbox').all()) await checkbox.check()
  await form.getByRole('checkbox', { name: 'Drug', exact: true }).check()
  await form.getByRole('checkbox', { name: 'Alcohol', exact: true }).check()
  await form.getByLabel('Witness name').fill('Pat Lee')
  await form.getByLabel('Collection site').fill(`Stuttgart clinic ${RUN}`)
  await form.getByLabel('Test status').selectOption('ordered')

  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.getByText(`${PERSON.label}: Employee signature is required for drug & alcohol consent.`)).toBeVisible()
  expect((await stored()).drug_alcohol_consents).toEqual([])

  await sign(page, form.getByTestId('signature-pad').first())
  await sign(page, form.getByTestId('signature-pad').nth(1))
  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.locator('[data-sonner-toast]').last()).toContainText('Incident updated.', { timeout: 30000 })

  await expect.poll(async () => (await stored()).drug_alcohol_consents.length, { timeout: 15000 }).toBe(1)
  const [consent] = (await stored()).drug_alcohol_consents

  expect(consent.personnelId).toBe(PERSON.id)
  expect(consent.employeeName).toBe(PERSON.label)
  expect(consent.reason).toBe('post-accident')
  expect(consent.substances).toEqual(['drug', 'alcohol'])
  expect(consent.testStatus).toBe('ordered')
  expect(consent.employeeSignature).toMatch(/^data:image\/png;base64,/)
  expect(consent.witnessSignature).toMatch(/^data:image\/png;base64,/)

  // Reload: the saved signature is shown, and a second employee is added by name only (testing not required).
  await open(page, '/incidents/' + fixture.incident.id)
  await expect(section.getByRole('img', { name: 'Employee signature' })).toBeVisible({ timeout: 60000 })
  await section.getByRole('button', { name: 'Add another employee' }).click()

  const second = section.getByTestId('drug-alcohol-consent').nth(1)

  await second.getByRole('combobox', { name: 'Employee' }).fill(`Visitor Driver ${RUN}`)
  await expect(second.getByText('Not linked to an employee profile.')).toBeVisible()
  await second.getByLabel('Drug and/or alcohol testing required for this employee').uncheck()
  await page.getByRole('button', { name: 'Save Incident' }).click()
  await expect(page.locator('[data-sonner-toast]').last()).toContainText('Incident updated.', { timeout: 30000 })
  await expect.poll(async () => (await stored()).drug_alcohol_consents.length, { timeout: 15000 }).toBe(2)
  expect((await stored()).drug_alcohol_consents[1]).toMatchObject({ employeeName: `Visitor Driver ${RUN}`, personnelId: '', testingRequired: false })
  expect((await stored()).drug_alcohol_consents[0].employeeSignature).toBe(consent.employeeSignature)
})

test('the consent forms show on the approved incident and print one page per employee with the logo', async ({ page }) => {
  await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}`, { method: 'PATCH', body: { status: 'approved' }, prefer: 'return=minimal' })
  await login(page, 'admin@forge2.local')

  const uploaded = await page.request.post(baseURL + '/company/settings/logo', {
    headers: { Origin: baseURL },
    multipart: { file: { name: 'logo.png', mimeType: 'image/png', buffer: LOGO_PNG } }
  })

  expect(uploaded.status()).toBe(200)
  await open(page, '/incidents/' + fixture.incident.id)

  const details = page.getByTestId('drug-alcohol-details')

  await expect(details).toBeVisible({ timeout: 60000 })
  await expect(details).toContainText(`Consent form 1 - ${PERSON.label}`)
  await expect(details).toContainText(`Stuttgart clinic ${RUN}`)
  await expect(details).toContainText(`Consent form 2 - Visitor Driver ${RUN}`)
  await expect(details.getByRole('img', { name: 'Employee signature' })).toBeVisible()

  await page.getByTestId('drug-alcohol-print-link').click()
  await page.waitForURL(`**/incidents/${fixture.incident.id}/drug-alcohol/print`)

  const sheets = page.getByTestId('drug-alcohol-print-consent')

  await expect(sheets).toHaveCount(2)
  await expect(sheets.first()).toContainText(PERSON.label)
  await expect(sheets.first()).toContainText('Following a workplace incident, the company may require drug and/or alcohol testing')
  await expect(sheets.first().getByTestId('drug-alcohol-print-acknowledgments').locator('li')).toHaveCount(5)
  await expect(sheets.first().getByTestId('drug-alcohol-print-acknowledgments')).not.toContainText('□')
  await expect(sheets.first().getByRole('img', { name: 'Employee signature' })).toBeVisible()
  await expect(sheets.first().getByRole('img', { name: 'Witness signature' })).toBeVisible()
  await expect(sheets.first().getByTestId('drug-alcohol-print-reasons').locator('li')).toHaveCount(6)

  for (const logo of await page.getByTestId('drug-alcohol-print-logo').all()) {
    expect(await logo.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true)
  }

  await expect(page.getByTestId('drug-alcohol-print-logo')).toHaveCount(2)
})

test('each consent form prints on its own, and the incident printout carries every form in full', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/incidents/' + fixture.incident.id)

  // One form from the read-only incident: only that employee's sheet, numbered as on the incident.
  const formLinks = page.getByTestId('drug-alcohol-details').getByTestId('drug-alcohol-consent-print-link')

  await expect(formLinks).toHaveCount(2, { timeout: 60000 })
  await formLinks.nth(1).click()
  await page.waitForURL(url => url.pathname.endsWith('/drug-alcohol/print') && url.searchParams.has('consent'))
  await expect(page.getByTestId('drug-alcohol-print-consent')).toHaveCount(1)
  await expect(page.getByTestId('drug-alcohol-print-consent')).toContainText(`Visitor Driver ${RUN}`)
  await expect(page.getByTestId('drug-alcohol-print-consent')).toContainText('Consent form 2 of 2')

  // The incident report: details, then each consent form with its wording, boxes, signature and collection status.
  await open(page, '/incidents/' + fixture.incident.id)
  await page.getByTestId('incident-print-link').click()
  await page.waitForURL(`**/incidents/${fixture.incident.id}/print`)
  await expect(page.getByTestId('incident-print-details')).toContainText(fixture.incident.incident_number)
  await expect(page.getByTestId('incident-print-consent-summary')).toContainText(`Visitor Driver ${RUN}`)

  const sheets = page.getByTestId('drug-alcohol-print-consent')

  await expect(sheets).toHaveCount(2)
  await expect(sheets.first()).toContainText(PERSON.label)
  await expect(sheets.first().getByTestId('drug-alcohol-print-intro')).toContainText('Following a workplace incident')
  await expect(sheets.first().getByTestId('drug-alcohol-print-acknowledgments').locator('li[data-checked="yes"]')).toHaveCount(5)
  await expect(sheets.first().getByRole('img', { name: 'Employee signature' })).toBeVisible()
  await expect(sheets.first().getByTestId('drug-alcohol-print-status')).toBeVisible()
  await expect(sheets.first()).toContainText(`Stuttgart clinic ${RUN}`)
  await expect(sheets.nth(1).getByTestId('drug-alcohol-print-acknowledgments').locator('li[data-checked="yes"]')).toHaveCount(0)

  // With a medical refusal also recorded, the person printing picks the refusal, the consent forms, or both.
  await expect(page.getByTestId('incident-print-form-medical-refusal')).toHaveCount(0)
  await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}`, {
    method: 'PATCH',
    body: { medical_refusal: { patientStatement: `Declined care ${RUN}` } },
    prefer: 'return=minimal'
  })
  await open(page, `/incidents/${fixture.incident.id}/print`)

  const refusalBox = page.getByTestId('incident-print-form-medical-refusal')
  const consentBox = page.getByTestId('incident-print-form-drug-alcohol')

  await expect(refusalBox).toBeChecked()
  await expect(consentBox).toBeChecked()
  await expect(page.getByTestId('incident-print-medical-refusal')).toContainText(`Declined care ${RUN}`)
  await expect(sheets).toHaveCount(2)

  await consentBox.uncheck()
  await page.waitForURL(url => url.searchParams.get('forms') === 'medical-refusal')
  await expect(sheets).toHaveCount(0)
  await expect(page.getByTestId('incident-print-consent-summary')).toHaveCount(0)
  await expect(page.getByTestId('incident-print-medical-refusal')).toBeVisible()

  await consentBox.check()
  await refusalBox.uncheck()
  await page.waitForURL(url => url.searchParams.get('forms') === 'drug-alcohol')
  await expect(page.getByTestId('incident-print-medical-refusal')).toHaveCount(0)
  await expect(sheets).toHaveCount(2)

  await refusalBox.check()
  await page.waitForURL(url => !url.searchParams.has('forms'))
  await expect(page.getByTestId('incident-print-medical-refusal')).toBeVisible()
  await expect(sheets).toHaveCount(2)

  // Back in draft, the editor offers Print on each saved form.
  await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}`, { method: 'PATCH', body: { status: 'draft', medical_refusal: null }, prefer: 'return=minimal' })
  await open(page, '/incidents/' + fixture.incident.id)

  const editorLinks = page.getByTestId('drug-alcohol-section').getByTestId('drug-alcohol-consent-print-link')

  await expect(editorLinks).toHaveCount(2, { timeout: 60000 })
  const consents = (await stored()).drug_alcohol_consents

  await expect(editorLinks.first()).toHaveAttribute('href', `/incidents/${fixture.incident.id}/drug-alcohol/print?consent=${consents[0].id}`)
})
