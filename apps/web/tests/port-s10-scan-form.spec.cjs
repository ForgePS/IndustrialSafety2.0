/**
 * Browser checks: a form's own QR sticker, signed with just an employee number (1.0's "open the form directly").
 *
 * - the sticker offers only its form, and the employee number goes straight to it
 * - the supervisor's name, signature and date aren't asked of the employee
 * - it is saved on the employee's file, waiting for the supervisor, and the scan is logged
 * - the next person is asked for their own employee number
 * - a sticker without formOnly keeps "Report an issue"; an unpublished form is not offered
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3001 npx playwright test tests/port-s10-scan-form.spec.cjs --reporter=line --workers=1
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
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')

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

const insert = async (table, body) => (await rest('/rest/v1/' + table, { method: 'POST', body }))[0]

const open = async (page, url) => {
  await page.goto(baseURL + url)
  await page.waitForLoadState('networkidle')
}

const fixture = { templateId: null, personnelId: null, employeeNumber: 'S10F-' + RUN, qrs: {} }

const FIELDS = [
  { id: 'policy', label: 'I have read the policy.', type: 'section' },
  { id: 'employee-name', label: 'Employee Printed Name:', type: 'text', required: true },
  { id: 'employee-signature', label: 'Employee Signature:', type: 'signature', required: true, signatory: 'any' },
  { id: 'date-1', label: 'Date:', type: 'date', required: true },
  { id: 'supervisor-name', label: 'Supervisor Printed Name:', type: 'text', required: true },
  { id: 'supervisor-signature', label: 'Supervisor Signature:', type: 'signature', required: true, signatory: 'supervisor' },
  { id: 'date-2', label: 'Date:', type: 'date', required: true }
]

const makeQr = async (key, config) => {
  const token = crypto.randomBytes(24).toString('hex')
  const row = await insert('forge_qr_codes', {
    organization_id: ORG,
    qr_number: `QR-S10F${key.toUpperCase()}-${RUN}`,
    token,
    name: `S10 form ${key} ${RUN}`,
    target_type: 'form',
    target_id: fixture.templateId,
    default_action: 'scan_menu',
    access_mode: 'employee_number',
    action_config: config
  })

  fixture.qrs[key] = { id: row.id, token }
}

test.beforeAll(async () => {
  const template = await insert('forge_form_templates', { organization_id: ORG, title: `S10 LOTO policy ${RUN}`, status: 'active', current_version: 1, schema: { fields: FIELDS } })

  fixture.templateId = template.id
  await insert('forge_form_template_versions', { organization_id: ORG, template_id: template.id, version: 1, title: template.title, schema: { fields: FIELDS } })

  const person = await insert('forge_personnel', { organization_id: ORG, first_name: 'Form', last_name: 'Signer' + RUN, employee_number: fixture.employeeNumber, employment_status: 'active' })

  fixture.personnelId = person.id
  await makeQr('direct', { formOnly: true })
  await makeQr('menu', {})
})

test.afterAll(async () => {
  const qrIds = Object.values(fixture.qrs).map(qr => qr.id)

  try {
    if (qrIds.length) {
      await rest(`/rest/v1/forge_qr_scan_rate_limits?qr_code_id=in.(${qrIds.join(',')})`, { method: 'DELETE' })
      await rest(`/rest/v1/forge_qr_codes?id=in.(${qrIds.join(',')})`, { method: 'DELETE' })
    }

    if (fixture.templateId) {
      await rest(`/rest/v1/forge_form_submissions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await rest(`/rest/v1/forge_form_template_versions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await rest(`/rest/v1/forge_form_templates?id=eq.${fixture.templateId}`, { method: 'DELETE' })
    }

    if (fixture.personnelId) await rest(`/rest/v1/forge_personnel?id=eq.${fixture.personnelId}`, { method: 'DELETE' })
  } catch (error) {
    console.warn('cleanup failed:', error.message)
  }
})

test('an employee number opens the form, which is signed and saved for the supervisor', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  const { token, id: qrId } = fixture.qrs.direct

  await open(page, `/scan/${token}`)
  await expect(page.getByTestId('scan-action-fill_form')).toHaveAttribute('data-locked', 'identify')
  await expect(page.getByTestId('scan-action-report_issue')).toHaveCount(0)
  await page.getByLabel('Enter your employee number').fill(fixture.employeeNumber)
  await page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  await page.waitForURL(url => url.pathname.endsWith(`/scan/${token}/form`), { timeout: 120000 })

  await expect(page.getByLabel(/Employee Printed Name/)).toBeVisible()
  await expect(page.getByLabel(/Supervisor Printed Name/)).toHaveCount(0)
  await expect(page.locator('input[type="date"]')).toHaveCount(1)
  await page.getByLabel(/Employee Printed Name/).fill('Form Signer')
  await page.locator('input[type="date"]').fill('2026-12-21')

  const canvas = page.locator('canvas').first()

  await canvas.scrollIntoViewIfNeeded()
  const box = await canvas.boundingBox()

  await page.mouse.move(box.x + 30, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 120, box.y + 70, { steps: 8 })
  await page.mouse.move(box.x + 200, box.y + 30, { steps: 8 })
  await page.mouse.up()
  if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'scan-form.png'), fullPage: true })
  await page.getByTestId('kiosk-form-submit').click()
  await expect(page.getByTestId('kiosk-form-done')).toContainText('Your supervisor will add their signature.', { timeout: 60000 })

  const [saved] = await rest(`/rest/v1/forge_form_submissions?template_id=eq.${fixture.templateId}&select=*`)

  expect([saved.status, saved.source_system, saved.subject_personnel_id]).toEqual(['pending_signature', 'qr_employee', fixture.personnelId])
  expect(saved.answers['employee-signature'].method).toBe('kiosk')
  expect([saved.answers['supervisor-name'], saved.answers['date-2']]).toEqual(['', ''])

  const scans = await rest(`/rest/v1/forge_qr_scans?qr_code_id=eq.${qrId}&action=eq.form_submit&select=result,record_id,personnel_id`)

  expect(scans).toEqual([{ result: 'ok', record_id: saved.id, personnel_id: fixture.personnelId }])

  // The next person on the same phone gives their own number.
  const done = page.getByRole('link', { name: 'Done' })

  await expect(done).toHaveAttribute('href', new URL(baseURL).pathname.replace(/\/$/, '') + `/scan/${token}`)
  await done.click()
  await expect(page.getByLabel('Enter your employee number')).toBeVisible({ timeout: 60000 })
  await context.close()
})

test('without an employee number the form asks for one; without formOnly the sticker still reports issues', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const { token } = fixture.qrs.menu

  await open(page, `/scan/${token}/form`)
  await expect(page).toHaveURL(new RegExp(`/scan/${token}\\?next=form`))
  await expect(page.getByTestId('scan-action-report_issue')).toBeVisible()
  await rest(`/rest/v1/forge_form_templates?id=eq.${fixture.templateId}`, { method: 'PATCH', body: { status: 'draft' } })
  await open(page, `/scan/${token}`)
  await expect(page.getByTestId('scan-action-fill_form')).toHaveCount(0)
  await context.close()
})
