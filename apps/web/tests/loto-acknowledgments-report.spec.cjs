/**
 * LOTO policy acknowledgment report (/loto/acknowledgments) browser checks.
 * - The LOTO module links to it; it lists signed acknowledgments of a LOTO form (submitted, or waiting for the
 *   supervisor) with employee, employee number, department / position, version, date signed and signature image.
 *   Drafts, archived submissions and submissions without the employee's signature are left out, as are other forms.
 * - A 1.0 import (no location on the submission) is placed by the employee's location for the location filter.
 * - The location and date-signed filters work, and the date filter uses the date the employee signed.
 * - Print: only the report prints (filters, tabs and app chrome hidden), with a print header; a screenshot of the
 *   print view and a PDF are saved to test-results/.
 * - Large companies: 1,100 signatures on one form all show (no 1,000-row cut-off, no URL-length failure).
 * - Scope: an own-scope user (user@forge2.local, forms.view own) sees only their own acknowledgment.
 *
 * Run: SMOKE_BASE_URL=http://127.0.0.1:3023 pnpm exec playwright test tests/loto-acknowledgments-report.spec.cjs --reporter=line --workers=1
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
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-6)
const OUT = path.join(__dirname, '../test-results')

// A visible signature (a dark stroke on white), so the screenshot shows something.
const SIGNATURE =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="60"><rect width="240" height="60" fill="#fff"/><path d="M10 45 C 40 5, 60 55, 90 25 S 140 50, 170 20 S 210 40, 230 15" stroke="#1e3a8a" stroke-width="3" fill="none"/></svg>'
  ).toString('base64')

const BULK = 1100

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
  const response = await page.goto(baseURL + url)
  await page.waitForLoadState('networkidle')
  return response
}

const SCHEMA = {
  fields: [
    { id: 'policy', label: 'Lockout/Tagout Disciplinary Policy', type: 'section' },
    { id: 'policy-text', type: 'content', label: '', content: 'Failure to follow LOTO procedures will result in disciplinary action.' },
    { id: 'agree', label: 'I have read and understand this policy and agree to its terms.', type: 'checkbox', required: true },
    { id: 'employee-number', label: 'Employee number', type: 'employee_number' },
    { id: 'employee-printed-name', label: 'Employee printed name', type: 'text', required: true },
    { id: 'employee-signature', label: 'Employee signature', type: 'signature', signatory: 'any', required: true },
    { id: 'department', label: 'Department', type: 'text' },
    { id: 'supervisor-signature', label: 'Supervisor signature', type: 'signature', signatory: 'supervisor' }
  ]
}

const fx = { locations: [], departments: [], positions: [], people: [], templates: [], submissions: [], numbers: {} }

const signature = (name, signedAt, method) => ({ image: SIGNATURE, signedAt, signedByName: name, signedByUserId: null, method })

const makeForm = async title => {
  const [template] = await rest('/rest/v1/forge_form_templates', {
    method: 'POST',
    body: { organization_id: ORG, title, category: 'Policy Acknowledgments', status: 'active', current_version: 1, schema: SCHEMA, kiosk_enabled: true }
  })
  fx.templates.push(template.id)
  const [version] = await rest('/rest/v1/forge_form_template_versions', {
    method: 'POST',
    body: { organization_id: ORG, template_id: template.id, version: 1, title, schema: SCHEMA }
  })
  return { id: template.id, versionId: version.id, title }
}

const submissionRow = (form, number, { status = 'submitted', subject = null, location = null, answers = {}, submittedAt, source = 'employee_kiosk' }) => ({
  organization_id: ORG,
  submission_number: number,
  template_id: form.id,
  template_version_id: form.versionId,
  title: form.title,
  status,
  answers,
  subject_personnel_id: subject,
  location_id: location,
  submitted_at: status === 'draft' ? null : submittedAt,
  source_system: source,
  archived_at: status === 'archived' ? submittedAt : null
})

const addSubmissions = async rows => {
  for (let index = 0; index < rows.length; index += 500) {
    const inserted = await rest('/rest/v1/forge_form_submissions', { method: 'POST', body: rows.slice(index, index + 500) })
    fx.submissions.push(...inserted.map(row => row.id))
  }
}

test.beforeAll(async () => {
  const locations = await rest('/rest/v1/locations', {
    method: 'POST',
    body: [
      { organization_id: ORG, name: `LOTO Ack North ${RUN}`, code: `LAN${RUN}` },
      { organization_id: ORG, name: `LOTO Ack South ${RUN}`, code: `LAS${RUN}` }
    ]
  })
  fx.locations = locations.map(row => row.id)
  const [north, south] = fx.locations

  const [department] = await rest('/rest/v1/forge_departments', { method: 'POST', body: { organization_id: ORG, name: `Milling ${RUN}` } })
  const [position] = await rest('/rest/v1/forge_positions', { method: 'POST', body: { organization_id: ORG, name: `Mill Operator ${RUN}` } })
  fx.departments.push(department.id)
  fx.positions.push(position.id)

  fx.numbers = { ana: `71${RUN}`, ben: `72${RUN}`, cal: `73${RUN}`, dee: `74${RUN}`, eve: `75${RUN}` }

  // A bulk insert needs the same keys on every row.
  const person = row => ({ department_id: null, position_id: null, job_title: null, employment_status: 'active', ...row })
  const people = await rest('/rest/v1/forge_personnel', {
    method: 'POST',
    body: [
      person({ organization_id: ORG, first_name: 'Ana', last_name: `Acker ${RUN}`, employee_number: fx.numbers.ana, location_id: north, department_id: department.id, position_id: position.id }),
      person({ organization_id: ORG, first_name: 'Ben', last_name: `Bolt ${RUN}`, employee_number: fx.numbers.ben, location_id: south, job_title: 'Packer' }),
      person({ organization_id: ORG, first_name: 'Cal', last_name: `Cobb ${RUN}`, employee_number: fx.numbers.cal, location_id: south, employment_status: 'inactive' }),
      person({ organization_id: ORG, first_name: 'Dee', last_name: `Dray ${RUN}`, employee_number: fx.numbers.dee, location_id: north }),
      person({ organization_id: ORG, first_name: 'Eve', last_name: `Eads ${RUN}`, employee_number: fx.numbers.eve, location_id: north })
    ]
  })
  fx.people.push(...people.map(row => row.id))
  const [ana, ben, cal, dee, eve] = people

  // The signed-in user's own personnel profile (seeded), for the own-scope check.
  const [own] = await rest(`/rest/v1/forge_personnel?organization_id=eq.${ORG}&auth_user_id=eq.${USER}&select=id,first_name,last_name,employee_number&limit=1`)
  fx.own = own

  const form = await makeForm(`Lockout/Tagout Policy Acknowledgment ${RUN}`)
  const other = await makeForm(`Forklift Policy Acknowledgment ${RUN}`)
  fx.form = form
  fx.other = other

  const signed = (person, signedAt, method = 'kiosk', extra = {}) => ({
    agree: true,
    'employee-number': person.employee_number,
    'employee-printed-name': `${person.first_name} ${person.last_name}`,
    'employee-signature': signature(`${person.first_name} ${person.last_name}`, signedAt, method),
    ...extra
  })

  await addSubmissions([
    // Complete, at the kiosk, supervisor signed.
    submissionRow(form, `LA-${RUN}-1`, {
      subject: ana.id,
      location: north,
      submittedAt: '2026-03-10T15:00:00Z',
      answers: signed(ana, '2026-03-10T15:00:00Z', 'kiosk', { 'supervisor-signature': signature('Sam Supervisor', '2026-03-11T15:00:00Z', 'in_app') })
    }),
    // Employee signed, waiting for the supervisor.
    submissionRow(form, `LA-${RUN}-2`, { status: 'pending_signature', subject: ben.id, location: south, submittedAt: '2026-05-20T15:00:00Z', answers: signed(ben, '2026-05-20T15:00:00Z') }),
    // Brought across from 1.0: no location on the submission; Cal (inactive) is at South. Signed long before it was imported.
    submissionRow(form, `LA-${RUN}-3`, {
      subject: cal.id,
      submittedAt: '2025-11-01T15:00:00Z',
      source: 'forge_1x',
      answers: { ...signed(cal, '2025-11-01T15:00:00Z', 'imported'), department: 'Warehouse (from 1.0)' }
    }),
    // The signed-in user's own acknowledgment.
    submissionRow(form, `LA-${RUN}-4`, { subject: own.id, location: north, submittedAt: '2026-04-01T15:00:00Z', answers: signed(own, '2026-04-01T15:00:00Z') }),
    // Left out: a draft, an archived one, one without the employee's signature, and another form.
    submissionRow(form, `LA-${RUN}-5`, { status: 'draft', subject: dee.id, location: north, answers: signed(dee, '2026-03-12T15:00:00Z') }),
    submissionRow(form, `LA-${RUN}-6`, { status: 'archived', subject: dee.id, location: north, submittedAt: '2026-03-13T15:00:00Z', answers: signed(dee, '2026-03-13T15:00:00Z') }),
    submissionRow(form, `LA-${RUN}-7`, { subject: eve.id, location: north, submittedAt: '2026-03-14T15:00:00Z', answers: { agree: true, 'employee-printed-name': 'Eve' } }),
    submissionRow(other, `LA-${RUN}-8`, { subject: eve.id, location: north, submittedAt: '2026-03-15T15:00:00Z', answers: signed(eve, '2026-03-15T15:00:00Z') })
  ])

  // A large company: 1,100 people who each signed a second LOTO form.
  const bulkForm = await makeForm(`LOTO Bulk Acknowledgment ${RUN}`)
  fx.bulkForm = bulkForm
  const bulkPeople = []
  for (let index = 0; index < BULK; index += 500) {
    const batch = Array.from({ length: Math.min(500, BULK - index) }, (_, offset) => ({
      organization_id: ORG,
      first_name: 'Bulk',
      last_name: `Person ${String(index + offset).padStart(4, '0')} ${RUN}`,
      employee_number: `9${RUN}${String(index + offset).padStart(4, '0')}`,
      location_id: north
    }))
    bulkPeople.push(...(await rest('/rest/v1/forge_personnel', { method: 'POST', body: batch })))
  }
  fx.people.push(...bulkPeople.map(row => row.id))
  await addSubmissions(
    bulkPeople.map((person, index) =>
      submissionRow(bulkForm, `LB-${RUN}-${index}`, { subject: person.id, location: north, submittedAt: '2026-06-01T15:00:00Z', answers: signed(person, '2026-06-01T15:00:00Z') })
    )
  )
})

test.afterAll(async () => {
  const del = async (table, ids) => {
    for (let index = 0; index < ids.length; index += 150) {
      await rest(`/rest/v1/${table}?id=in.(${ids.slice(index, index + 150).join(',')})`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {})
    }
  }
  await del('forge_form_submissions', fx.submissions)
  for (const id of fx.templates) {
    await rest(`/rest/v1/forge_form_template_versions?template_id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {})
  }
  await del('forge_form_templates', fx.templates)
  await del('forge_personnel', fx.people)
  await del('forge_departments', fx.departments)
  await del('forge_positions', fx.positions)
  await del('locations', fx.locations)
})

const reportRows = page => page.locator('[data-loto-ack-row]')

test('the LOTO module links to the acknowledgment report, which lists signed acknowledgments only', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/loto')
  await page.getByRole('navigation', { name: 'Lockout / Tagout sections' }).getByRole('link', { name: 'Policy Acknowledgments' }).click()
  await page.waitForURL(/\/loto\/acknowledgments/)
  await expect(page.getByTestId('loto-ack-report')).toBeVisible()

  // Every LOTO form is offered; the forklift form is not.
  const formOptions = await page.locator('#ack-form option').allTextContents()
  expect(formOptions).toContain(fx.form.title)
  expect(formOptions).toContain(fx.bulkForm.title)
  expect(formOptions).not.toContain(fx.other.title)

  await open(page, `/loto/acknowledgments?form=${fx.form.id}`)
  await expect(reportRows(page)).toHaveCount(4)
  expect((await reportRows(page).evaluateAll(rows => rows.map(row => row.getAttribute('data-loto-ack-row')))).sort()).toEqual(
    [`LA-${RUN}-1`, `LA-${RUN}-2`, `LA-${RUN}-3`, `LA-${RUN}-4`].sort()
  )
  await expect(page.getByTestId('loto-ack-summary')).toContainText('4 signed acknowledgments by 4 employees')

  const ana = page.locator(`[data-loto-ack-row="LA-${RUN}-1"]`)
  await expect(ana).toContainText(`Ana Acker ${RUN}`)
  await expect(ana).toContainText(fx.numbers.ana)
  await expect(ana).toContainText(`Milling ${RUN}`)
  await expect(ana).toContainText(`Mill Operator ${RUN}`)
  await expect(ana).toContainText(`LOTO Ack North ${RUN}`)
  await expect(ana).toContainText('Version 1')
  await expect(ana).toContainText('Mar 10, 2026')
  await expect(ana).toContainText('Employee kiosk · Supervisor signed')
  await expect(ana.getByTestId('loto-ack-signature')).toBeVisible()
  expect(await ana.getByTestId('loto-ack-signature').evaluate(img => img.naturalWidth > 0)).toBe(true)

  const ben = page.locator(`[data-loto-ack-row="LA-${RUN}-2"]`)
  await expect(ben).toContainText('Packer')
  await expect(ben).toContainText('Awaiting supervisor signature')

  // The 1.0 signature: the department typed on the form, the employee's location, still listed though inactive.
  const cal = page.locator(`[data-loto-ack-row="LA-${RUN}-3"]`)
  await expect(cal).toContainText('Warehouse (from 1.0)')
  await expect(cal).toContainText(`LOTO Ack South ${RUN}`)
  await expect(cal).toContainText('Forge 1.0')
  await expect(cal).toContainText('Inactive')
  await expect(cal).toContainText('Nov 1, 2025')

  // Each row opens the signed form.
  await expect(ana.getByRole('link', { name: `Ana Acker ${RUN}` })).toHaveAttribute('href', /\/forms\/submissions\/[0-9a-f-]{36}$/)
})

test('location, date and status filters', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  const [north, south] = fx.locations

  await open(page, `/loto/acknowledgments?form=${fx.form.id}&location=${south}`)
  await expect(reportRows(page)).toHaveCount(2)
  await expect(page.locator(`[data-loto-ack-row="LA-${RUN}-2"]`)).toBeVisible()
  await expect(page.locator(`[data-loto-ack-row="LA-${RUN}-3"]`)).toBeVisible()

  await open(page, `/loto/acknowledgments?form=${fx.form.id}&location=${north}&from=2026-03-01&to=2026-03-31`)
  await expect(reportRows(page)).toHaveCount(1)
  await expect(page.locator(`[data-loto-ack-row="LA-${RUN}-1"]`)).toBeVisible()

  // Filling the form in the page: the date range covers March through April.
  await open(page, `/loto/acknowledgments?form=${fx.form.id}`)
  await page.locator('#ack-from').fill('2026-03-01')
  await page.locator('#ack-to').fill('2026-04-30')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await page.waitForURL(/from=2026-03-01/)
  await expect(reportRows(page)).toHaveCount(2)
  await expect(page.getByTestId('loto-ack-summary')).toContainText('Signed from Mar 1, 2026 through Apr 30, 2026')

  await open(page, `/loto/acknowledgments?form=${fx.form.id}&status=pending_signature`)
  await expect(reportRows(page)).toHaveCount(1)
  await expect(page.locator(`[data-loto-ack-row="LA-${RUN}-2"]`)).toBeVisible()

  await open(page, `/loto/acknowledgments?form=${fx.form.id}&q=${fx.numbers.cal}`)
  await expect(reportRows(page)).toHaveCount(1)
})

test('the print view shows only the report, and is saved as a screenshot and PDF', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await page.setViewportSize({ width: 1100, height: 850 })
  await open(page, `/loto/acknowledgments?form=${fx.form.id}`)
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible()

  await page.emulateMedia({ media: 'print' })

  const report = page.getByTestId('loto-ack-report')
  await expect(report).toBeVisible()
  await expect(report.getByText(/^Printed /)).toBeVisible()
  await expect(page.getByTestId('loto-ack-filters')).toBeHidden()
  await expect(page.getByRole('navigation', { name: 'Lockout / Tagout sections' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden()
  // The app's sidebar and header don't print.
  expect(await page.locator('body').evaluate(body => getComputedStyle(body.firstElementChild).visibility)).toBe('hidden')
  expect(await report.evaluate(element => getComputedStyle(element).visibility)).toBe('visible')
  // The report sits at the top of the page when printed.
  expect(Math.round((await report.boundingBox()).y)).toBeLessThanOrEqual(1)

  fs.mkdirSync(OUT, { recursive: true })
  await page.screenshot({ path: path.join(OUT, 'loto-acknowledgments-print.png'), fullPage: true })
  const pdf = await page.pdf({ path: path.join(OUT, 'loto-acknowledgments-print.pdf'), format: 'Letter', landscape: true, preferCSSPageSize: true })
  expect(pdf.length).toBeGreaterThan(1000)

  await page.emulateMedia({ media: 'screen' })
  await expect(page.getByTestId('loto-ack-filters')).toBeVisible()
})

test(`a form with ${BULK} signatures lists all of them`, async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/loto/acknowledgments?form=${fx.bulkForm.id}`)
  await expect(page.getByTestId('loto-ack-report')).toHaveAttribute('data-count', String(BULK))
  await expect(reportRows(page)).toHaveCount(BULK)
  await expect(page.getByTestId('loto-ack-summary')).toContainText(`${BULK} signed acknowledgments by ${BULK} employees`)
})

test('an own-scope user sees only their own acknowledgment', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, `/loto/acknowledgments?form=${fx.form.id}`)
  await expect(reportRows(page)).toHaveCount(1)
  await expect(page.locator(`[data-loto-ack-row="LA-${RUN}-4"]`)).toBeVisible()

  await open(page, `/loto/acknowledgments?form=${fx.bulkForm.id}`)
  await expect(page.getByTestId('loto-ack-empty')).toBeVisible()
})
