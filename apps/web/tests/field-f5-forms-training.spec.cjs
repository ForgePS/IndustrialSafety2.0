/**
 * Field slice F5 browser check: forms and training in the Field app, as the demo employee on an iPhone (390×844),
 * plus one check on a tablet (820×1180).
 *
 * - Home's Forms and My training actions open the Field screens; the form list finds a published form by search.
 * - Filling a form: the answers are kept on the phone across a reload; the location chosen in the Field app is filled
 *   in; a No without a note is refused; the conditional question appears; the drawn signature and employee number
 *   are taken; Submit lands on the result, "Needs signature" while the supervisor signature is missing, and the
 *   record matches the full site's (status, subject person, location, signature method).
 * - An assigned form: listed under Assigned to me, saved as a draft (Draft started, and My Work opens the draft),
 *   then submitted, which completes the assignment.
 * - Training: an overdue course is listed under Overdue and in My Work; the course player completes the section and
 *   the quiz, and the course moves to Completed.
 * - Gating: with forms.submit denied, Forms is unavailable and its quick action is gone.
 * - Tablet: the form list and a form fill in the rail layout.
 *
 * Everything is tagged "PW-F5 <run>"; clean-up removes it and the permission override.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f5-forms-training.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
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
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-F5 ${RUN}`
const TITLE = `${TAG} Guard check`
const ASSIGNED_TITLE = `${TAG} Assigned check`
const COURSE_TITLE = `${TAG} Ladder safety`
const SUBJECT_NUMBER = `F5E${RUN}`
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

const SCHEMA = {
  fields: [
    { id: 'area', label: 'Area inspected', type: 'text', required: true },
    { id: 'guards', label: 'Guards in place', type: 'yesno', required: true },
    { id: 'fix', label: 'What will be fixed', type: 'text', visibleWhen: { fieldId: 'guards', equals: 'No' } },
    { id: 'employee', label: 'Employee number', type: 'employee_number' },
    { id: 'worker-signature', label: 'Worker signature', type: 'signature', signatory: 'any' },
    { id: 'supervisor-signature', label: 'Supervisor signature', type: 'signature', signatory: 'supervisor' }
  ]
}

const ASSIGNED_SCHEMA = { fields: [{ id: 'note', label: 'What did you check', type: 'textarea', required: true }] }

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)
test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  }).toString()

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)
  return text ? JSON.parse(text) : null
}

const open = async (page, url) => {
  const response = await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  return response
}

async function login(page, email = 'user@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

/** The filler is interactive and has checked the phone's copy; typing before that would be lost. */
const ready = page => expect(page.locator('[data-field-form-filler="ready"]')).toBeVisible()

const chooseFieldLocation = page => page.context().addCookies([{ name: 'forge-field-location', value: LOCATION, url: baseURL }])

const drawSignature = async page => {
  const canvas = page.locator('[data-form-field="worker-signature"] canvas')

  await canvas.scrollIntoViewIfNeeded()

  const box = await canvas.boundingBox()

  await page.mouse.move(box.x + 20, box.y + 30)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 60, { steps: 5 })
  await page.mouse.move(box.x + 140, box.y + 40, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('[data-form-field="worker-signature"]')).toContainText('Signed. Clear to redo.')
}

const removeOverride = () =>
  psql(
    `delete from public.forge_user_permission_overrides where organization_id = '${ORG}' and user_id = '${EMPLOYEE}'
       and permission_id = (select id from public.forge_permission_registry where permission_key = 'forms.submit');`
  )

const fx = {}

test.beforeAll(async () => {
  removeOverride()

  const [own] = await rest(`/rest/v1/forge_personnel?organization_id=eq.${ORG}&auth_user_id=eq.${EMPLOYEE}&select=id&limit=1`)

  if (!own) throw new Error('The seeded demo employee linked to user@forge2.local is missing.')
  fx.ownPersonId = own.id

  const [subject] = await rest('/rest/v1/forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: 'Fiona', last_name: `Fieldfive${RUN}`, employee_number: SUBJECT_NUMBER, employment_status: 'active' }
  })
  fx.subjectId = subject.id

  const form = async (title, schema) => {
    const [template] = await rest('/rest/v1/forge_form_templates', {
      method: 'POST',
      body: { organization_id: ORG, title, category: `PW-F5 ${RUN}`, status: 'active', schema, current_version: 1, created_by: ADMIN }
    })

    await rest('/rest/v1/forge_form_template_versions', { method: 'POST', body: { organization_id: ORG, template_id: template.id, version: 1, title, schema, published_by: ADMIN } })

    return template.id
  }

  fx.templateId = await form(TITLE, SCHEMA)
  fx.assignedTemplateId = await form(ASSIGNED_TITLE, ASSIGNED_SCHEMA)

  const [assignment] = await rest('/rest/v1/forge_form_assignments', {
    method: 'POST',
    body: { organization_id: ORG, template_id: fx.assignedTemplateId, personnel_id: own.id, assigned_by: ADMIN, due_date: '2099-01-31', note: 'Check the north dock.' }
  })
  fx.assignmentId = assignment.id

  // A course with one section and one question, published, assigned to the employee and overdue.
  const [course] = await rest('/rest/v1/forge_training_courses', {
    method: 'POST',
    body: { organization_id: ORG, title: COURSE_TITLE, validity_months: 12, duration_minutes: 10, created_by: ADMIN, updated_by: ADMIN }
  })
  fx.courseId = course.id

  const [version] = await rest('/rest/v1/forge_training_course_versions', {
    method: 'POST',
    body: { organization_id: ORG, course_id: course.id, version_number: 1, passing_percent: 100, created_by: ADMIN, updated_by: ADMIN }
  })

  await rest('/rest/v1/forge_training_sections', {
    method: 'POST',
    body: { organization_id: ORG, version_id: version.id, title: 'Three points of contact', body: 'Keep three points of contact on the ladder.', sort_order: 1 }
  })
  await rest('/rest/v1/forge_training_questions', {
    method: 'POST',
    body: { organization_id: ORG, version_id: version.id, stem: 'How many points of contact?', choices: ['One', 'Three'], correct_index: 1, sort_order: 1 }
  })
  await rest(`/rest/v1/forge_training_course_versions?id=eq.${version.id}`, { method: 'PATCH', body: { status: 'published', published_at: new Date().toISOString(), published_by: ADMIN } })

  const [training] = await rest('/rest/v1/forge_training_assignments', {
    method: 'POST',
    body: { organization_id: ORG, course_id: course.id, personnel_id: own.id, status: 'assigned', assigned_by: ADMIN, due_date: '2026-01-02' }
  })
  fx.trainingId = training.id
})

test.afterAll(async () => {
  removeOverride()

  for (const templateId of [fx.templateId, fx.assignedTemplateId].filter(Boolean)) {
    psql(
      `delete from public.forge_form_submission_activity where submission_id in (select id from public.forge_form_submissions where template_id = '${templateId}');
       delete from public.forge_record_evidence where resource_type = 'form_submission' and resource_id in (select id from public.forge_form_submissions where template_id = '${templateId}');
       delete from public.forge_form_assignments where template_id = '${templateId}';
       delete from public.forge_form_submissions where template_id = '${templateId}';
       delete from public.forge_form_template_versions where template_id = '${templateId}';
       delete from public.forge_form_templates where id = '${templateId}';`
    )
  }

  if (fx.courseId) {
    // Published course versions are frozen by a trigger; clean-up skips triggers for this session only.
    psql(
      `set session_replication_role = replica;
       delete from public.forge_training_attempts where course_id = '${fx.courseId}';
       delete from public.forge_training_progress where assignment_id in (select id from public.forge_training_assignments where course_id = '${fx.courseId}');
       delete from public.forge_training_completions where course_id = '${fx.courseId}';
       delete from public.forge_training_assignments where course_id = '${fx.courseId}';
       delete from public.forge_training_questions where version_id in (select id from public.forge_training_course_versions where course_id = '${fx.courseId}');
       delete from public.forge_training_sections where version_id in (select id from public.forge_training_course_versions where course_id = '${fx.courseId}');
       delete from public.forge_training_course_versions where course_id = '${fx.courseId}';
       delete from public.forge_training_courses where id = '${fx.courseId}';`
    )
  }

  if (fx.subjectId) await rest(`/rest/v1/forge_personnel?id=eq.${fx.subjectId}`, { method: 'DELETE' }).catch(() => {})
})

test('Home opens the Field forms and training screens; the form list finds a form', async ({ page }) => {
  await login(page)
  await open(page, '/field')
  await expect(page.locator('[data-field-action="forms"]')).toHaveAttribute('href', '/field/forms')
  await expect(page.locator('[data-field-action="training"]')).toHaveAttribute('href', '/field/training')

  await page.locator('[data-field-action="forms"]').click()
  await page.waitForURL(/\/field\/forms$/)
  await expect(page.locator(`[data-field-form="${TITLE}"] a`)).toHaveAttribute('href', `/field/forms/${fx.templateId}`)

  await page.getByRole('searchbox', { name: 'Search forms' }).fill(`${RUN} guard`)
  await page.getByRole('searchbox', { name: 'Search forms' }).press('Enter')
  await page.waitForURL(/q=/)
  await expect(page.locator('[data-field-form]')).toHaveCount(1)
  await expect(page.locator(`[data-field-form="${TITLE}"]`)).toBeVisible()

  await open(page, '/field/forms?q=nothing-matches-this-' + RUN)
  await expect(page.getByTestId('field-forms-none')).toBeVisible()
})

test('fill a form: kept on the phone, checked, submitted to Needs signature, same record as the full site', async ({ page }) => {
  await login(page)
  await chooseFieldLocation(page)
  await open(page, `/field/forms/${fx.templateId}`)
  await expect(page.getByTestId('field-form-title')).toHaveText(TITLE)
  await expect(page.locator('#form-location')).toHaveValue(LOCATION)
  await expect(page.locator('[data-signature-deferred="supervisor"]')).toBeVisible()

  // Typed answers survive a reload.
  await ready(page)
  await page.getByLabel('Area inspected').fill('Press line 4')
  await expect(page.getByTestId('field-form-kept')).toContainText('Kept on this phone', { timeout: 10000 })
  await page.reload()
  await page.waitForLoadState('networkidle')
  await ready(page)
  await expect(page.getByTestId('field-form-restored')).toBeVisible()
  await expect(page.getByLabel('Area inspected')).toHaveValue('Press line 4')

  // A No without a note is refused, and the conditional question appears.
  await page.locator('[data-form-field="guards"]').getByLabel('No', { exact: true }).check()
  await expect(page.getByLabel('What will be fixed')).toBeVisible()
  await page.getByRole('button', { name: 'Submit' }).click()
  await expect(page.locator('[data-form-error]')).toBeVisible()
  await expect(page.locator('[data-field-error="guards"]')).toBeVisible()

  await page.getByLabel('Notes for Guards in place (required for No)').fill('Left guard missing.')
  await page.getByLabel('What will be fixed').fill('Refit the guard.')
  await page.getByLabel('Employee number').fill(SUBJECT_NUMBER)
  await drawSignature(page)
  await page.getByRole('button', { name: 'Submit' }).click()

  await page.waitForURL(/\/field\/forms\/submissions\/[0-9a-f-]{36}\?sent=1/, { timeout: 60000 })
  await expect(page.getByTestId('field-form-sent')).toContainText('needs a signature')
  await expect(page.getByTestId('field-submission-status')).toHaveText('Needs signature')
  await expect(page.getByTestId('field-submission-waiting')).toContainText('Supervisor signature')
  await expect(page.locator('[data-form-renderer="read"]')).toContainText('Press line 4')

  const id = page.url().match(/submissions\/([0-9a-f-]{36})/)[1]
  const [row] = await rest(`/rest/v1/forge_form_submissions?id=eq.${id}&select=*`)

  expect(row.status).toBe('pending_signature')
  expect(row.template_id).toBe(fx.templateId)
  expect(row.created_by).toBe(EMPLOYEE)
  expect(row.subject_personnel_id).toBe(fx.subjectId)
  expect(row.location_id).toBe(LOCATION)
  expect(row.answers.area).toBe('Press line 4')
  expect(row.answers.guards__notes).toBe('Left guard missing.')
  expect(row.answers['worker-signature'].method).toBe('in_app')
  expect(row.answers['worker-signature'].signedByUserId).toBe(EMPLOYEE)
  expect(row.answers['supervisor-signature']).toBeUndefined()

  // The full site shows the same submission; the phone's copy is gone.
  await expect(page.getByTestId('field-submission-full-site')).toHaveAttribute('href', `/forms/submissions/${id}`)
  await open(page, `/field/forms/${fx.templateId}`)
  await ready(page)
  await expect(page.getByTestId('field-form-restored')).toHaveCount(0)
  await expect(page.getByLabel('Area inspected')).toHaveValue('')

  // It's listed under Sent lately.
  await open(page, '/field/forms')
  await expect(page.getByTestId('field-forms-sent')).toContainText(row.submission_number)
})

test('an assigned form: draft, My Work opens the draft, submit completes the assignment', async ({ page }) => {
  await login(page)
  await open(page, '/field/forms')

  const assigned = page.locator(`[data-field-assigned-form="${ASSIGNED_TITLE}"]`)

  await expect(assigned.getByRole('link')).toHaveAttribute('href', `/field/forms/${fx.assignedTemplateId}?assignment=${fx.assignmentId}`)
  await assigned.getByRole('link').click()
  await expect(page.getByTestId('field-form-assignment')).toContainText('Check the north dock.')
  await ready(page)

  await page.getByLabel('What did you check').fill('North dock plates and chocks.')
  await page.getByRole('button', { name: 'Save draft' }).click()
  await page.waitForURL(/\/field\/forms\/submissions\/[0-9a-f-]{36}\?saved=1/, { timeout: 60000 })
  await expect(page.getByTestId('field-form-saved')).toBeVisible()
  await expect(page.getByTestId('field-submission-status')).toHaveText('Draft')

  const draftId = page.url().match(/submissions\/([0-9a-f-]{36})/)[1]

  await open(page, '/field/forms')
  await expect(assigned).toContainText('Draft started')
  await expect(assigned.getByRole('link')).toHaveAttribute('href', `/field/forms/submissions/${draftId}`)

  await open(page, '/field/work?kind=form')
  await expect(page.locator('[data-work-item="form"]').getByRole('link', { name: new RegExp(ASSIGNED_TITLE) })).toHaveAttribute('href', `/field/forms/submissions/${draftId}`)

  await open(page, `/field/forms/submissions/${draftId}`)
  await ready(page)
  await expect(page.getByLabel('What did you check')).toHaveValue('North dock plates and chocks.')
  await page.getByRole('button', { name: 'Submit' }).click()
  await page.waitForURL(/\?sent=1/, { timeout: 60000 })
  await expect(page.getByTestId('field-submission-status')).toHaveText('Submitted')

  const [assignment] = await rest(`/rest/v1/forge_form_assignments?id=eq.${fx.assignmentId}&select=status,completed_submission_id`)

  expect(assignment.status).toBe('completed')
  expect(assignment.completed_submission_id).toBe(draftId)

  await open(page, '/field/forms')
  await expect(assigned).toHaveCount(0)
})

test('a submission that does not exist is 404', async ({ page }) => {
  await login(page)

  const response = await open(page, '/field/forms/submissions/00000000-0000-4000-8000-00000000f5f5')

  expect(response.status()).toBe(404)
})

test('training: the overdue course is listed and completed in the course player', async ({ page }) => {
  await login(page)
  await open(page, '/field/training')

  const course = page.getByTestId('field-training-overdue').locator(`[data-field-training="${COURSE_TITLE}"]`)

  await expect(course.getByRole('link')).toHaveAttribute('href', `/field/training/${fx.trainingId}`)

  await open(page, '/field/work?kind=training')
  await expect(page.locator('[data-work-item="training"]').getByRole('link', { name: new RegExp(COURSE_TITLE) })).toHaveAttribute('href', `/field/training/${fx.trainingId}`)

  await open(page, `/field/training/${fx.trainingId}`)
  await expect(page.getByTestId('field-course')).toContainText('Three points of contact')
  await page.getByRole('button', { name: 'Mark Section Complete' }).click()
  await page.getByRole('button', { name: 'Start Quiz' }).click()
  await page.locator('[data-testid^="quiz-question-"]').getByText('Three', { exact: false }).click()
  await page.getByRole('button', { name: 'Submit Quiz' }).click()
  await expect(page.getByTestId('field-course')).toContainText('Passed', { timeout: 60000 })

  const [assignment] = await rest(`/rest/v1/forge_training_assignments?id=eq.${fx.trainingId}&select=status`)

  expect(assignment.status).toBe('completed')

  await open(page, '/field/training')
  await expect(page.getByTestId('field-training-done').locator(`[data-field-training="${COURSE_TITLE}"]`)).toBeVisible()
  await expect(page.getByTestId('field-training-overdue').locator(`[data-field-training="${COURSE_TITLE}"]`)).toHaveCount(0)
})

test('someone else’s training assignment is 404', async ({ page }) => {
  const [other] = await rest(`/rest/v1/forge_training_assignments?organization_id=eq.${ORG}&personnel_id=neq.${fx.ownPersonId}&select=id&limit=1`)

  test.skip(!other, 'no other person has a training assignment')

  await login(page)

  const response = await open(page, `/field/training/${other.id}`)

  expect(response.status()).toBe(404)
})

test('on a tablet the forms list and a form fill in the rail layout', async ({ page }) => {
  await login(page)
  await page.setViewportSize({ width: 820, height: 1180 })
  await open(page, '/field/forms')

  const rail = await page.getByRole('navigation', { name: 'Field app' }).boundingBox()

  expect(rail.width).toBeLessThan(120)
  await page.locator(`[data-field-form="${TITLE}"] a`).click()
  await page.waitForURL(new RegExp(`/field/forms/${fx.templateId}`))
  await ready(page)
  await expect(page.getByLabel('Area inspected')).toBeVisible()
})

test('with forms.submit denied, Forms is unavailable and its quick action is gone', async ({ page }) => {
  psql(
    `insert into public.forge_user_permission_overrides (organization_id, user_id, permission_id, override_state, scope)
     select '${ORG}', '${EMPLOYEE}', id, 'deny', null from public.forge_permission_registry where permission_key = 'forms.submit'
     on conflict (organization_id, user_id, permission_id) do update set override_state = 'deny';`
  )

  await login(page)
  await open(page, '/field/forms')
  await expect(page.getByTestId('field-unavailable')).toBeVisible()
  await open(page, `/field/forms/${fx.templateId}`)
  await expect(page.getByTestId('field-unavailable')).toBeVisible()
  await open(page, '/field')
  await expect(page.locator('[data-field-action="forms"]')).toHaveCount(0)
})
