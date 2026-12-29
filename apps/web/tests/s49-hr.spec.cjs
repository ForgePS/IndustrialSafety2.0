/**
 * Slice 49 browser check: Human Resources, My Team and My HR.
 *
 * - An employee asks for time off and sees the hours first; their supervisor approves it in My Team.
 * - An employee finishes an onboarding step by uploading a file. Another company can't open it.
 * - A self-review goes to the supervisor, is shared, and is signed.
 * - HR adds an applicant, records an accepted offer and hires them: personnel file, pay and onboarding are there.
 * - Attendance points open the discipline form with the step that is due.
 * - A payroll run is filled, corrected, locked and downloaded.
 * - An anonymous message to HR holds no name; one by name gets an answer the employee can read.
 * - Employees can't open HR, and administrators don't get pay or cases. Another company's records are not found.
 *
 * HR records can't be deleted, so afterAll removes this run's rows with triggers off (local database only).
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/s49-hr.spec.cjs --reporter=line --workers=1
 */
const path = require('path')
const { test, expect } = require('@playwright/test')

const { runScript, query } = require(path.join(__dirname, '../../../scripts/portability/db.cjs'))

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const ORG = '20000000-0000-4000-8000-000000000100'
const EMPLOYEE = '20000000-0000-4000-8000-000000000600'
const DENISE = '60000000-0000-4000-8000-000000003001'
const LUIS = '60000000-0000-4000-8000-000000003005'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-S49 ${RUN}`
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF')

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const one = sql => (query(sql)[0] || [])[0]

const login = async (page, email) => {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'))
}

const open = async (page, url) => {
  await page.goto(baseURL + url)
  await page.waitForLoadState('networkidle')
}
const panel = (page, title) => page.locator(`[data-panel="${title}"]`)

// A Monday next year, far enough out to be free of demo time off and holidays.
const monday = (() => {
  const day = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 9, 1 + (Number(RUN) % 3) * 7))

  while (day.getUTCDay() !== 1) day.setUTCDate(day.getUTCDate() + 1)

  return day
})()
const iso = (add = 0) => new Date(monday.getTime() + add * 86400000).toISOString().slice(0, 10)

let started = {}

test.beforeAll(() => {
  started.at = one('select now()')
  query(`select public.forge_hr_ensure_defaults('${ORG}')`)
})

test.afterAll(() => {
  const since = `'${started.at}'`

  runScript(`begin;
    set local session_replication_role = replica;
    create temp table hired on commit drop as select personnel_id as id from forge_hr_applicants where organization_id = '${ORG}' and last_name = '${TAG}' and personnel_id is not null;
    delete from forge_hr_journey_steps where journey_id in (select id from forge_hr_journeys where personnel_id in (select id from hired));
    delete from forge_hr_journeys where personnel_id in (select id from hired);
    delete from forge_training_assignments where personnel_id in (select id from hired);
    delete from forge_hr_pay where personnel_id in (select id from hired);
    delete from forge_personnel_employment_events where personnel_id in (select id from hired);
    delete from forge_personnel where id in (select id from hired);
    delete from forge_hr_applicant_events where applicant_id in (select id from forge_hr_applicants where last_name = '${TAG}');
    delete from forge_hr_applicants where last_name = '${TAG}';
    delete from forge_hr_jobs where title like '${TAG}%';
    delete from forge_hr_leave_ledger where request_id in (select id from forge_hr_leave_requests where note = '${TAG}');
    delete from forge_hr_leave_requests where note = '${TAG}';
    delete from forge_hr_payroll_lines where run_id in (select id from forge_hr_payroll_runs where organization_id = '${ORG}' and created_at >= ${since});
    delete from forge_hr_payroll_runs where organization_id = '${ORG}' and created_at >= ${since};
    delete from forge_hr_case_notes where case_id in (select id from forge_hr_cases where title like '${TAG}%');
    delete from forge_hr_case_people where case_id in (select id from forge_hr_cases where title like '${TAG}%');
    delete from forge_hr_cases where title like '${TAG}%';
    delete from forge_hr_attendance where note = '${TAG}';
    delete from forge_hr_reviews where name = '${TAG}';
    delete from forge_hr_files where organization_id = '${ORG}' and name like 'card-${RUN}%';
    delete from forge_hr_journey_steps where journey_id = '${started.journey || '00000000-0000-0000-0000-000000000000'}';
    delete from forge_hr_journeys where id = '${started.journey || '00000000-0000-0000-0000-000000000000'}';
    update forge_hr_journeys set status = 'active' where id = '${started.demo || '00000000-0000-0000-0000-000000000000'}';
    commit;`)
})

test('time off: asked for, approved by the supervisor, taken from the balance', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/my-hr/time-off')
  const form = page.locator('[data-leave-form]')

  await form.getByLabel('Vacation').check()
  await form.getByLabel('First day').fill(iso())
  await form.getByLabel('Last day').fill(iso(1))
  await expect(page.locator('[data-leave-preview]')).toContainText('This takes 16 hours')
  await form.getByLabel('Note for your supervisor').fill(TAG)
  await form.getByRole('button', { name: 'Send request' }).click()
  await expect(panel(page, 'My requests').getByText(TAG)).toBeVisible()

  await login(page, 'denise.carter@cypressbend.example')
  await open(page, '/my-team')
  const row = panel(page, 'Time off to decide').locator('li', { hasText: TAG })

  await row.getByRole('button', { name: 'Approve' }).click()
  await expect(row).toHaveCount(0)
  expect(
    one(
      `select r.status || ' ' || l.hours from forge_hr_leave_requests r join forge_hr_leave_ledger l on l.request_id = r.id where r.note = '${TAG}'`
    )
  ).toBe('approved -16.00')
  expect(
    Number(
      one(
        `select count(*) from forge_notification_deliveries d join auth.users u on u.id = d.recipient_user_id where u.email = 'user@forge2.local' and d.title = 'Your time off was approved' and d.created_at >= '${started.at}'`
      )
    )
  ).toBe(2)
})

test('onboarding: an employee uploads a file, which finishes the step; others can’t open it', async ({ page }) => {
  started.demo = one(
    `select id from forge_hr_journeys where personnel_id = '${EMPLOYEE}' and kind = 'onboarding' and status = 'active'`
  )
  query(
    `update forge_hr_journeys set status = 'canceled' where personnel_id = '${EMPLOYEE}' and kind = 'onboarding' and status = 'active'`
  )
  started.journey = one(
    `insert into forge_hr_journeys (organization_id, personnel_id, kind, name, anchor_on) values ('${ORG}', '${EMPLOYEE}', 'onboarding', '${TAG}', current_date) returning id`
  )
  query(
    `insert into forge_hr_journey_steps (organization_id, journey_id, title, step_kind, owner, due_on, upload_category) values ('${ORG}', '${started.journey}', 'Upload card', 'upload', 'employee', current_date, 'certification'), ('${ORG}', '${started.journey}', 'Keep open', 'task', 'hr', current_date, null)`
  )
  await login(page, 'user@forge2.local')
  await open(page, '/my-hr')
  await page.locator('[data-step="Upload card"]').getByRole('button', { name: 'Upload' }).click()
  const dialog = page.getByRole('dialog')

  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: `card-${RUN}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from('not really a pdf') })
  await dialog.getByRole('button', { name: 'Add file' }).click()
  await expect(page.getByText('Use a PDF, a Word document')).toBeVisible()
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: `card-${RUN}.pdf`, mimeType: 'application/pdf', buffer: PDF })
  await dialog.getByRole('button', { name: 'Add file' }).click()
  await expect(panel(page, 'My files').getByText(`card-${RUN}.pdf`)).toBeVisible()
  await expect(page.locator('[data-step="Upload card"]')).toContainText('Done')
  const file = one(`select id from forge_hr_files where name = 'card-${RUN}.pdf'`)

  expect((await page.request.get(`${baseURL}/hr/files/${file}`)).status()).toBe(200)
  await login(page, 'northstar.admin@forge2.local')
  expect((await page.request.get(`${baseURL}/hr/files/${file}`)).status()).toBe(404)
})

test('review: self-review, supervisor, signature', async ({ page }) => {
  const id = one(
    `insert into forge_hr_reviews (organization_id, personnel_id, reviewer_id, name, period_start, period_end, due_on, questions) values ('${ORG}', '${EMPLOYEE}', '${DENISE}', '${TAG}', current_date - 90, current_date, current_date + 7, '[{"key":"safety","prompt":"Safety","kind":"rating"},{"key":"well","prompt":"What went well?","kind":"text"}]') returning id`
  )

  page.on('dialog', dialog => dialog.accept())
  await login(page, 'user@forge2.local')
  await open(page, '/my-hr/reviews/' + id)
  await page.getByText('Above expectations').click()
  await page.getByLabel('What went well?').fill('Learned the dryer line')
  await page.getByRole('button', { name: 'Send to my supervisor' }).click()
  await page.waitForURL(/\/my-hr$/)

  await login(page, 'denise.carter@cypressbend.example')
  await open(page, '/my-team/reviews/' + id)
  await expect(page.getByText('Learned the dryer line')).toBeVisible()
  await page.getByText('Outstanding', { exact: true }).click()
  await page.getByLabel('What went well?').fill('Quick learner')
  await page.getByRole('button', { name: /^Share with/ }).click()
  await expect(page.getByText('By Denise Carter')).toBeVisible()

  await login(page, 'user@forge2.local')
  await open(page, '/my-hr/reviews/' + id)
  await page.getByRole('button', { name: 'Read and sign' }).click()
  const dialog = page.getByRole('dialog')

  await dialog.getByLabel('Full name').fill('Forge Demo User')
  await dialog.getByLabel('I have read this review').check()
  await dialog.getByRole('button', { name: 'Sign', exact: true }).click()
  await expect(panel(page, 'Signed')).toContainText('Forge Demo User')
})

test('hiring: applicant, offer, hire', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/hr/hiring')
  await page.getByRole('button', { name: 'Open a job' }).click()
  let dialog = page.getByRole('dialog')

  await dialog.getByLabel('Job title').fill(`${TAG} Operator`)
  await dialog.getByLabel('Reports to').selectOption(DENISE)
  await dialog.getByRole('button', { name: 'Open job' }).click()
  await page.waitForURL(/\/hr\/hiring\/[0-9a-f-]{36}$/)
  await page.getByRole('button', { name: 'Add applicant' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('First name').fill('Riley')
  await dialog.getByLabel('Last name').fill(TAG)
  await dialog.getByLabel('How they found us').selectOption('referral')
  await dialog.getByRole('button', { name: 'Add applicant' }).click()
  await page.waitForURL(/\/hr\/hiring\/applicants\//)
  await page.getByRole('button', { name: 'Make offer' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Amount').fill('21.75')
  await dialog.getByLabel('Start date').fill(iso())
  await dialog.getByRole('button', { name: 'Record offer' }).click()
  await page.getByRole('button', { name: 'They accepted' }).click()
  await page.getByRole('button', { name: 'Hire', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Employee number').fill('PW' + RUN)
  await dialog.getByRole('button', { name: 'Hire', exact: true }).click()
  await page.waitForURL(/\/hr\/people\//)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Riley ${TAG}`)
  await expect(panel(page, 'Onboarding and offboarding').getByText('New employee')).toBeVisible()
  expect(
    one(
      `select p.rate || ' ' || s.last_name from forge_hr_applicants a join forge_hr_pay p on p.personnel_id = a.personnel_id join forge_personnel e on e.id = a.personnel_id join forge_personnel s on s.id = e.supervisor_personnel_id where a.last_name = '${TAG}'`
    )
  ).toBe('21.75 Carter')
})

test('attendance opens the discipline form with the step that is due', async ({ page }) => {
  query(
    `insert into forge_hr_attendance (organization_id, personnel_id, event_on, kind, note) values ('${ORG}', '${LUIS}', current_date - 2, 'no_show', '${TAG}'), ('${ORG}', '${LUIS}', current_date - 3, 'no_show', '${TAG}')`
  )
  await login(page, 'admin@forge2.local')
  await open(page, `/hr/people/${LUIS}?tab=attendance`)
  await page.getByRole('link', { name: 'Record the written warning' }).click()
  await expect(page.locator('[data-field="action_type"]')).toHaveValue('written_warning')
  await expect(page.locator('[data-field="category"]')).toHaveValue('attendance')
})

test('payroll: filled, corrected, locked, downloaded', async ({ page }) => {
  page.on('dialog', dialog => dialog.accept())
  await login(page, 'admin@forge2.local')
  await open(page, '/hr/payroll')
  await page.getByRole('button', { name: 'Start a payroll run' }).click()
  const dialog = page.getByRole('dialog')

  await dialog.getByLabel('From').fill(iso(-1))
  await dialog.getByLabel('To', { exact: false }).nth(0).fill(iso(5))
  await dialog.getByLabel('Pay date').fill(iso(10))
  await dialog.getByRole('button', { name: 'Start run' }).click()
  await page.waitForURL(/\/hr\/payroll\/[0-9a-f-]{36}$/)
  const id = page.url().split('/').pop()

  // Everyone needs pay before a run can lock; the demo leaves one person without it.
  query(
    `update forge_hr_payroll_lines set regular_hours = 0, holiday_hours = 0 where run_id = '${id}' and rate is null`
  )
  expect((await page.request.get(`${baseURL}/hr/payroll/${id}/export`)).status()).toBe(409)
  await page.getByLabel('Overtime hours for Hernandez, Luis').fill('3')
  await page.getByRole('button', { name: 'Save hours' }).click()
  await expect(page.getByRole('button', { name: 'Hours saved' })).toBeVisible()
  await page.getByRole('button', { name: 'Lock run' }).click()
  await expect(page.getByRole('link', { name: 'Download file' })).toBeVisible()
  const file = await (await page.request.get(`${baseURL}/hr/payroll/${id}/export`)).text()

  expect(file).toContain('"Hernandez, Luis","Earning","OT","Overtime","3"')
  expect(file).toContain('"Demo User, Forge","Earning","VAC","Vacation","16"')
})

test('contact HR: anonymous holds no name, and a named message gets an answer', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/my-hr/contact')
  const form = page.locator('[data-contact-hr]')

  for (const [title, anonymous] of [
    [`${TAG} quiet`, true],
    [`${TAG} named`, false]
  ]) {
    await form.getByLabel('What is this about?').selectOption('complaint')
    await form.getByLabel('Subject').fill(title)
    await form.getByLabel('What would you like HR to know?').fill('Something HR should look at')
    if (anonymous) await form.getByLabel('Send without my name').check()
    await form.getByRole('button', { name: 'Send to HR' }).click()
    await expect(form.getByLabel('Subject')).toHaveValue('')
  }

  await expect(panel(page, 'My messages').getByText(`${TAG} named`)).toBeVisible()
  await expect(panel(page, 'My messages').getByText(`${TAG} quiet`)).toHaveCount(0)
  const quiet = one(`select id from forge_hr_cases where title = '${TAG} quiet'`)

  expect(
    one(`select num_nonnulls(reported_by_id, created_by, location_id) from forge_hr_cases where id = '${quiet}'`)
  ).toBe('0')
  expect(one(`select count(*) from forge_creator_audit_log where entity_id = '${quiet}'`)).toBe('0')
  expect(
    one(`select count(*) from forge_notification_events where resource_id = '${quiet}' and actor_user_id is not null`)
  ).toBe('0')

  await login(page, 'admin@forge2.local')
  await open(page, '/hr/cases/' + one(`select id from forge_hr_cases where title = '${TAG} named'`))
  await page.getByRole('button', { name: 'Add note' }).click()
  let dialog = page.getByRole('dialog')

  await dialog.getByLabel('Note', { exact: false }).last().fill('Private HR note')
  await dialog.getByRole('button', { name: 'Add note' }).click()
  await expect(panel(page, 'Record').getByText('Private HR note')).toBeVisible()
  await page.getByRole('button', { name: 'Reply to employee' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Message').fill('Thanks, we are on it')
  await dialog.getByRole('button', { name: 'Send' }).click()
  await expect(panel(page, 'Record').getByText('Thanks, we are on it')).toBeVisible()

  await login(page, 'user@forge2.local')
  await open(page, '/my-hr/contact')
  await expect(page.getByText('Thanks, we are on it')).toBeVisible()
  expect(await page.content()).not.toContain('Private HR note')
})

test('who can open what', async ({ page }) => {
  const landing = async url => {
    await page.goto(baseURL + url)

    return new URL(page.url()).pathname
  }

  await login(page, 'user@forge2.local')
  for (const url of ['/hr', '/hr/pay', '/hr/cases', '/hr/people/' + LUIS, '/my-team'])
    expect(await landing(url), url).toBe('/dashboard')
  expect((await page.request.get(baseURL + '/hr/reports/export/roster')).status()).toBe(404)

  // A company administrator runs HR but doesn't see pay or cases.
  await login(page, 'northstar.admin@forge2.local')
  expect(await landing('/hr')).toBe('/hr')
  await expect(
    page.getByRole('navigation', { name: 'Human Resources' }).getByRole('link', { name: 'Pay & benefits' })
  ).toHaveCount(0)
  for (const url of ['/hr/pay', '/hr/payroll', '/hr/cases']) expect(await landing(url), url).toBe('/dashboard')
  expect((await page.request.get(baseURL + '/hr/reports/export/pay')).status()).toBe(404)
  const other = await page.request.get(baseURL + '/hr/people/' + LUIS)

  expect(await other.text()).not.toContain('Hernandez')
})

test('the daily job needs its secret and runs twice without repeating itself', async ({ request }) => {
  expect((await request.get(baseURL + '/api/hr/cron')).status()).toBe(401)
  const run = () =>
    request.post(baseURL + '/api/hr/cron', {
      headers: { Authorization: 'Bearer ' + (process.env.FORGE_CRON_SECRET || 'local-cron-secret') }
    })

  expect((await run()).status()).toBe(200)
  const again = await (await run()).json()

  expect([again.accruals, again.overdue, again.expiring, again.failed]).toEqual([0, 0, 0, 0])
})
