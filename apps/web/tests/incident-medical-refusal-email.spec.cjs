/**
 * Browser checks for printing and emailing a completed medical refusal acknowledgment from its incident: the Print
 * button opens the print page, which prints to letter-size pages with only the form on them, and Email sends the
 * form as a PDF attachment to a typed address and records the send in the incident's activity.
 *
 * Email goes through 2.0's email adapter (forgeNotifications getEmailAdapter). Locally, set FORGE_EMAIL_CAPTURE_DIR
 * in apps/web/.env.local (and restart next dev) and the message is written there; with no adapter the page must say
 * email isn't set up, and that is recorded too.
 *
 * Run: SMOKE_BASE_URL=http://127.0.0.1:3001 pnpm exec playwright test apps/web/tests/incident-medical-refusal-email.spec.cjs --reporter=line --workers=1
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
const CAPTURE_DIR = process.env.RESEND_API_KEY ? '' : process.env.FORGE_EMAIL_CAPTURE_DIR || ''
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-6)
const TO = `refusal-${RUN}@clinic.test`

// A drawn line, as 2.0's signature pad saves it.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAAAcCAIAAAARGi3VAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAzElEQVR4nO2YQQ6AIAwE+4j9/1fx4EUTpUp3pZLO1YQOYyKqtaKL9S8XFcihAjlUoKmBcEY6S+Rg32gdEU0UOdjHZjuKoSIHfiDcSwz4TXcgB8KD2epGXAdmIDyeqmtEd6AFwss9KxopHDiBMLRbbiORAyEQAvtkNdI5RAMhvMPkK4QCIf39j68zHgh/eILEVzsFWu8MeosfaLG3mAH8QCu9B8extb+k4lw8pOHR9GRw6J1iGcyQwME55jFPK49D/ZN2qEAOFcihArU+G60Hix1Of0LKAAAAAElFTkSuQmCC'

const signature = 'data:image/png;base64,' + PNG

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

const fixture = { incident: null }

test.beforeAll(async () => {
  const [location] = await rest(`/rest/v1/locations?organization_id=eq.${ORG}&is_active=eq.true&select=id&order=name&limit=1`)
  const [incident] = await rest('/rest/v1/forge_incidents', {
    method: 'POST',
    body: {
      organization_id: ORG,
      incident_number: `INC-MRE-${RUN}`,
      status: 'submitted',
      incident_type: 'medical_refusal',
      severity: 'minor',
      location_id: location.id,
      occurred_at: new Date(Date.now() - 3_600_000).toISOString(),
      submitted_at: new Date().toISOString(),
      reported_by_user_id: ADMIN,
      summary: `Declined the clinic ${RUN}`,
      created_by: ADMIN,
      medical_refusal: {
        confirmations: { voluntary: true, askedQuestions: true, understandsRisks: true, documentsDecision: true, mayRequestLater: true, doesNotWaiveRights: true },
        servicesOffered: ['clinic'],
        employeeDecision: 'decline-all',
        patientStatement: `It is only a bruise ${RUN}.`,
        employeeStatementAck: true,
        employeeSignature: signature,
        employeeSignedAt: '2026-12-15T09:30',
        witnessName: 'Pat Lee',
        witnessTitle: 'Supervisor',
        witnessSignature: signature,
        witnessSignedAt: '2026-12-15T09:35'
      }
    }
  })

  fixture.incident = incident
})

test.afterAll(async () => {
  if (fixture.incident) {
    await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incident.id}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {})
  }
})

test('Print opens the form, which prints on letter pages with nothing else on them', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await page.goto(baseURL + '/incidents/' + fixture.incident.id)

  const actions = page.getByTestId('medical-refusal-actions')

  await expect(actions).toBeVisible({ timeout: 60000 })
  await actions.getByRole('link', { name: 'Print refusal form' }).click()
  await page.waitForURL(`**/incidents/${fixture.incident.id}/medical-refusal/print`)
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible()

  await page.emulateMedia({ media: 'print' })
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden()
  await expect(page.getByText(`It is only a bruise ${RUN}.`)).toBeVisible()

  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length

  expect(pages).toBeGreaterThanOrEqual(1)
  expect(pages).toBeLessThanOrEqual(3)
  expect(pdf.toString('latin1')).toMatch(/\/MediaBox\s*\[\s*0 0 612 792\s*\]/)
})

test('Email sends the form as a PDF to a typed address and records it on the incident', async ({ page }) => {
  const before = CAPTURE_DIR && fs.existsSync(CAPTURE_DIR) ? new Set(fs.readdirSync(CAPTURE_DIR)) : new Set()

  await login(page, 'admin@forge2.local')
  await page.goto(baseURL + '/incidents/' + fixture.incident.id)
  await page.getByRole('button', { name: 'Email refusal form' }).click()

  const dialog = page.getByRole('dialog', { name: 'Email the medical refusal form' })

  await dialog.getByLabel('Email address').fill('not-an-address')
  await dialog.getByRole('button', { name: 'Send email' }).click()
  await expect(dialog.getByTestId('medical-refusal-email-result')).toHaveText('Not a valid email address: not-an-address')

  await dialog.getByLabel('Email address').fill(TO)
  await dialog.getByLabel('Note (optional)').fill('For the claim file.')
  await dialog.getByRole('button', { name: 'Send email' }).click()

  const activity = async () =>
    rest(`/rest/v1/forge_incident_activity?incident_id=eq.${fixture.incident.id}&activity_type=like.medical_refusal_email*&select=activity_type,message,actor_user_id,metadata`)

  if (!CAPTURE_DIR && !process.env.RESEND_API_KEY) {
    await expect(dialog.getByTestId('medical-refusal-email-result')).toContainText('Email is not set up for Forge yet', { timeout: 30000 })
    await expect.poll(async () => (await activity())[0]?.activity_type, { timeout: 15000 }).toBe('medical_refusal_email_failed')

    return
  }

  await expect(dialog.getByTestId('medical-refusal-email-result')).toHaveText(`Emailed to ${TO}.`, { timeout: 60000 })

  const [row] = await activity()

  expect(row.activity_type).toBe('medical_refusal_emailed')
  expect(row.actor_user_id).toBe(ADMIN)
  expect(row.message).toBe(`Medical refusal acknowledgment emailed to ${TO}.`)
  expect(row.metadata.attachment.file_name).toBe(`INC-MRE-${RUN} Medical Refusal Acknowledgment.pdf`)

  // The activity list on the page shows it after the refresh.
  await page.keyboard.press('Escape')
  await expect(page.getByText(`Medical refusal acknowledgment emailed to ${TO}.`)).toBeVisible({ timeout: 30000 })

  if (CAPTURE_DIR) {
    const file = fs.readdirSync(CAPTURE_DIR).find(name => !before.has(name) && name.endsWith('.json') && fs.readFileSync(path.join(CAPTURE_DIR, name), 'utf8').includes(TO))
    const message = JSON.parse(fs.readFileSync(path.join(CAPTURE_DIR, file), 'utf8'))

    expect(message.subject).toMatch(new RegExp(`Medical refusal acknowledgment for incident INC-MRE-${RUN}$`))
    expect(message.text.startsWith('For the claim file.')).toBe(true)
    expect(message.text).not.toContain(`It is only a bruise ${RUN}`)
    expect(message.attachments).toHaveLength(1)
    expect(message.attachments[0].contentType).toBe('application/pdf')
    expect(Buffer.from(message.attachments[0].content, 'base64').subarray(0, 5).toString()).toBe('%PDF-')
    fs.unlinkSync(path.join(CAPTURE_DIR, file))
  }
})
