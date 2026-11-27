/**
 * Port slice 22 browser checks: Chemical Safety.
 *
 * - Request a chemical (with the suggested pictograms), add its SDS by link, approve it.
 * - Containers: an oxidizer next to a flammable in one area shows the incompatible-storage warning; 125 gal of a
 *   Category 2 flammable on a shelf shows the flammable limit warning; counting a container to zero empties it.
 * - The GHS label print page renders from the chemical.
 * - An exposure sample over the limit, and a corrective action opened from it.
 * - A location QR lists the safety data sheets to an anonymous visitor (on a sign-in-only QR) and opens them.
 * - Company settings save.
 * - A view-only employee sees no review, edit, inventory or settings actions, and no training gaps.
 * - Port slice 22c: the QR scan log shows the SDS list view and the sheet opened (and a denied one); the Tier II report
 *   lists ammonia (an EHS by CAS, 600 lb over its 500 lb threshold) with range code, hazard categories and storage, in the
 *   page, CSV and print view; the chemical page and inventory show who lacks the course ammonia requires.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s22-chemicals.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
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
const TAG = 'PW-S22'
const RUN = Date.now().toString().slice(-6)
const ACETONE = `${TAG} Acetone ${RUN}`
const OXIDIZER = `${TAG} Pool Oxidizer ${RUN}`
const AMMONIA = `${TAG} Ammonia ${RUN}`
const COURSE = `${TAG} Ammonia handling ${RUN}`
const TANK = `${TAG} Tank ${RUN}`
const ROOM = `${TAG} Room ${RUN}`
const SHOP = `${TAG} Shop ${RUN}`
const SDS_URL = 'https://example.com/sds/acetone.pdf'
const fixture = {}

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

const daysFromNow = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)

const chemicalRow = async id => (await rest(`forge_chemicals?id=eq.${id}&select=*`))[0]

/** Fill and submit the container form on /chemicals/inventory/new. */
const fillContainer = async (page, { chemicalId, area, storage = 'shelf', count, size, unit = 'gal' }) => {
  const form = page.locator('[data-container-form="new"]')

  await form.locator('select[name="chemical_id"]').selectOption(chemicalId)
  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="area"]').fill(area)
  await form.locator('select[name="storage_type"]').selectOption(storage)
  await form.locator('input[name="container_count"]').fill(String(count))
  await form.locator('input[name="size"]').fill(String(size))
  await form.locator('select[name="unit"]').selectOption(unit)

  return form
}

const saveContainer = async (page, form) => {
  await form.locator('[data-container-save]').click()
  await page.waitForURL(url => /^\/chemicals\/inventory\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })

  return new URL(page.url()).pathname.split('/').pop()
}

test.beforeAll(async () => {
  fixture.savedSettings = psql(`select row_to_json(s) from public.forge_chemical_settings s where organization_id = '${ORG}';`).trim()
  // Start from the defaults: approval and an SDS required, storage problems warned about but not refused.
  psql(`delete from public.forge_chemical_settings where organization_id = '${ORG}';`)
  fixture.adminId = psql(`select id from auth.users where email = 'admin@forge2.local';`).trim()

  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: TAG, last_name: `Painter ${RUN}`, employee_number: `${TAG}-${RUN}`, location_id: LOCATION, employment_status: 'active' }
  })

  fixture.personnelId = person.id

  // An approved oxidizer, seeded through the workflow functions.
  fixture.oxidizerId = psql(`select public.forge_chemical_save('${ORG}', '${fixture.adminId}', null,
    '{"product_name": "${OXIDIZER}", "manufacturer": "${TAG} Supply", "physical_state": "solid", "signal_word": "danger", "pictograms": ["oxidizer", "corrosive"], "hazard_classes": ["oxidizer", "eye_damage"]}'::jsonb, '[]'::jsonb);`).trim()
  psql(`select public.forge_chemical_add_sds('${ORG}', '${fixture.adminId}', '${fixture.oxidizerId}', '{"revision_date": "${daysFromNow(-30)}", "url": "https://example.com/sds/oxidizer.pdf"}'::jsonb);
    select public.forge_chemical_review('${ORG}', '${fixture.adminId}', '${fixture.oxidizerId}', 'approve', null, null, '{}');`)
  // Fail here, not as a select-option timeout later, if the seed or approval didn't take.
  expect(psql(`select status from public.forge_chemicals where id = '${fixture.oxidizerId}';`).trim()).toBe('approved')

  // Port slice 22c: ammonia, an extremely hazardous substance by its CAS number (TPQ 500 lb), that requires a course
  // nobody at the location has; 2 x 300 lb cylinders in use this year are over its Tier II threshold.
  fixture.courseId = psql(`insert into public.forge_training_courses (organization_id, title, is_active) values ('${ORG}', '${COURSE}', true) returning id;`).trim().split(/\s+/)[0]
  fixture.ammoniaId = psql(`select public.forge_chemical_save('${ORG}', '${fixture.adminId}', null,
    '{"product_name": "${AMMONIA}", "manufacturer": "${TAG} Gas", "physical_state": "gas", "signal_word": "danger", "pictograms": ["compressed_gas", "toxic", "corrosive"],
      "hazard_classes": ["gas_under_pressure", "acute_toxicity", "skin_corrosion"], "corrosive_kind": "base", "required_course_ids": ["${fixture.courseId}"]}'::jsonb,
    '[{"name": "Ammonia", "cas_number": "7664-41-7", "percent_max": 100}]'::jsonb);`).trim()
  psql(`select public.forge_chemical_add_sds('${ORG}', '${fixture.adminId}', '${fixture.ammoniaId}', '{"revision_date": "${daysFromNow(-30)}", "url": "https://example.com/sds/ammonia.pdf"}'::jsonb);
    select public.forge_chemical_review('${ORG}', '${fixture.adminId}', '${fixture.ammoniaId}', 'approve', null, null, '{}');
    select public.forge_chemical_container_save('${ORG}', '${fixture.adminId}', null, '{"chemical_id": "${fixture.ammoniaId}", "location_id": "${LOCATION}", "area": "${TANK}",
      "storage_type": "gas_cage", "container_type": "cylinder", "container_count": 2, "size": 300, "unit": "lb"}'::jsonb);`)
  expect(psql(`select status from public.forge_chemicals where id = '${fixture.ammoniaId}';`).trim()).toBe('approved')
  fixture.year = Number(psql(`select public.forge_chemical_today('${ORG}');`).trim().slice(0, 4))
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s22_chemicals on commit drop as select id from public.forge_chemicals where organization_id = '${ORG}' and product_name like '${TAG} % ${RUN}';
    create temp table s22_containers on commit drop as select id from public.forge_chemical_containers where chemical_id in (select id from s22_chemicals);
    create temp table s22_exposures on commit drop as select id from public.forge_chemical_exposures where chemical_id in (select id from s22_chemicals);
    create temp table s22_capas on commit drop as select id from public.forge_corrective_actions where organization_id = '${ORG}' and source_type = 'chemical_exposure' and source_id in (select id::text from s22_exposures);
    create temp table s22_tasks on commit drop as select id from public.forge_tasks where organization_id = '${ORG}' and source_type = 'corrective_action' and source_id::text in (select id::text from s22_capas);
    create temp table s22_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG} % ${RUN}';
    delete from public.forge_qr_scans where qr_code_id in (select id from s22_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from s22_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from s22_qrs);
    delete from public.forge_qr_codes where id in (select id from s22_qrs);
    delete from public.forge_chemical_notice_log where subject_id in (select id from s22_chemicals union select id from s22_containers);
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id in (select id from s22_chemicals union select id from s22_containers union select id from s22_capas));
    delete from public.forge_notification_events where resource_id in (select id from s22_chemicals union select id from s22_containers union select id from s22_capas);
    delete from public.forge_chemical_activity where chemical_id in (select id from s22_chemicals);
    delete from public.forge_chemical_exposures where id in (select id from s22_exposures);
    delete from public.forge_chemical_inventory_log where chemical_id in (select id from s22_chemicals);
    delete from public.forge_chemical_containers where id in (select id from s22_containers);
    delete from public.forge_chemical_sds where chemical_id in (select id from s22_chemicals);
    delete from public.forge_chemical_components where chemical_id in (select id from s22_chemicals);
    delete from public.forge_chemicals where id in (select id from s22_chemicals);
    delete from public.forge_record_links where target_resource_id in (select id from s22_capas) or source_resource_id in (select id from s22_capas) or source_resource_id in (select id from s22_chemicals);
    delete from public.forge_chemical_notice_log where subject_kind = 'chemical_training' and subject_id = '${fixture.personnelId}';
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id = '${fixture.personnelId}');
    delete from public.forge_notification_events where resource_id = '${fixture.personnelId}';
    delete from public.forge_training_courses where organization_id = '${ORG}' and title like '${TAG} % ${RUN}';
    delete from public.forge_task_activity where task_id in (select id from s22_tasks);
    delete from public.forge_tasks where id in (select id from s22_tasks);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from s22_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from s22_capas);
    delete from public.forge_corrective_actions where id in (select id from s22_capas);
    delete from public.forge_chemical_settings where organization_id = '${ORG}';
    ${fixture.savedSettings ? `insert into public.forge_chemical_settings select * from json_populate_record(null::public.forge_chemical_settings, '${fixture.savedSettings.replace(/'/g, "''")}'::json);` : ''}
    delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and first_name = '${TAG}' and last_name = 'Painter ${RUN}');
    delete from public.forge_personnel where organization_id = '${ORG}' and first_name = '${TAG}' and last_name = 'Painter ${RUN}';
    commit;`)
})

test('request a chemical, add its SDS by link, approve it', async ({ page }) => {
  await login(page)
  await open(page, '/chemicals/new')
  const form = page.locator('[data-chemical-form="new"]')

  await form.locator('input[name="product_name"]').fill(ACETONE)
  await form.locator('input[name="manufacturer"]').fill(`${TAG} Chemical Co`)
  await form.locator('input[name="emergency_phone"]').fill('800-555-0100')
  await form.locator('input[name="hazard_classes"][value="flammable_liquid"]').check()
  await form.locator('input[name="hazard_classes"][value="eye_damage"]').check()
  await form.locator('select[name="flammable_category"]').selectOption('2')
  await form.locator('select[name="signal_word"]').selectOption('danger')

  // The hazard classes suggest the flame and corrosion pictograms.
  await expect(form.locator('[data-pictogram-hint]')).toContainText('GHS02')
  await form.locator('[data-use-suggested]').click()
  await expect(form.locator('input[name="pictograms"][value="flammable"]')).toBeChecked()
  await expect(form.locator('[data-pictogram-hint]')).toHaveCount(0)

  await form.locator('textarea[name="hazard_statements"]').fill('H225 Highly flammable liquid and vapor.\nH319 Causes serious eye irritation.')
  await form.locator('textarea[name="precautionary_statements"]').fill('P210 Keep away from heat, sparks and open flames.')
  await form.locator('input[name="ppe_required"][value="goggles"]').check()
  await form.locator('select[name="nfpa_health"]').selectOption('1')
  await form.locator('select[name="nfpa_flammability"]').selectOption('3')
  await form.locator('select[name="nfpa_instability"]').selectOption('0')
  await form.locator('textarea[name="request_reason"]').fill('Parts cleaning in the paint room')
  // Tier II: the specific gravity gives the density used for volumes.
  await form.locator('input[name="specific_gravity"]').fill('0.79')
  await expect(form.locator('[data-density-used]')).toContainText('6.589 lb/gal')

  await form.locator('[data-add-component]').click()
  await form.getByLabel('Ingredient 1', { exact: true }).fill('Acetone')
  await form.getByLabel('CAS number 1', { exact: true }).fill('67-64-2')
  await expect(form.locator('[data-component-row="1"]')).toContainText('Not a valid CAS number')
  await form.getByLabel('CAS number 1', { exact: true }).fill('67-64-1')
  await expect(form.locator('[data-component-row="1"]')).not.toContainText('Not a valid CAS number')
  await form.locator('input[name="component_min"]').fill('95')
  await form.locator('input[name="component_max"]').fill('100')
  await form.locator('input[name="component_pel"]').fill('1000 ppm TWA')

  await form.locator('[data-chemical-save]').click()
  await page.waitForURL(url => /^\/chemicals\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.acetoneId = new URL(page.url()).pathname.split('/').pop()

  const created = await chemicalRow(fixture.acetoneId)

  expect(created).toMatchObject({ status: 'requested', flammable_category: 2, signal_word: 'danger', request_reason: 'Parts cleaning in the paint room' })
  expect(created.pictograms.sort()).toEqual(['corrosive', 'flammable'])
  expect(created.chemical_number).toMatch(/^CH-\d{4}$/)
  const components = await rest(`forge_chemical_components?chemical_id=eq.${fixture.acetoneId}&select=name,cas_number,osha_pel`)

  expect(components).toEqual([{ name: 'Acetone', cas_number: '67-64-1', osha_pel: '1000 ppm TWA' }])
  await expect(page.locator('[data-sds-missing]')).toBeVisible()

  // Approval is refused without an SDS.
  await page.locator('[data-chemical-action="review"]').click()
  await expect(page.locator('[data-chemical-dialog="review"] [data-review-problem]')).toContainText('Add the safety data sheet')
  await page.locator('[data-chemical-dialog="review"]').getByRole('button', { name: 'Back' }).click()

  // Add the SDS as a link.
  await page.locator('[data-chemical-action="add-sds"]').click()
  const sds = page.locator('[data-chemical-dialog="add-sds"]')

  await sds.locator('input[name="sdsMode"][value="link"]').check()
  await sds.locator('input[name="sdsUrl"]').fill(SDS_URL)
  await sds.locator('input[name="sdsRevision"]').fill(daysFromNow(-60))
  await sds.locator('[data-sds-confirm]').click()
  await expect.poll(async () => (await rest(`forge_chemical_sds?chemical_id=eq.${fixture.acetoneId}&select=url,is_current`)).length, { timeout: 120000 }).toBe(1)
  await open(page, '/chemicals/' + fixture.acetoneId)
  await expect(page.locator('[data-sds-current] [data-sds-open]')).toBeVisible()
  fixture.acetoneSdsId = (await rest(`forge_chemical_sds?chemical_id=eq.${fixture.acetoneId}&select=id`))[0].id

  // Approve.
  await page.locator('[data-chemical-action="review"]').click()
  await page.locator('[data-chemical-dialog="review"] input[name="decision"][value="approve"]').check()
  await page.locator('[data-chemical-dialog="review"] [data-review-confirm]').click()
  await expect.poll(async () => (await chemicalRow(fixture.acetoneId)).status, { timeout: 120000 }).toBe('approved')
  const approved = await chemicalRow(fixture.acetoneId)

  expect(approved.reviewed_by).toBe(fixture.adminId)
  expect(approved.sds_review_due_on).toBeTruthy()
})

test('containers: incompatible storage, the flammable limit, and a count to zero', async ({ page }) => {
  await login(page)

  // Acetone on a shelf in the room.
  await open(page, '/chemicals/inventory/new')
  let form = await fillContainer(page, { chemicalId: fixture.acetoneId, area: ROOM, count: 1, size: 5 })

  await expect(form.locator('[data-storage-warning]')).toHaveCount(0)
  fixture.roomAcetone = await saveContainer(page, form)

  // The oxidizer in the same area: incompatible with the flammable.
  await open(page, '/chemicals/inventory/new')
  form = await fillContainer(page, { chemicalId: fixture.oxidizerId, area: ROOM.toLowerCase(), count: 2, size: 10, unit: 'lb' })
  await expect(form.locator('[data-storage-warning]')).toContainText(`Flammables (${ACETONE}) stored with oxidizers (${OXIDIZER})`)
  fixture.roomOxidizer = await saveContainer(page, form)

  await open(page, '/chemicals/inventory?location=' + LOCATION)
  const area = page.locator(`[data-inventory-area="${ROOM}" i]`)

  await expect(area.locator('[data-area-problem="incompatible"]')).toContainText('Keep them apart.')
  const problems = psql(`select message from public.forge_chemical_storage_problems('${ORG}', '${LOCATION}') where area = lower('${ROOM}');`)

  expect(problems).toContain('stored with oxidizers')

  // 25 x 5 gal of a Category 2 flammable on a shelf: over the 120 gal limit outside a cabinet.
  await open(page, '/chemicals/inventory/new')
  form = await fillContainer(page, { chemicalId: fixture.acetoneId, area: SHOP, count: 25, size: 5 })
  await expect(form.locator('[data-storage-warning-item="flammable_limit"]')).toContainText('125.0 gal of Category 2-4 flammable liquids outside a flammable cabinet or storage room; the limit is 120 gal.')
  // In a flammable cabinet the limit is 60 gal for Category 1-3.
  await form.locator('select[name="storage_type"]').selectOption('flammable_cabinet')
  await expect(form.locator('[data-storage-warning-item="flammable_limit"]')).toContainText('the limit is 60 gal')
  await form.locator('select[name="storage_type"]').selectOption('shelf')
  fixture.shopAcetone = await saveContainer(page, form)
  await open(page, '/chemicals/inventory?location=' + LOCATION)
  await expect(page.locator(`[data-inventory-area="${SHOP}" i] [data-area-problem="flammable_limit"]`)).toContainText('the limit is 120 gal')

  // Count the room's acetone to zero: it is empty and leaves the inventory.
  await page.locator(`[data-count-container="${fixture.roomAcetone}"]`).click()
  const dialog = page.locator('[data-chemical-dialog="count"]')

  await dialog.locator('input[name="count"]').fill('0')
  await dialog.locator('[data-chemical-confirm]').click()
  await expect.poll(async () => (await rest(`forge_chemical_containers?id=eq.${fixture.roomAcetone}&select=status,container_count`))[0], { timeout: 120000 }).toEqual({ status: 'empty', container_count: 0 })
  const log = await rest(`forge_chemical_inventory_log?container_id=eq.${fixture.roomAcetone}&select=action,count_before,count_after&order=created_at`)

  expect(log.map(row => row.action)).toEqual(['added', 'emptied'])
  await open(page, '/chemicals/inventory?location=' + LOCATION)
  await expect(page.locator(`[data-container-id="${fixture.roomAcetone}"]`)).toHaveCount(0)
  await expect(page.locator(`[data-inventory-area="${ROOM}" i] [data-area-problem]`)).toHaveCount(0)

  // The HazCom list and the CSV include the chemical.
  await open(page, '/chemicals/inventory/print?location=' + LOCATION)
  await expect(page.locator(`[data-hazcom-row="${ACETONE}"]`).first()).toContainText('125 gal')
  const csv = await page.request.get(baseURL + '/chemicals/inventory/export?location=' + LOCATION)

  expect(csv.status()).toBe(200)
  expect(await csv.text()).toContain(ACETONE)
})

test('the GHS label print page renders', async ({ page }) => {
  await login(page)
  await open(page, `/chemicals/${fixture.acetoneId}/label`)
  const label = page.locator('[data-ghs-label]').first()

  await expect(label.locator('[data-label-product]')).toHaveText(ACETONE)
  await expect(label.locator('[data-label-signal]')).toHaveText('Danger')
  await expect(label.locator('[data-pictogram="flammable"]')).toBeVisible()
  await expect(label.locator('[data-label-hazards]')).toContainText('H225')
  await expect(label.locator('[data-label-supplier]')).toContainText(`${TAG} Chemical Co`)
  await expect(page.locator('[data-label-missing]')).toHaveCount(0)
  await open(page, `/chemicals/${fixture.acetoneId}/label?size=small`)
  await expect(page.locator('[data-ghs-label="small"]')).toHaveCount(4)
})

test('an exposure sample over the limit and a corrective action from it', async ({ page }) => {
  await login(page)
  await open(page, '/chemicals/exposures?chemical=' + fixture.acetoneId)
  const form = page.locator('[data-exposure-form]')

  await expect(form.locator('select[name="chemical_id"]')).toHaveValue(fixture.acetoneId)
  await form.locator('select[name="component_name"]').selectOption('Acetone')
  await form.locator('select[name="personnel_id"]').selectOption(fixture.personnelId)
  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="duration_minutes"]').fill('480')
  await form.locator('input[name="result"]').fill('1200')
  await form.locator('input[name="limit_value"]').fill('1000')
  await expect(form.locator('[data-exposure-preview] [data-exposure-result]')).toHaveAttribute('data-exposure-result', 'over_limit')
  await form.locator('[data-exposure-save]').click()
  await expect.poll(async () => (await rest(`forge_chemical_exposures?chemical_id=eq.${fixture.acetoneId}&select=id`)).length, { timeout: 120000 }).toBe(1)
  const [exposure] = await rest(`forge_chemical_exposures?chemical_id=eq.${fixture.acetoneId}&select=id,over_limit,action_level,personnel_id,component_name`)

  expect(exposure).toMatchObject({ over_limit: true, action_level: true, personnel_id: fixture.personnelId, component_name: 'Acetone' })
  fixture.exposureId = exposure.id

  await open(page, '/chemicals/exposures?result=over_limit')
  await expect(page.locator(`[data-exposure-row="${exposure.id}"] [data-exposure-result]`)).toHaveAttribute('data-exposure-result', 'over_limit')
  await page.locator(`[data-exposure-row="${exposure.id}"] [data-open-capa="${exposure.id}"]`).click()
  const capa = page.locator('[data-capa-dialog]')

  await capa.locator('input[name="capaDue"]').fill(daysFromNow(14))
  await capa.locator('[data-capa-confirm]').click()
  await expect.poll(async () => (await rest(`forge_chemical_exposures?id=eq.${exposure.id}&select=capa_id`))[0].capa_id, { timeout: 120000 }).toBeTruthy()
  const [linked] = await rest(`forge_chemical_exposures?id=eq.${exposure.id}&select=capa_id`)
  const [action] = await rest(`forge_corrective_actions?id=eq.${linked.capa_id}&select=source_type,source_id,location_id`)

  expect(action).toMatchObject({ source_type: 'chemical_exposure', source_id: exposure.id, location_id: LOCATION })
  await open(page, '/chemicals/exposures')
  await expect(page.locator(`[data-exposure-row="${exposure.id}"] [data-exposure-capa]`)).toBeVisible()
})

test('a location QR shows the safety data sheets to an anonymous visitor', async ({ browser }) => {
  const token = crypto.randomBytes(24).toString('hex')

  ;[fixture.qr] = await rest('forge_qr_codes', {
    method: 'POST',
    body: {
      organization_id: ORG,
      qr_number: `QR-S22-${RUN}`,
      token,
      name: `${TAG} location ${RUN}`,
      target_type: 'location',
      target_id: LOCATION,
      default_action: 'scan_menu',
      access_mode: 'signed_in',
      action_config: { reportIssue: true, markOutOfService: false, returnToService: false, employeeReturnToService: false, history: false }
    }
  })
  const context = await browser.newContext()
  const page = await context.newPage()

  await open(page, '/scan/' + token)
  const tile = page.getByTestId('scan-action-chemical_sds')

  await expect(tile).toBeVisible()
  await expect(tile).not.toHaveAttribute('data-locked', /.+/)
  await tile.click()
  await page.waitForURL(url => url.pathname === `/scan/${token}/sds`, { timeout: 240000 })
  const entry = page.locator(`[data-scan-sds="${ACETONE}"]`)

  await expect(entry).toBeVisible()
  await expect(entry.locator('[data-signal-word="danger"]')).toBeVisible()
  await expect(entry.locator('[data-pictogram="flammable"]')).toBeVisible()
  // Only the SDS index: no areas, quantities or approval details.
  await expect(page.getByText(SHOP)).toHaveCount(0)
  await expect(page.getByText('125')).toHaveCount(0)

  const href = await entry.locator('[data-scan-sds-open]').getAttribute('href')

  expect(href).toBe(`/scan/${token}/sds/${fixture.acetoneSdsId}`)
  const response = await page.request.get(baseURL + href, { maxRedirects: 0 })

  expect([302, 307]).toContain(response.status())
  expect(response.headers().location).toBe(SDS_URL)
  // A sheet not listed for this location does not open.
  const other = await page.request.get(baseURL + `/scan/${token}/sds/${crypto.randomUUID()}`, { maxRedirects: 0 })

  expect(other.status()).toBe(404)
  await context.close()
})

test('the QR scan log shows the safety data sheet views', async ({ page }) => {
  const scans = await rest(`forge_qr_scans?qr_code_id=eq.${fixture.qr.id}&select=action,result,record_type,record_id,personnel_id,metadata&order=id`)
  // A reload (the dev server recompiling mid-visit) logs the list again; one view per visit is right, so repeats of
  // the same view collapse here.
  const sdsScans = scans
    .filter(row => row.action === 'view_sds' || row.action === 'open_sds')
    .filter((row, index, rows) => !(row.action === 'view_sds' && index > 0 && rows[index - 1].action === 'view_sds'))

  expect(sdsScans.map(row => [row.action, row.result, row.record_type])).toEqual([
    ['view_sds', 'ok', 'location'],
    ['open_sds', 'ok', 'chemical'],
    ['open_sds', 'denied', null]
  ])
  expect(sdsScans[1].record_id).toBe(fixture.acetoneId)
  expect(sdsScans[1].metadata).toMatchObject({ viewer: 'anonymous', sds_id: fixture.acetoneSdsId })

  await login(page)
  await open(page, '/qr/' + fixture.qr.id)
  await expect(page.getByRole('cell', { name: 'Viewed safety data sheets' }).first()).toBeVisible()
  const opened = page.getByRole('row').filter({ hasText: 'Opened a safety data sheet' })

  await expect(opened.filter({ hasText: 'OK' }).getByRole('link', { name: 'Chemical' })).toHaveAttribute('href', '/chemicals/' + fixture.acetoneId)
  await expect(opened.filter({ hasText: 'Denied' })).toHaveCount(1)
})

test('Tier II report and training gaps', async ({ page }) => {
  await login(page)
  await open(page, `/chemicals/reports/tier2?location=${LOCATION}&year=${fixture.year}`)
  // Ammonia is an EHS by its CAS number: 600 lb is over its 500 lb threshold. Acetone (non-EHS, 125 gal x 6.589 lb/gal) is not over 10,000 lb.
  const ammonia = page.locator(`[data-tier2-row="${AMMONIA}"]`)

  await expect(ammonia).toHaveAttribute('data-tier2-over', 'yes')
  await expect(ammonia.locator('[data-tier2-ehs]')).toContainText('7664-41-7')
  await expect(ammonia.locator('[data-tier2-max]')).toContainText('600 lb')
  await expect(ammonia.locator('[data-tier2-max-code="03"]')).toBeVisible()
  await expect(ammonia.locator('[data-tier2-threshold]')).toHaveAttribute('data-tier2-threshold', '500')
  await expect(ammonia).toContainText('Gas under pressure (compressed gas)')
  await expect(ammonia).toContainText('Acute toxicity (any route of exposure)')
  await expect(ammonia).toContainText(`${TANK}: Gas cylinder cage`)
  await expect(page.locator(`[data-tier2-row="${ACETONE}"]`)).toHaveCount(0)
  await open(page, `/chemicals/reports/tier2?location=${LOCATION}&year=${fixture.year}&all=1`)
  const acetone = page.locator(`[data-tier2-row="${ACETONE}"]`)

  await expect(acetone).toHaveAttribute('data-tier2-over', 'no')
  await expect(acetone.locator('[data-tier2-max]')).toContainText('824 lb')
  const csv = await page.request.get(baseURL + `/chemicals/reports/tier2/export?location=${LOCATION}&year=${fixture.year}`)

  expect(csv.status()).toBe(200)
  const text = await csv.text()

  expect(text).toContain(AMMONIA)
  expect(text).not.toContain(ACETONE)
  await open(page, `/chemicals/reports/tier2/print?location=${LOCATION}&year=${fixture.year}`)
  await expect(page.locator(`[data-tier2-printout] [data-tier2-row="${AMMONIA}"]`)).toBeVisible()

  // The painter works where ammonia is in use without the required course.
  const person = `${TAG} Painter ${RUN}`

  await open(page, '/chemicals/' + fixture.ammoniaId)
  await expect(page.locator('[data-required-training]')).toHaveText(COURSE)
  await expect(page.locator(`[data-training-gaps] [data-training-gap="${person}"]`)).toContainText(`has no ${COURSE}`)
  await expect(page.locator('[data-standing-problems]')).toContainText(new RegExp(`at .+ lacks? ${COURSE}\\.`))
  await expect(page.locator('[data-chemical-ehs="yes"]')).toContainText('Ammonia, CAS 7664-41-7')
  await open(page, '/chemicals/inventory?location=' + LOCATION)
  await expect(page.locator(`[data-inventory-training-gaps] [data-training-gap="${person}"][data-training-course="${COURSE}"]`)).toContainText(`required for ${AMMONIA}`)
})

test('company settings save', async ({ page }) => {
  await login(page)
  await open(page, '/chemicals/settings')
  const form = page.locator('[data-chemical-settings-form]')

  await form.locator('input[name="sds_review_months"]').fill('24')
  await form.locator('input[name="inventory_count_days"]').fill('180')
  await form.locator('input[name="block_storage_problems"]').check()
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect
    .poll(async () => (await rest(`forge_chemical_settings?organization_id=eq.${ORG}&select=sds_review_months,inventory_count_days,block_storage_problems`))[0] || null, { timeout: 120000 })
    .toEqual({ sds_review_months: 24, inventory_count_days: 180, block_storage_problems: true })

  // With blocking on, the database refuses a container that adds a storage problem.
  let refused = ''

  try {
    psql(`select public.forge_chemical_container_save('${ORG}', '${fixture.adminId}', null, '{"chemical_id": "${fixture.oxidizerId}", "location_id": "${LOCATION}", "area": "${SHOP}", "container_count": 1, "size": 1, "unit": "lb"}'::jsonb);`)
  } catch (error) {
    refused = String(error.stderr || error.message)
  }
  expect(refused).toContain('stored with oxidizers')
})

test('a view-only employee sees no manage actions', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/chemicals/' + fixture.acetoneId)
  await expect(page.locator('[data-chemical-page]')).toBeVisible()
  await expect(page.locator('[data-sds-current] [data-sds-open]')).toBeVisible()
  for (const selector of ['[data-chemical-action="review"]', '[data-edit-chemical]', '[data-chemical-action="discontinue"]', '[data-add-container]', '[data-chemical-action="add-sds"]', '[data-chemical-action="confirm-sds"]', '[data-chemical-exposures]']) {
    await expect(page.locator(selector)).toHaveCount(0)
  }
  await expect(page.locator('[data-chemical-tab="settings"]')).toHaveCount(0)
  await expect(page.locator('[data-chemical-tab="exposures"]')).toHaveCount(0)

  // Training gaps name people: not for a view-only employee.
  await open(page, '/chemicals/' + fixture.ammoniaId)
  await expect(page.locator('[data-required-training]')).toBeVisible()
  await expect(page.locator('[data-training-gaps]')).toHaveCount(0)

  await open(page, '/chemicals/inventory')
  await expect(page.locator('[data-inventory-training-gaps]')).toHaveCount(0)
  await expect(page.locator('[data-new-container]')).toHaveCount(0)
  await expect(page.locator('[data-chemical-action="count"]')).toHaveCount(0)
  await expect(page.locator('[data-chemical-action="dispose"]')).toHaveCount(0)

  await open(page, '/chemicals/settings')
  expect(new URL(page.url()).pathname).toBe('/chemicals')
  await open(page, '/chemicals/exposures')
  expect(new URL(page.url()).pathname).toBe('/chemicals')
})
