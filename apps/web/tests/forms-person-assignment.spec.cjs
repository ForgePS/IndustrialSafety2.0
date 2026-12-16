/**
 * Forms assigned to individual people, browser checks.
 *
 * A published form is seeded by REST, with three people: the demo employee (user@forge2.local, EMP-0001), a kiosk
 * employee and a terminated one. The company admin assigns the form by pasting employee numbers, together with 200
 * numbers nobody has (so the lookup runs in more than one chunk): Check numbers reports who gets it, the unknown
 * numbers and the terminated person; Assign saves two assignments; assigning EMP-0001 again is reported as already
 * assigned. The demo employee sees the form under Assigned to me, fills it out and submits, which completes the
 * assignment and makes them the subject. The kiosk employee signs in at the employee kiosk, sees the form assigned to
 * them, submits it and their assignment completes. A third assignment is cancelled from the list.
 *
 * Run (from apps/web): playwright test tests/forms-person-assignment.spec.cjs --reporter=line --workers=1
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
const DEMO_PERSON = '20000000-0000-4000-8000-000000000600'
const RUN = Date.now().toString().slice(-6)
const TITLE = `Assigned Walkdown ${RUN}`
const KIOSK_NUMBER = `AK${RUN}`
const GONE_NUMBER = `AG${RUN}`
const SPARE_NUMBER = `AS${RUN}`

const SCHEMA = { fields: [{ id: 'finding', label: 'Finding', type: 'text', required: true }] }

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

const fixture = { templateId: null, people: [] }

const assignmentsFor = personnelId => rest(`/rest/v1/forge_form_assignments?template_id=eq.${fixture.templateId}&personnel_id=eq.${personnelId}&select=*&order=created_at`)

test.beforeAll(async () => {
  const [template] = await rest('/rest/v1/forge_form_templates', {
    method: 'POST',
    body: { organization_id: ORG, title: TITLE, status: 'active', schema: SCHEMA, current_version: 1, created_by: ADMIN }
  })

  fixture.templateId = template.id

  await rest('/rest/v1/forge_form_template_versions', {
    method: 'POST',
    body: { organization_id: ORG, template_id: template.id, version: 1, title: TITLE, schema: SCHEMA, published_by: ADMIN }
  })

  const person = async (first, number, status = 'active') => {
    const [row] = await rest('/rest/v1/forge_personnel', {
      method: 'POST',
      body: { organization_id: ORG, first_name: first, last_name: `Assignee${RUN}`, employee_number: number, employment_status: status }
    })

    fixture.people.push(row.id)

    return row
  }

  fixture.kiosk = await person('Kira', KIOSK_NUMBER)
  fixture.gone = await person('Gus', GONE_NUMBER, 'terminated')
  fixture.spare = await person('Sam', SPARE_NUMBER)
})

test.afterAll(async () => {
  if (fixture.templateId) {
    await rest(`/rest/v1/forge_form_assignments?template_id=eq.${fixture.templateId}`, { method: 'DELETE' }).catch(() => {})
    await rest(`/rest/v1/forge_form_submissions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' }).catch(() => {})
    await rest(`/rest/v1/forge_form_template_versions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' }).catch(() => {})
    await rest(`/rest/v1/forge_form_templates?id=eq.${fixture.templateId}`, { method: 'DELETE' }).catch(() => {})
  }

  if (fixture.portalTitle) await rest(`/rest/v1/forge_training_portal_links?title=eq.${encodeURIComponent(fixture.portalTitle)}`, { method: 'DELETE' }).catch(() => {})
  for (const id of fixture.people) await rest(`/rest/v1/forge_personnel?id=eq.${id}`, { method: 'DELETE' }).catch(() => {})
})

test('admin assigns a form by employee number and sees what could not be assigned', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/forms/assignments')

  const panel = page.getByTestId('form-assign-panel')

  await panel.locator('#assign-form').selectOption(fixture.templateId)

  const unknown = Array.from({ length: 200 }, (_, index) => `NOBODY${RUN}${index}`)

  // Any accepted spelling of an employee number works: "emp 1" is EMP-0001.
  await panel.locator('#assign-numbers').fill(['emp 1', KIOSK_NUMBER, GONE_NUMBER, 'EMP-0001', ...unknown].join('\n'))
  await panel.getByRole('button', { name: 'Check numbers' }).click()

  const summary = page.getByTestId('assignment-report-summary')

  await expect(summary).toHaveText('Will assign to 2 people. 201 numbers not assigned.', { timeout: 60000 })
  await expect(page.getByTestId('assignment-report-assignable')).toContainText('Forge Demo User (EMP-0001)')
  await expect(page.getByTestId('assignment-report-assignable')).toContainText(`Kira Assignee${RUN} (${KIOSK_NUMBER})`)
  await expect(page.getByTestId('assignment-report-unknown')).toContainText('No one has these employee numbers (200)')
  await expect(page.getByTestId('assignment-report-inactive')).toContainText(`${GONE_NUMBER}: Gus Assignee${RUN} (terminated)`)
  await expect(page.getByTestId('assignment-report-repeated')).toContainText('EMP-0001')

  // Checking saved nothing.
  expect(await assignmentsFor(DEMO_PERSON)).toEqual([])

  await panel.locator('#assign-due').fill('2030-01-31')
  await panel.locator('#assign-note').fill('Walk the packaging line before the audit.')
  await panel.getByRole('button', { name: 'Assign' }).click()
  await expect(summary).toHaveText('Assigned to 2 people. 201 numbers not assigned.', { timeout: 60000 })

  const [demo] = await assignmentsFor(DEMO_PERSON)
  const [kiosk] = await assignmentsFor(fixture.kiosk.id)

  expect(demo).toMatchObject({ status: 'open', due_date: '2030-01-31', note: 'Walk the packaging line before the audit.', assigned_by: ADMIN })
  expect(kiosk).toMatchObject({ status: 'open', due_date: '2030-01-31' })
  expect(await assignmentsFor(fixture.gone.id)).toEqual([])

  // The open list shows them.
  await open(page, `/forms/assignments?form=${fixture.templateId}`)
  await expect(page.locator('[data-assignment-row="EMP-0001"]')).toContainText(TITLE)
  await expect(page.locator(`[data-assignment-row="${KIOSK_NUMBER}"]`)).toContainText('Open')

  // Assigning again while it is open is reported, never duplicated.
  await page.getByTestId('form-assign-panel').locator('#assign-numbers').fill('EMP-0001')
  await page.getByTestId('form-assign-panel').getByRole('button', { name: 'Assign' }).click()
  await expect(page.getByTestId('assignment-report-alreadyAssigned')).toContainText('EMP-0001: Forge Demo User', { timeout: 60000 })
  expect(await assignmentsFor(DEMO_PERSON)).toHaveLength(1)
})

test('the assignee sees the form under Assigned to me, and submitting it completes the assignment', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/forms/assigned')

  const item = page.locator(`[data-assigned-form="${TITLE}"]`)

  await expect(item).toContainText('Due 2030-01-31')
  await expect(item).toContainText('Walk the packaging line before the audit.')
  await item.getByRole('link', { name: 'Fill out' }).click()
  await page.waitForURL(/\/forms\/fill\/[0-9a-f-]{36}\?assignment=/)
  await expect(page.getByTestId('form-assignment-banner')).toContainText('Assigned to you')

  await page.locator('[data-form-field="finding"] input').fill('Guard rail loose at station 3')
  await page.getByRole('button', { name: 'Submit' }).click()
  await page.waitForURL(/\/forms\/submissions\/[0-9a-f-]{36}$/, { timeout: 60000 })

  const submissionId = page.url().split('/').pop()
  const [assignment] = await assignmentsFor(DEMO_PERSON)
  const [submission] = await rest(`/rest/v1/forge_form_submissions?id=eq.${submissionId}&select=status,assignment_id,subject_personnel_id`)

  expect(assignment).toMatchObject({ status: 'completed', completed_submission_id: submissionId })
  expect(submission).toMatchObject({ status: 'submitted', assignment_id: assignment.id, subject_personnel_id: DEMO_PERSON })

  await open(page, '/forms/assigned')
  await expect(page.locator(`[data-assigned-form="${TITLE}"]`)).toHaveCount(0)
  await expect(page.getByTestId('assigned-completed')).toContainText(TITLE)
})

test('the kiosk employee sees the assigned form at the kiosk and completes it there', async ({ page, browser }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/training/portal')
  fixture.portalTitle = `Assigned forms kiosk ${RUN}`
  await page.locator('#portal-title').fill(fixture.portalTitle)
  await page.getByRole('button', { name: 'Create Kiosk Link' }).click()
  const url = await page.getByTestId('portal-created-url').inputValue()

  const kioskContext = await browser.newContext()
  const kiosk = await kioskContext.newPage()

  await open(kiosk, new URL(url).pathname)
  await kiosk.locator('#portal-employee-number').fill(KIOSK_NUMBER)
  await kiosk.getByRole('button', { name: 'Continue' }).click()
  await expect(kiosk.getByTestId('portal-welcome')).toContainText(`Kira Assignee${RUN}`, { timeout: 30000 })

  const listed = kiosk.getByTestId('portal-forms').locator('li', { hasText: TITLE })

  await expect(listed).toContainText('Assigned to you, due 2030-01-31')
  await listed.getByRole('link', { name: 'Read and sign' }).click()
  await kiosk.waitForLoadState('networkidle')
  await kiosk.locator('[data-form-field="finding"] input').fill('Kiosk walkdown done')
  await kiosk.getByTestId('kiosk-form-submit').click()
  await expect(kiosk.getByTestId('kiosk-form-done')).toBeVisible({ timeout: 30000 })

  const [assignment] = await assignmentsFor(fixture.kiosk.id)

  expect(assignment.status).toBe('completed')

  const [submission] = await rest(`/rest/v1/forge_form_submissions?id=eq.${assignment.completed_submission_id}&select=assignment_id,subject_personnel_id,source_system`)

  expect(submission).toMatchObject({ assignment_id: assignment.id, subject_personnel_id: fixture.kiosk.id, source_system: 'employee_kiosk' })

  await kioskContext.close()
})

test('an open assignment can be cancelled from the list', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/forms/assignments')

  const panel = page.getByTestId('form-assign-panel')

  await panel.locator('#assign-form').selectOption(fixture.templateId)
  await panel.locator('#assign-numbers').fill(SPARE_NUMBER)
  await panel.getByRole('button', { name: 'Assign' }).click()
  await expect(page.getByTestId('assignment-report-summary')).toHaveText('Assigned to 1 person.', { timeout: 60000 })

  await open(page, `/forms/assignments?form=${fixture.templateId}`)
  const row = page.locator(`[data-assignment-row="${SPARE_NUMBER}"]`)

  page.once('dialog', dialog => dialog.accept())
  await row.getByRole('button', { name: 'Cancel' }).click()
  await expect(row).toHaveCount(0, { timeout: 30000 })

  const [assignment] = await assignmentsFor(fixture.spare.id)

  expect(assignment).toMatchObject({ status: 'cancelled', cancelled_by: ADMIN })

  await open(page, `/forms/assignments?form=${fixture.templateId}&status=completed`)
  await expect(page.locator('[data-assignment-row="EMP-0001"]')).toContainText('Completed')
  await expect(page.locator(`[data-assignment-row="${KIOSK_NUMBER}"]`)).toContainText('Completed')
})
