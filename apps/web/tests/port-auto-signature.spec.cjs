/**
 * Browser checks: a form's automatic EHS Director signature (1.0's autoEhsSignature).
 *
 * - the director saves their signature on their profile, and turns the setting on for a form, also as the Supervisor
 * - an employee signs the form from its QR sticker: it is saved submitted, the Supervisor signature signed with the
 *   director's saved signature (method automatic), their printed name and the date filled in, and audited
 * - turned off, the next employee's form waits for the supervisor again
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3001 npx playwright test tests/port-auto-signature.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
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
const ADMIN = 'admin@forge2.local'
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')

test.describe.configure({ mode: 'serial' })
test.setTimeout(540000)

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

const insert = async (table, body) => (await rest('/rest/v1/' + table, { method: 'POST', body }))[0]

const FIELDS = [
  { id: 'employee-name', label: 'Employee Printed Name:', type: 'text', required: true },
  { id: 'employee-signature', label: 'Employee Signature:', type: 'signature', required: true, signatory: 'any' },
  { id: 'date-1', label: 'Date:', type: 'date', required: true },
  { id: 'supervisor-name', label: 'Supervisor Printed Name:', type: 'text', required: true },
  { id: 'supervisor-signature', label: 'Supervisor Signature:', type: 'signature', required: true, signatory: 'supervisor' },
  { id: 'date-2', label: 'Date:', type: 'date', required: true }
]

const fixture = { templateId: null, personnelId: null, secondId: null, employeeNumber: 'AUTO-' + RUN, qrId: null, token: crypto.randomBytes(24).toString('hex'), adminId: null, savedBefore: null }

const login = async (page, email) => {
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

const draw = async (page, canvas) => {
  await canvas.scrollIntoViewIfNeeded()
  const box = await canvas.boundingBox()

  await page.mouse.move(box.x + 30, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 120, box.y + 70, { steps: 8 })
  await page.mouse.move(box.x + 200, box.y + 30, { steps: 8 })
  await page.mouse.up()
}

/** An employee signs the form from its sticker on a phone; returns the saved submission. */
const employeeSigns = async (browser, employeeNumber = fixture.employeeNumber) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()

  await page.goto(`${baseURL}/scan/${fixture.token}`)
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Enter your employee number').fill(employeeNumber)
  await page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  await page.waitForURL(url => url.pathname.endsWith(`/scan/${fixture.token}/form`), { timeout: 120000 })
  await page.getByLabel(/Employee Printed Name/).fill('Auto Signer')
  await page.locator('input[type="date"]').fill('2026-12-22')
  await draw(page, page.locator('canvas').first())
  await page.getByTestId('kiosk-form-submit').click()
  await expect(page.getByTestId('kiosk-form-done')).toBeVisible({ timeout: 60000 })
  await context.close()

  const rows = await rest(`/rest/v1/forge_form_submissions?template_id=eq.${fixture.templateId}&select=id,status,answers&order=created_at.desc&limit=1`)

  return rows[0]
}

test.beforeAll(async () => {
  const [admin] = await rest(`/rest/v1/users?email=eq.${encodeURIComponent(ADMIN)}&select=user_id`)

  fixture.adminId = admin.user_id
  ;[fixture.savedBefore] = await rest(`/rest/v1/forge_saved_signatures?organization_id=eq.${ORG}&user_id=eq.${fixture.adminId}&select=*`)

  const template = await insert('forge_form_templates', { organization_id: ORG, title: `Auto-sign policy ${RUN}`, status: 'active', current_version: 1, schema: { fields: FIELDS } })

  fixture.templateId = template.id
  await insert('forge_form_template_versions', { organization_id: ORG, template_id: template.id, version: 1, title: template.title, schema: { fields: FIELDS } })

  const person = await insert('forge_personnel', { organization_id: ORG, first_name: 'Auto', last_name: 'Signer' + RUN, employee_number: fixture.employeeNumber, employment_status: 'active' })

  fixture.personnelId = person.id
  // A second employee: the same person signing the same form again within minutes is taken as a double tap.
  fixture.secondId = (await insert('forge_personnel', { organization_id: ORG, first_name: 'Next', last_name: 'Signer' + RUN, employee_number: fixture.employeeNumber + '-2', employment_status: 'active' })).id

  const qr = await insert('forge_qr_codes', {
    organization_id: ORG,
    qr_number: `QR-AUTO-${RUN}`,
    token: fixture.token,
    name: `Auto-sign policy ${RUN}`,
    target_type: 'form',
    target_id: fixture.templateId,
    default_action: 'scan_menu',
    access_mode: 'employee_number',
    action_config: { formOnly: true }
  })

  fixture.qrId = qr.id
})

test.afterAll(async () => {
  try {
    if (fixture.qrId) {
      await rest(`/rest/v1/forge_qr_scan_rate_limits?qr_code_id=eq.${fixture.qrId}`, { method: 'DELETE' })
      await rest(`/rest/v1/forge_qr_codes?id=eq.${fixture.qrId}`, { method: 'DELETE' })
    }

    if (fixture.templateId) {
      await rest(`/rest/v1/forge_form_submissions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await rest(`/rest/v1/forge_form_template_versions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await rest(`/rest/v1/forge_form_templates?id=eq.${fixture.templateId}`, { method: 'DELETE' })
    }

    for (const id of [fixture.personnelId, fixture.secondId].filter(Boolean)) await rest(`/rest/v1/forge_personnel?id=eq.${id}`, { method: 'DELETE' })

    // The admin's saved signature as it was before.
    if (fixture.adminId) {
      await rest(`/rest/v1/forge_saved_signatures?organization_id=eq.${ORG}&user_id=eq.${fixture.adminId}`, { method: 'DELETE' })
      if (fixture.savedBefore) await insert('forge_saved_signatures', fixture.savedBefore)
    }
  } catch (error) {
    console.warn('cleanup failed:', error.message)
  }
})

test('the EHS Director saves a signature and the form signs with it once the employee signs', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()

  await login(page, ADMIN)

  // My profile: draw and save a signature.
  await page.goto(`${baseURL}/my-profile`)
  const section = page.getByTestId('my-signature')

  await expect(section).toBeVisible({ timeout: 60000 })
  if (await section.getByRole('button', { name: 'Draw a new one' }).count()) await section.getByRole('button', { name: 'Draw a new one' }).click()
  await draw(page, section.locator('canvas'))
  await section.getByTestId('my-signature-save').click()
  await expect(section.getByTestId('my-signature-image')).toBeVisible({ timeout: 60000 })

  // The form: sign automatically, also as the Supervisor.
  await page.goto(`${baseURL}/forms/templates/${fixture.templateId}`)
  await page.waitForLoadState('networkidle')
  const panel = page.getByTestId('auto-signature')

  await expect(panel).toHaveAttribute('data-on', 'false', { timeout: 60000 })
  await panel.getByLabel('Also sign as the Supervisor').check()
  await panel.getByTestId('auto-signature-on').click()
  await expect(panel).toHaveAttribute('data-on', 'true', { timeout: 60000 })
  await expect(panel.getByTestId('auto-signature-status')).toContainText('also as the Supervisor')

  const saved = await employeeSigns(browser)
  const signature = saved.answers['supervisor-signature']

  expect(saved.status).toBe('submitted')
  expect(signature).toMatchObject({ method: 'automatic', signedByUserId: fixture.adminId })
  expect(signature.image).toMatch(/^data:image\/png;base64,/)
  expect(saved.answers['supervisor-name']).toBe(signature.signedByName)
  expect(saved.answers['date-2']).toBe(signature.signedAt.slice(0, 10))
  expect(saved.answers['employee-signature'].method).toBe('kiosk')

  const audit = await rest(`/rest/v1/forge_creator_audit_log?entity_id=eq.${saved.id}&action=eq.form_submission.auto_signed&select=actor_user_id`)

  expect(audit).toEqual([{ actor_user_id: fixture.adminId }])

  // Turned off: the next form waits for the supervisor.
  await page.reload()
  await page.waitForLoadState('networkidle')
  await panel.getByTestId('auto-signature-off').click()
  await expect(panel).toHaveAttribute('data-on', 'false', { timeout: 60000 })

  const next = await employeeSigns(browser, fixture.employeeNumber + '-2')

  expect(next.status).toBe('pending_signature')
  expect(next.answers['supervisor-signature'] ?? null).toBeNull()
  await context.close()
})
