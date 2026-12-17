/**
 * Port slice 30d browser checks: Sanitation reports.
 *
 * - The Reports tab lists the twelve exports; a bad date range is explained; the inspections and spills exports
 *   (narrowed to a location and today) are CSV with the run's records, and each export is in the audit log.
 * - The audit package for today shows the summary and each section with the run's inspection and spill; choosing
 *   only spills shows only spills; an end before the start is explained.
 * - A completed inspection downloads as a PDF, and "Email PDF" sends it to a chosen person. Locally, with no email
 *   provider (no RESEND_API_KEY or FORGE_EMAIL_CAPTURE_DIR), the page says email isn't set up and the attempt is
 *   recorded on the inspection's activity; with the capture adapter the message is written there with the PDF.
 *
 * The area, checklist, completed inspection, spill and person are made through the database for the run. Everything
 * is tagged "PW-S30D ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30d-sanitation.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

for (const file of ['../.env.local', '../.env']) {
  const envPath = path.join(__dirname, file)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const TAG = 'PW-S30D'
const RUN = Date.now().toString().slice(-6)
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const rest = async pathname => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY }
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`GET ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const ADMIN = '20000000-0000-4000-8000-000000000001'
const AREA = `${TAG} Headhouse ${RUN}`
const CHECKLIST = `${TAG} Walk ${RUN}`
const PRODUCT = `${TAG} Wheat ${RUN}`
const PERSON = { first: `${TAG}`, last: `Recipient ${RUN}` }
const CAPTURE_DIR = process.env.RESEND_API_KEY ? '' : process.env.FORGE_EMAIL_CAPTURE_DIR || ''
const SECTIONS = [
  {
    id: 'walk',
    title: 'Walk',
    questions: [
      { id: 'floors', label: 'Floors swept', riskLevel: 'major' },
      { id: 'legs', label: 'Leg boots clear', riskLevel: 'minor' }
    ]
  }
]

const rpc = async (fn, args) => {
  const response = await fetch(API_URL + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${fn} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const insert = async (table, row) => {
  const response = await fetch(API_URL + '/rest/v1/' + table, {
    method: 'POST',
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(row)
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`insert ${table} failed: ${text}`)

  return JSON.parse(text)[0]
}

const today = timeZone => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(part => [part.type, part.value])
  )

  return `${parts.year}-${parts.month}-${parts.day}`
}

test.beforeAll(async () => {
  const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
  const [organization] = await rest(`organizations?id=eq.${ORG}&select=timezone`)

  fixture.day = today(organization?.timezone || 'America/Chicago')
  fixture.area = await rpc('forge_sanitation_area_save', { ...actor, p_area_id: null, p_data: { location_id: LOCATION, name: AREA } })
  fixture.template = await rpc('forge_sanitation_template_save', { ...actor, p_template_id: null, p_data: { code: `W${RUN}`, name: CHECKLIST, category: 'general', sections: SECTIONS } })
  fixture.inspection = await rpc('forge_sanitation_inspection_start', { ...actor, p_data: { area_id: fixture.area, template_id: fixture.template } })
  await rpc('forge_sanitation_inspection_complete', {
    ...actor,
    p_inspection_id: fixture.inspection,
    p_data: { responses: { floors: { answer: 'pass', notes: 'Swept at shift change' }, legs: { answer: 'pass' } }, signature: { kind: 'typed', name: 'Dana Inspector' } }
  })
  fixture.number = (await rest(`forge_sanitation_inspections?id=eq.${fixture.inspection}&select=inspection_number`))[0].inspection_number
  fixture.spill = await rpc('forge_sanitation_spill_report', { ...actor, p_data: { location_id: LOCATION, area_id: fixture.area, product: PRODUCT, estimated_quantity: '=SUM(A1)' } })
  fixture.person = await insert('forge_personnel', {
    organization_id: ORG,
    first_name: PERSON.first,
    last_name: PERSON.last,
    location_id: LOCATION,
    email: `pw-s30d-${RUN}@example.test`
  })
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table c_areas on commit drop as select id from public.forge_sanitation_areas where organization_id = '${ORG}' and name = '${AREA}';
    create temp table c_templates on commit drop as select id from public.forge_sanitation_templates where organization_id = '${ORG}' and name = '${CHECKLIST}';
    create temp table c_insp on commit drop as select id from public.forge_sanitation_inspections where organization_id = '${ORG}' and (area_id in (select id from c_areas) or template_id in (select id from c_templates));
    create temp table c_spills on commit drop as select id from public.forge_sanitation_spills where organization_id = '${ORG}' and product = '${PRODUCT}';
    delete from public.forge_sanitation_activity where subject_id in (select id from c_insp union all select id from c_spills union all select id from c_areas union all select id from c_templates);
    delete from public.forge_sanitation_findings where inspection_id in (select id from c_insp) or area_id in (select id from c_areas);
    delete from public.forge_sanitation_inspections where id in (select id from c_insp);
    delete from public.forge_sanitation_spills where id in (select id from c_spills);
    delete from public.forge_sanitation_templates where id in (select id from c_templates);
    delete from public.forge_sanitation_areas where id in (select id from c_areas);
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id in (select id from c_spills));
    delete from public.forge_notification_events where resource_id in (select id from c_spills);
    delete from public.forge_personnel where organization_id = '${ORG}' and first_name = '${PERSON.first}' and last_name = '${PERSON.last}';
    commit;`)
})

test('the Reports tab exports CSV for the person\'s locations and dates', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/reports')
  await expect(page.getByRole('link', { name: 'Reports', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('[data-export]')).toHaveCount(12)

  await open(page, '/sanitation/reports?from=2026-03-02&to=2026-03-01')
  await expect(page.locator('[data-range-error]')).toContainText('The end date is before the start date.')

  await open(page, `/sanitation/reports?location=${LOCATION}&from=${fixture.day}&to=${fixture.day}`)
  const href = await page.locator('[data-export="inspections"]').getAttribute('href')

  expect(href).toBe(`/sanitation/reports/export/inspections?location=${LOCATION}&from=${fixture.day}&to=${fixture.day}`)
  const inspections = await page.request.get(baseURL + href)

  expect(inspections.status()).toBe(200)
  expect(inspections.headers()['content-type']).toContain('text/csv')
  expect(inspections.headers()['content-disposition']).toContain(`sanitation-inspections-${fixture.day}-to-${fixture.day}-`)
  const csv = await inspections.text()

  expect(csv.split('\r\n')[0]).toBe('"Number","Title","Checklist","Location","Area","Pre-operational","Status","Result","Score %","Most severe","Failed items","Inspector","Started","Completed"')
  expect(csv).toContain(`"${fixture.number}"`)
  expect(csv).toContain(`"${AREA}"`)

  const spills = await (await page.request.get(baseURL + (await page.locator('[data-export="spills"]').getAttribute('href')))).text()

  expect(spills).toContain(`"${PRODUCT}"`)
  expect(spills).toContain(`"'=SUM(A1)"`)

  const earlier = await (await page.request.get(`${baseURL}/sanitation/reports/export/inspections?from=2020-01-01&to=2020-01-02`)).text()

  expect(earlier).not.toContain(fixture.number)
  expect((await page.request.get(`${baseURL}/sanitation/reports/export/users`)).status()).toBe(404)
  expect((await page.request.get(`${baseURL}/sanitation/reports/export/dust?from=2026-01-01`)).status()).toBe(400)

  const audited = await rest(`forge_creator_audit_log?organization_id=eq.${ORG}&action=eq.sanitation.exported&actor_user_id=eq.${ADMIN}&order=created_at.desc&limit=5&select=entity_id,after_value`)

  expect(audited.some(row => row.entity_id === 'spills' && row.after_value.location_id === LOCATION && row.after_value.from === fixture.day)).toBe(true)
})

test('the audit package shows the period, section by section', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/reports')
  const form = page.locator('[data-audit-form]')

  await form.locator('select[name="location"]').selectOption(LOCATION)
  await form.locator('input[name="from"]').fill(fixture.day)
  await form.locator('input[name="to"]').fill(fixture.day)
  await form.locator('[data-audit-open]').click()
  await page.waitForURL(/\/sanitation\/reports\/audit\?/, { timeout: 240000 })
  await expect(page.locator('[data-audit-package]')).toBeVisible({ timeout: 240000 })
  await expect(page.locator('[data-audit-section]')).toHaveCount(11)
  await expect(page.locator('[data-audit-section="inspections"]')).toContainText(fixture.number)
  await expect(page.locator('[data-audit-section="spills"]')).toContainText(PRODUCT)
  expect(Number(await page.locator('[data-audit-count="inspections"]').textContent())).toBeGreaterThanOrEqual(1)

  await open(page, `/sanitation/reports/audit?from=${fixture.day}&to=${fixture.day}&include=spills`)
  await expect(page.locator('[data-audit-section]')).toHaveCount(1)
  await expect(page.locator('[data-audit-section="spills"]')).toContainText(PRODUCT)

  await open(page, '/sanitation/reports/audit?from=2026-03-02&to=2026-03-01')
  await expect(page.locator('[data-range-error]')).toContainText('The end date is before the start date.')
})

test('a completed inspection downloads as a PDF and is emailed to a chosen person', async ({ page }) => {
  await login(page)
  await open(page, `/sanitation/inspections/${fixture.inspection}`)
  const href = await page.locator('[data-download-pdf]').getAttribute('href')
  const pdf = await page.request.get(baseURL + href)

  expect(pdf.status()).toBe(200)
  expect(pdf.headers()['content-type']).toBe('application/pdf')
  expect(pdf.headers()['content-disposition']).toContain(`${fixture.number}.pdf`)
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-')

  const before = CAPTURE_DIR && fs.existsSync(CAPTURE_DIR) ? new Set(fs.readdirSync(CAPTURE_DIR)) : new Set()

  await page.locator('[data-email-pdf-open]').click()
  await page.locator('[data-email-search]').fill(`Recipient ${RUN}`)
  await page.locator(`[data-email-person="${fixture.person.id}"]`).check()
  await page.locator('[data-email-note]').fill('For the monthly review.')
  await page.locator('[data-email-send]').click()

  const activity = () => rest(`forge_sanitation_activity?subject_id=eq.${fixture.inspection}&action=in.(emailed,email_failed)&select=action,message,metadata`)

  if (!CAPTURE_DIR && !process.env.RESEND_API_KEY) {
    await expect(page.getByText('Email is not set up for Forge yet', { exact: false })).toBeVisible({ timeout: 60000 })
    await expect.poll(async () => (await activity())[0]?.action, { timeout: 15000 }).toBe('email_failed')
    expect((await activity())[0].message).toBe(`Could not be sent to ${PERSON.first} ${PERSON.last}.`)

    return
  }

  await expect(page.getByText(`Emailed to ${PERSON.first} ${PERSON.last}.`)).toBeVisible({ timeout: 60000 })
  await expect.poll(async () => (await activity())[0]?.action, { timeout: 15000 }).toBe('emailed')
  const row = (await activity())[0]

  expect(row.metadata.attachment.file_name).toBe(`${fixture.number}.pdf`)

  if (CAPTURE_DIR) {
    const added = fs.readdirSync(CAPTURE_DIR).filter(name => !before.has(name))
    const message = added.map(name => JSON.parse(fs.readFileSync(path.join(CAPTURE_DIR, name), 'utf8'))).find(item => item.to === `pw-s30d-${RUN}@example.test`)

    expect(message.subject).toBe(`Sanitation inspection report: ${fixture.number}`)
    expect(message.text).toContain('For the monthly review.')
  }
})
