/**
 * Port slice 23 browser checks: Import Center.
 *
 * - A personnel CSV with one bad row and one row matching an existing person: the preview counts and per-row problems,
 *   matches and plan; the run and its results; the rollback removes what it created.
 * - A chemicals CSV with Forge 1.0 column names lands in the catalog, approved with restrictions to the listed location,
 *   with its PPE and SDS link.
 * - Above the approval threshold an import waits for approval; the uploader can't approve it; someone else can. A user
 *   who may only view (and approve) imports can't run one.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s23-imports.spec.cjs --reporter=line --workers=1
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
const USER = '20000000-0000-4000-8000-000000000002'
const TAG = 'PW-S23'
const RUN = Date.now().toString().slice(-6)
const LAST = `Imp ${RUN}`
const QUAT = `${TAG} Quat ${RUN}`
const DEPT = `${TAG} Dept ${RUN}`
const fixture = { overrides: [] }

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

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

const csv = rows => rows.map(cells => cells.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n')

/** Upload a CSV on /imports/new and land on the import's page. */
const upload = async (page, type, name, rows) => {
  await open(page, '/imports/new')
  const form = page.locator('[data-import-upload]')

  await form.locator('select[name="type"]').selectOption(type)
  await form.locator('input[name="file"]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv(rows)) })
  await form.locator('[data-import-upload-submit]').click()
  await page.waitForURL(url => /^\/imports\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  return new URL(page.url()).pathname.split('/').pop()
}

const checkFile = async page => {
  await page.locator('[data-import-validate]').click()
  await expect(page.locator('[data-import-step="preview"]')).toBeVisible({ timeout: 240000 })
}

const jobRow = async id => (await rest(`forge_import_jobs?id=eq.${id}&select=*`))[0]

test.beforeAll(async () => {
  fixture.savedSettings = psql(`select row_to_json(s) from public.forge_import_settings s where organization_id = '${ORG}';`).trim()
  psql(`delete from public.forge_import_settings where organization_id = '${ORG}';`)
  fixture.location = (await rest(`locations?id=eq.${LOCATION}&select=name,code`))[0]

  // The person the duplicate row matches.
  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: `${TAG} Existing`, last_name: LAST, employee_number: `PWS23-${RUN}-D`, location_id: LOCATION, employment_status: 'active' }
  })

  fixture.existingId = person.id

  // The demo user may view and approve imports, but not run them.
  const permissions = await rest('forge_permission_registry?permission_key=in.(imports.view,imports.approve)&select=id')

  for (const permission of permissions) {
    await rest(`forge_user_permission_overrides?organization_id=eq.${ORG}&user_id=eq.${USER}&permission_id=eq.${permission.id}`, { method: 'DELETE' })
    await rest('forge_user_permission_overrides', { method: 'POST', body: { organization_id: ORG, user_id: USER, permission_id: permission.id, override_state: 'allow', scope: 'organization' } })
    fixture.overrides.push(permission.id)
  }
})

test.afterAll(async () => {
  for (const permissionId of fixture.overrides) {
    await rest(`forge_user_permission_overrides?organization_id=eq.${ORG}&user_id=eq.${USER}&permission_id=eq.${permissionId}`, { method: 'DELETE' }).catch(() => {})
  }
  psql(`begin; set local session_replication_role = replica;
    create temp table s23_jobs on commit drop as select id, storage_path from public.forge_import_jobs where organization_id = '${ORG}' and file_name like '${TAG}-%-${RUN}.csv';
    delete from public.forge_import_journal where job_id in (select id from s23_jobs);
    delete from public.forge_import_rows where job_id in (select id from s23_jobs);
    delete from public.forge_import_jobs where id in (select id from s23_jobs);
    delete from storage.objects where bucket_id = 'forge-imports' and name in (select storage_path from s23_jobs);
    delete from public.forge_import_profiles where organization_id = '${ORG}' and name = '${TAG} ${RUN}';
    create temp table s23_chem on commit drop as select id from public.forge_chemicals where organization_id = '${ORG}' and product_name = '${QUAT}';
    delete from public.forge_chemical_activity where chemical_id in (select id from s23_chem);
    delete from public.forge_chemical_sds where chemical_id in (select id from s23_chem);
    delete from public.forge_chemical_components where chemical_id in (select id from s23_chem);
    delete from public.forge_chemicals where id in (select id from s23_chem);
    delete from public.forge_departments where organization_id = '${ORG}' and name = '${DEPT}';
    delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${LAST}');
    delete from public.forge_personnel where organization_id = '${ORG}' and last_name = '${LAST}';
    delete from public.forge_import_settings where organization_id = '${ORG}';
    ${fixture.savedSettings ? `insert into public.forge_import_settings select * from json_populate_record(null::public.forge_import_settings, '${fixture.savedSettings.replace(/'/g, "''")}'::json);` : ''}
    commit;`)
})

test('import personnel with a bad row and a duplicate, check the preview, run it and roll it back', async ({ page }) => {
  await login(page)
  const jobId = await upload(page, 'personnel', `${TAG}-people-${RUN}.csv`, [
    ['First Name', 'Last Name', 'Employee ID', 'Email', 'Site', 'Job Title'],
    [`${TAG} Ann`, LAST, `PWS23-${RUN}-1`, `ann.${RUN}@example.com`, fixture.location.name, 'Welder'],
    [`${TAG} Bob`, LAST, `PWS23-${RUN}-2`, 'not-an-email', fixture.location.code, 'Fitter'],
    [`${TAG} Existing`, LAST, `PWS23-${RUN}-D`, '', fixture.location.code, 'Lead'],
    [`${TAG} Cara`, LAST, `PWS23-${RUN}-3`, '', '', 'Painter']
  ])

  // Columns are matched by their headings; the required fields are mapped.
  const mapping = page.locator('[data-import-mapping]')

  await expect(mapping.locator('select[name="map:Employee ID"]')).toHaveValue('employee_number')
  await expect(mapping.locator('select[name="map:Site"]')).toHaveValue('location')
  await expect(mapping.locator('[data-required-field="first_name"]')).toHaveAttribute('data-mapped', 'yes')
  // Save the mapping for next time.
  await mapping.locator('input[name="profile_name"]').fill(`${TAG} ${RUN}`)
  await mapping.locator('[data-import-save-mapping]').click()
  await expect.poll(async () => (await rest(`forge_import_profiles?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(`${TAG} ${RUN}`)}&select=mapping`))[0]?.mapping?.['Employee ID'] || null, { timeout: 60000 }).toBe('employee_number')
  // Rows without a location get the default one.
  await mapping.locator('select[name="default_location_id"]').selectOption(LOCATION)
  await checkFile(page)

  const counts = page.locator('[data-import-counts]')

  await expect(counts.locator('[data-import-count="total"]')).toContainText('4')
  await expect(counts.locator('[data-import-count="invalid"]')).toContainText('1')
  await expect(counts.locator('[data-import-count="duplicates"]')).toContainText('1')
  await expect(counts.locator('[data-import-count="to_create"]')).toContainText('2')
  await expect(counts.locator('[data-import-count="to_skip"]')).toContainText('1')
  await expect(page.locator('[data-import-line="3"]')).toHaveAttribute('data-line-status', 'invalid')
  await expect(page.locator('[data-import-line="3"] [data-row-problem]')).toContainText('isn\'t an email address')
  await expect(page.locator('[data-import-line="4"]')).toHaveAttribute('data-line-operation', 'skip')
  await expect(page.locator('[data-import-line="4"]')).toContainText(`Same employee number as ${TAG} Existing ${LAST}`)
  await expect(page.locator('[data-import-line="2"] [data-plan]')).toHaveText('Create')
  // Filtering by status.
  await page.locator('[data-row-filter="invalid"]').click()
  await expect(page.locator('[data-import-line]')).toHaveCount(1)
  await page.locator('[data-row-filter="all"]').click()
  await expect(page.locator('[data-import-line]')).toHaveCount(4)

  // Run: two people are created, the duplicate is skipped.
  await page.locator('[data-import-run]').click()
  await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })
  await expect(page.locator('[data-import-step="results"] [data-import-count="created"]')).toContainText('2')
  await expect(page.locator('[data-import-line="2"]')).toHaveAttribute('data-line-status', 'created')
  await expect(page.locator('[data-import-line="4"]')).toHaveAttribute('data-line-status', 'skipped')
  const people = await rest(`forge_personnel?organization_id=eq.${ORG}&last_name=eq.${encodeURIComponent(LAST)}&select=first_name,employee_number,location_id,job_title&order=employee_number`)

  expect(people.map(person => [person.first_name, person.location_id, person.job_title])).toEqual([
    [`${TAG} Ann`, LOCATION, 'Welder'],
    [`${TAG} Cara`, LOCATION, 'Painter'],
    [`${TAG} Existing`, LOCATION, null]
  ])
  // The rows not imported download as CSV.
  const errors = await page.request.get(`${baseURL}/imports/${jobId}/errors`)

  expect(errors.status()).toBe(200)
  expect(await errors.text()).toContain('not-an-email')

  // Roll back: the two created people are removed; the existing one stays.
  const rollback = page.locator('[data-import-rollback]')

  await rollback.locator('textarea[name="rollback_reason"]').fill('Wrong export')
  await rollback.locator('[data-import-rollback-start]').click()
  await expect(page.locator('[data-import-status="rolled_back"]')).toBeVisible({ timeout: 300000 })
  await expect(page.locator('[data-import-line="2"]')).toHaveAttribute('data-line-status', 'rolled_back')
  await expect(page.locator('[data-rollback-reason]')).toContainText('Wrong export')
  const left = await rest(`forge_personnel?organization_id=eq.${ORG}&last_name=eq.${encodeURIComponent(LAST)}&select=id`)

  expect(left.map(person => person.id)).toEqual([fixture.existingId])
  await expect(page.locator('[data-journal-action="rolled_back"]')).toBeVisible()
  // The import is listed in the history.
  await open(page, '/imports')
  await expect(page.locator('[data-import-list]')).toContainText(`${TAG}-people-${RUN}.csv`)
})

test('a chemicals CSV with Forge 1.0 columns lands in the catalog restricted to the listed location', async ({ page }) => {
  await login(page)
  await upload(page, 'chemicals', `${TAG}-chemicals-${RUN}.csv`, [
    ['name', 'manufacturer', 'intended_use', 'approved_areas', 'restricted_areas', 'ppe_required', 'status', 'sds_url'],
    [QUAT, `${TAG} Supply`, 'Food contact surfaces', JSON.stringify([fixture.location.name]), 'Not near ovens', JSON.stringify(['Goggles', 'Nitrile gloves']), 'APPROVED', 'https://example.com/sds/quat.pdf']
  ])
  await expect(page.locator('select[name="map:approved_areas"]')).toHaveValue('approved_locations')
  await expect(page.locator('select[name="map:restricted_areas"]')).toHaveValue('conditions')
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await page.locator('[data-import-run]').click()
  await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })

  const [chemical] = await rest(`forge_chemicals?organization_id=eq.${ORG}&product_name=eq.${encodeURIComponent(QUAT)}&select=id,status,allowed_location_ids,conditions,ppe_required,intended_use`)

  expect(chemical.status).toBe('restricted')
  expect(chemical.allowed_location_ids).toEqual([LOCATION])
  expect(chemical.conditions).toBe('Not near ovens')
  expect(chemical.ppe_required).toEqual(['goggles', 'chemical_gloves'])
  const sds = await rest(`forge_chemical_sds?chemical_id=eq.${chemical.id}&select=url,is_current`)

  expect(sds).toEqual([{ url: 'https://example.com/sds/quat.pdf', is_current: true }])
})

test('above the threshold an import needs approval by someone else; a viewer cannot run it', async ({ page, browser }) => {
  psql(`insert into public.forge_import_settings (organization_id, approval_row_threshold) values ('${ORG}', 1) on conflict (organization_id) do update set approval_row_threshold = 1;`)
  await login(page)
  const jobId = await upload(page, 'departments', `${TAG}-departments-${RUN}.csv`, [['Name', 'Location'], [DEPT, fixture.location.code]])

  await checkFile(page)
  await expect(page.locator('[data-needs-approval]')).toBeVisible()
  await expect(page.locator('[data-import-run]')).toHaveCount(0)
  await page.locator('[data-import-action="submit"]').click()
  await expect(page.locator('[data-import-status="awaiting_approval"]')).toBeVisible({ timeout: 120000 })
  // The uploader can't approve their own import.
  await expect(page.locator('[data-import-action="approve"]')).toHaveCount(0)
  await expect(page.locator('[data-approval-problem]')).toContainText('Someone other than the person who uploaded the file must approve it.')

  // The demo user may approve, but not run.
  const context = await browser.newContext()
  const other = await context.newPage()

  await login(other, 'user@forge2.local')
  await open(other, '/imports/new')
  expect(new URL(other.url()).pathname).not.toBe('/imports/new')
  await open(other, '/imports/' + jobId)
  await expect(other.locator('[data-import-tab="new"]')).toHaveCount(0)
  await other.locator('textarea[name="approval_note"]').fill('Checked against HR')
  await other.locator('[data-import-action="approve"]').click()
  await expect(other.locator('[data-import-status="approved"]')).toBeVisible({ timeout: 120000 })
  await expect(other.locator('[data-import-run]')).toHaveCount(0)
  await expect(other.locator('[data-import-action="cancel"]')).toHaveCount(0)
  await context.close()

  // The uploader runs it once approved.
  await open(page, '/imports/' + jobId)
  await page.locator('[data-import-run]').click()
  await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })
  const job = await jobRow(jobId)

  expect([job.approved_by, job.approval_note, job.created_count]).toEqual([USER, 'Checked against HR', 1])
  const departments = await rest(`forge_departments?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(DEPT)}&select=location_id`)

  expect(departments).toEqual([{ location_id: LOCATION }])
})
