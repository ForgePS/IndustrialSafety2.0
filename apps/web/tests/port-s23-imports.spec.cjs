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

test('every HR export column is saved, updated in place and rolled back', async ({ page }) => {
  const DIVISION = `${TAG} Div ${RUN}`
  const [division] = await rest('divisions', { method: 'POST', body: { organization_id: ORG, name: DIVISION } })
  const existing = fixture.existingId

  try {
    // The existing person already has a birth date, a contact kept by the import, and one the file updates.
    await rest('forge_personnel_sensitive', { method: 'POST', body: { personnel_id: existing, organization_id: ORG, date_of_birth: '1970-01-01', country_code: 'US' } })
    await rest('rpc/forge_replace_personnel_emergency_contacts', {
      method: 'POST',
      body: { p_organization_id: ORG, p_personnel_id: existing, p_actor_user_id: USER, p_contacts: [{ name: 'Kept Person', phone: '1' }, { name: 'Bo Lee', phone: '2', email: 'bo@example.com' }] }
    })
    await login(page)
    const headings = [
      'EMPLOYEE NUMBER', 'FIRST NAME', 'MIDDLE INIT', 'LAST NAME', 'SUFFIX', 'ADDRESS', 'CITY', 'STATE', 'ZIP', 'COMPANY PHONE', 'DATE OF BIRTH', 'SEX', 'EMAIL 2',
      "EMERGENCY CONTACT'NAME", 'EMERGENCY CONTACT RELATIONSHIP', 'EMERGENCY CONTACT PHONE', "EMERGENCY CONTACT'NAME", 'EMERGENCY CONTACT RELATIONSHIP', 'EMERGENCY CONTACT CELL PHONE', 'DIVISION'
    ]

    await upload(page, 'personnel', `${TAG}-hr-${RUN}.csv`, [
      headings,
      [`PWS23-${RUN}-H`, `${TAG} Hana`, 'B', LAST, 'JR', '12 MAIN ST,', 'STUTTGART', 'AR', '72160', '2469', '11/02/1963', 'F', `hana.${RUN}@example.com`, 'Al Lee', 'S', '870-555-0101', 'Cy Lee', 'C', '870-555-0102', DIVISION.toUpperCase()],
      [`PWS23-${RUN}-D`, `${TAG} Existing`, 'Q', LAST, '', '9 OAK', '', '', '', 'EXT 9', '3/4/1971', 'M', '', 'BO LEE', 'P', '870-555-0109', '', '', '', 'Nowhere']
    ])
    const mapping = page.locator('[data-import-mapping]')

    // Nothing is left out.
    for (const select of await mapping.locator('select[name^="map:"]').all()) await expect(select).not.toHaveValue('')
    await mapping.locator('input[name="duplicate_mode"][value="update"]').check()
    await checkFile(page)
    await expect(page.locator('[data-import-line="3"] [data-row-warning]')).toContainText('Division "Nowhere" isn\'t set up')
    await expect(page.locator('[data-value-group="division"]')).toContainText('Nowhere')
    await page.locator('[data-import-run]').click()
    await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })

    const [hana] = await rest(`forge_personnel?organization_id=eq.${ORG}&employee_number=eq.PWS23-${RUN}-H&select=*`)
    const sensitive = async id => (await rest(`forge_personnel_sensitive?personnel_id=eq.${id}&select=*`))[0]
    const contacts = async id => (await rest(`forge_personnel_emergency_contacts?personnel_id=eq.${id}&select=*&order=priority`)).map(item => [item.name, item.relationship, item.phone, item.email])

    expect([hana.middle_name, hana.suffix, hana.work_phone, hana.secondary_email, hana.division_id]).toEqual(['B', 'JR', '2469', `hana.${RUN}@example.com`, division.id])
    expect(await sensitive(hana.id)).toMatchObject({ date_of_birth: '1963-11-02', sex: 'female', address_line1: '12 MAIN ST', city: 'STUTTGART', state_region: 'AR', postal_code: '72160' })
    expect(await contacts(hana.id)).toEqual([['Al Lee', 'Spouse', '870-555-0101', null], ['Cy Lee', 'Child', '870-555-0102', null]])
    expect(await sensitive(existing)).toMatchObject({ date_of_birth: '1971-03-04', sex: 'male', address_line1: '9 OAK', country_code: 'US' })
    expect(await contacts(existing)).toEqual([['Kept Person', null, '1', null], ['Bo Lee', 'Parent', '870-555-0109', 'bo@example.com']])
    const url = page.url()

    // The person's page shows them.
    await open(page, `/personnel/${hana.id}`)
    await expect(page.locator('#work_phone')).toHaveValue('2469')
    await expect(page.locator('#secondary_email')).toHaveValue(`hana.${RUN}@example.com`)
    await expect(page.locator('#sensitive-date_of_birth')).toHaveValue('1963-11-02')
    await expect(page.locator('#contact-1-name')).toHaveValue('Cy Lee')

    // The audit log names the private fields that changed, never their values.
    const log = await rest(`forge_creator_audit_log?entity_id=eq.${hana.id}&select=action,after_value`)

    expect(log.map(item => item.action)).toContain('personnel.sensitive_updated')
    expect(JSON.stringify(log)).not.toContain('1963-11-02')

    await page.goto(url)
    await page.waitForLoadState('networkidle')
    await page.locator('[data-import-rollback] textarea[name="rollback_reason"]').fill('Test')
    await page.locator('[data-import-rollback-start]').click()
    await expect(page.locator('[data-import-status="rolled_back"]')).toBeVisible({ timeout: 300000 })
    expect(await rest(`forge_personnel?id=eq.${hana.id}&select=id`)).toEqual([])
    expect(await sensitive(existing)).toMatchObject({ date_of_birth: '1970-01-01', sex: null, address_line1: null, country_code: 'US' })
    expect(await contacts(existing)).toEqual([['Kept Person', null, '1', null], ['Bo Lee', null, '2', 'bo@example.com']])
    expect((await rest(`forge_personnel?id=eq.${existing}&select=middle_name,work_phone`))[0]).toEqual({ middle_name: null, work_phone: null })
  } finally {
    await rest(`forge_personnel_sensitive?personnel_id=eq.${existing}`, { method: 'DELETE' })
    await rest(`forge_personnel_emergency_contacts?personnel_id=eq.${existing}`, { method: 'DELETE' })
    await rest(`divisions?id=eq.${division.id}`, { method: 'DELETE' })
  }
})

test('people without an email get the shared address, which never matches or replaces anyone', async ({ page }) => {
  const SHARED = `shared.${RUN}@example.com`
  const OWN = `own.${RUN}@example.com`
  const emails = async () =>
    Object.fromEntries((await rest(`forge_personnel?organization_id=eq.${ORG}&last_name=eq.${encodeURIComponent(LAST)}&select=first_name,email`)).map(person => [person.first_name.replace(`${TAG} `, ''), person.email]))

  await login(page)
  await open(page, '/imports/settings')
  await page.locator('input[name="default_personnel_email"]').fill(SHARED)
  await page.locator('[data-import-settings-form] button[type="submit"]').click()
  await expect(page.getByText('Settings saved.')).toBeVisible({ timeout: 120000 })

  const run = async (label, rows) => {
    await upload(page, 'personnel', `${TAG}-${label}-${RUN}.csv`, [['Employee number', 'First name', 'Last name', 'Email'], ...rows.map(([number, name, email]) => [`PWS23-${RUN}-${number}`, `${TAG} ${name}`, LAST, email])])
    await page.locator('input[name="duplicate_mode"][value="update"]').check()
    await checkFile(page)
  }

  const finish = async () => {
    await page.locator('[data-import-run]').click()
    await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })
  }

  // Two people without an email are two people, not repeats of each other.
  await run('shared', [['S1', 'Uma', ''], ['S2', 'Vic', ''], ['S3', 'Wes', OWN]])
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('3')
  await expect(page.locator('[data-import-line="2"] [data-row-warning]')).toContainText(`No email, so ${SHARED} is used.`)
  await finish()
  expect(await emails()).toMatchObject({ Uma: SHARED, Vic: SHARED, Wes: OWN })

  // A new person isn't taken for one of them; a blank cell keeps Wes's own email; Uma's real one replaces the shared.
  await run('shared-again', [['S1', 'Uma', `uma.${RUN}@example.com`], ['S3', 'Wes', ''], ['S4', 'Xan', '']])
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await finish()
  expect(await emails()).toMatchObject({ Uma: `uma.${RUN}@example.com`, Vic: SHARED, Wes: OWN, Xan: SHARED })
})

test('names in capitals keep their normal case, and the preview shows old and new values', async ({ page }) => {
  const numbers = ['C1', 'C2', 'C3'].map(item => `PWS23-${RUN}-${item}`)
  const people = async () => rest(`forge_personnel?organization_id=eq.${ORG}&employee_number=in.(${numbers.join(',')})&select=id,first_name,last_name,phone&order=employee_number`)

  try {
    await rest('forge_personnel', {
      method: 'POST',
      body: [
        { organization_id: ORG, first_name: 'Ann', last_name: 'DeWitt', email: `ann.${RUN}@example.com`, employee_number: numbers[0], location_id: LOCATION, employment_status: 'active' },
        { organization_id: ORG, first_name: 'Bea', last_name: 'Stone', email: `bea.${RUN}@example.com`, employee_number: numbers[1], location_id: LOCATION, employment_status: 'active' }
      ]
    })
    const [ann] = await people()

    await rest('forge_personnel_sensitive', { method: 'POST', body: { personnel_id: ann.id, organization_id: ORG, city: 'Stuttgart', country_code: 'US' } })
    await login(page)
    await upload(page, 'personnel', `${TAG}-caps-${RUN}.csv`, [
      ['Employee number', 'First name', 'Last name', 'Phone', 'City', 'Emergency contact name', 'Emergency contact phone'],
      [numbers[0], 'ANN', 'DEWITT', '555-0101', 'STUTTGART', 'AL LEE', '555-0109'],
      [numbers[1], 'BEA', 'MCGEE', '', '', '', ''],
      [numbers[2], 'CAL', "O'NEAL", '', '', '', '']
    ])
    await page.locator('input[name="duplicate_mode"][value="update"]').check()
    await checkFile(page)
    const changes = line => page.locator(`[data-import-line="${line}"] [data-row-change]`)

    await expect(changes(2)).toHaveText(['Phone: (blank) → 555-0101', 'Emergency contacts: (blank) → Al Lee 555-0109'])
    await expect(changes(3)).toHaveText(['Last name: Stone → McGee'])
    await page.locator('[data-row-filter="names"]').click()
    await expect(page.locator('[data-import-line="2"]')).toHaveCount(0, { timeout: 120000 })
    await expect(page.locator('[data-import-line]')).toHaveCount(1)
    await page.locator('[data-import-run]').click()
    await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })
    expect((await people()).map(item => [item.first_name, item.last_name, item.phone])).toEqual([['Ann', 'DeWitt', '555-0101'], ['Bea', 'McGee', null], ['Cal', "O'Neal", null]])
    expect((await rest(`forge_personnel_sensitive?personnel_id=eq.${ann.id}&select=city`))[0].city).toBe('Stuttgart')
  } finally {
    const mine = `select id from public.forge_personnel where organization_id = '${ORG}' and employee_number in (${numbers.map(item => `'${item}'`).join(',')})`

    psql(`begin; set local session_replication_role = replica;
      delete from public.forge_personnel_sensitive where personnel_id in (${mine});
      delete from public.forge_personnel_emergency_contacts where personnel_id in (${mine});
      delete from public.forge_personnel_employment_events where personnel_id in (${mine});
      delete from public.forge_personnel where id in (${mine});
      commit;`)
  }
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
