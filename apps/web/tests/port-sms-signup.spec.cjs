/**
 * Browser checks: the company's emergency text alert sign-up sticker (1.0's Emergency SMS Alerts signup), on a phone.
 *
 * - scanning it opens the sign-up form with 1.0's consent wording, no sign-in or menu
 * - an employee number and last name that don't match are refused with 1.0's message, and the attempt is logged
 * - a match signs the consent (method qr_self), puts the typed number on the personnel record, logs the scan, and
 *   says where texts go; the next person starts from an empty form
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3001 npx playwright test tests/port-sms-signup.spec.cjs --reporter=line --workers=1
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

const fixture = { personnelId: null, employeeNumber: 'SMS-' + RUN, qrId: null, token: crypto.randomBytes(24).toString('hex') }

test.beforeAll(async () => {
  const person = await insert('forge_personnel', {
    organization_id: ORG,
    first_name: 'Rosa',
    last_name: 'Peña-Ortiz',
    employee_number: fixture.employeeNumber,
    employment_status: 'active',
    phone: '318-555-0100'
  })

  fixture.personnelId = person.id

  const qr = await insert('forge_qr_codes', {
    organization_id: ORG,
    qr_number: `QR-SMS-${RUN}`,
    token: fixture.token,
    name: 'Emergency SMS Alerts',
    target_type: 'sms_signup',
    target_id: ORG,
    default_action: 'scan_menu',
    access_mode: 'employee_number',
    action_config: {}
  })

  fixture.qrId = qr.id
})

test.afterAll(async () => {
  try {
    if (fixture.qrId) {
      await rest(`/rest/v1/forge_qr_scan_rate_limits?qr_code_id=eq.${fixture.qrId}`, { method: 'DELETE' })
      await rest(`/rest/v1/forge_qr_codes?id=eq.${fixture.qrId}`, { method: 'DELETE' })
    }

    // Its consents go with it (they can't be deleted on their own).
    if (fixture.personnelId) await rest(`/rest/v1/forge_personnel?id=eq.${fixture.personnelId}`, { method: 'DELETE' })
  } catch (error) {
    console.warn('cleanup failed:', error.message)
  }
})

test('the sign-up sticker signs an employee up for emergency texts', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()

  await page.goto(`${baseURL}/scan/${fixture.token}`)
  await page.waitForLoadState('networkidle')

  const form = page.getByTestId('sms-signup-form')

  await expect(form).toBeVisible()
  await expect(page.getByTestId('scan-target-name')).toHaveText('Emergency SMS Alerts')
  await expect(page.getByTestId('sms-signup-consent-text')).toContainText('Reply STOP to cancel or HELP for help at any time.')
  await expect(page.getByTestId('scan-identify')).toHaveCount(0)
  await expect(page.getByTestId('scan-viewer')).toHaveCount(0)

  const submit = form.getByRole('button', { name: 'Sign and submit' })

  await form.getByLabel('Employee #').fill(fixture.employeeNumber)
  await form.getByLabel('Last name').fill('Smith')
  await form.getByLabel('Mobile number for alerts').fill('318-555')
  await expect(form.getByText('Enter a 10-digit US mobile number.')).toBeVisible()
  await form.getByLabel('Mobile number for alerts').fill('(318) 555-0142')
  await expect(submit).toBeDisabled()
  await form.getByLabel(/I have read and agree/).check()
  await form.getByLabel('Signature (type your full name)').fill('Rosa Peña-Ortiz')
  await expect(submit).toBeEnabled()

  // The wrong last name: refused, as 1.0 does.
  await submit.click()
  await expect(page.getByTestId('sms-signup-error')).toContainText("We couldn't match that employee number and last name.")

  // Any part of a double surname, without the accent, is enough.
  await form.getByLabel('Last name').fill('pena')
  await submit.click()

  const done = page.getByTestId('sms-signup-done')

  await expect(done).toContainText("You're signed up, Rosa.", { timeout: 60000 })
  await expect(done).toContainText('(***) ***-0142')
  await expect(done).toContainText('Your SMS number on your personnel file was updated to this number.')
  await page.screenshot({ path: path.join(__dirname, '../test-results/sms-signup-done.png') })

  const [person] = await rest(`/rest/v1/forge_personnel?id=eq.${fixture.personnelId}&select=phone`)

  expect(person.phone).toBe('(318) 555-0142')

  const consents = await rest(`/rest/v1/forge_sms_consents?personnel_id=eq.${fixture.personnelId}&select=purpose,action,method,phone,signature_name,consent_version,evidence_note`)

  expect(consents).toHaveLength(1)
  expect(consents[0]).toMatchObject({ purpose: 'emergency', action: 'authorized', method: 'qr_self', phone: '+13185550142', signature_name: 'Rosa Peña-Ortiz', consent_version: '2026-09-v1' })
  expect(consents[0].evidence_note).toContain(`QR-SMS-${RUN}`)

  const [status] = await rest('/rest/v1/rpc/forge_sms_status', { method: 'POST', body: { p_organization_id: ORG, p_personnel_id: fixture.personnelId, p_purpose: 'emergency' } })

  expect(status.eligible).toBe(true)

  const scans = await rest(`/rest/v1/forge_qr_scans?qr_code_id=eq.${fixture.qrId}&action=eq.sms_signup&select=result,personnel_id&order=scanned_at`)

  expect(scans.map(scan => [scan.result, scan.personnel_id])).toEqual([
    ['denied', null],
    ['ok', fixture.personnelId]
  ])

  // The next person starts from an empty form.
  await done.getByRole('button', { name: 'Sign up someone else' }).click()
  await expect(form.getByLabel('Employee #')).toHaveValue('')
  await expect(form.getByLabel(/I have read and agree/)).not.toBeChecked()

  await context.close()
})
