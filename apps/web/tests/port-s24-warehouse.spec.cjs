/**
 * Port slice 24 browser checks: Warehouse Safety.
 *
 * - A zone with two-way traffic in a too-narrow aisle and storage too close to the sprinklers: the problems show while
 *   typing and on the zone list.
 * - A rack set up in that zone (the missing load plaque shows while typing), its load check, and its QR code.
 * - An internal inspection with a failed item and red damage puts the rack out of service; offloading, then signing
 *   off the repair, puts it back in service.
 * - Anonymous damage report from the rack QR: the visitor identifies by employee number, the report is recorded as
 *   via QR under their name, the rack is restricted and the scan is logged; "Inspect this rack" is not offered.
 * - An unsafe dock check (no restraint) at a new dock door, a corrective action opened from it, and the trailer released.
 * - Company settings save; the walkthrough templates are listed.
 * - A view-only employee sees the rack and can report damage but can't inspect, offload, repair, edit or open settings.
 *
 * Everything is tagged "PW-S24 ... <run>"; clean-up removes only this run's records (runs may overlap).
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s24-warehouse.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S24'
const RUN = Date.now().toString().slice(-6)
const ZONE = `${TAG} Aisles ${RUN}`
const RACK = `${TAG} Row A ${RUN}`
const DOOR = `${TAG} D${RUN}`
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

const identify = async (page, number) => {
  await expect(async () => {
    await page.getByLabel('Enter your employee number').fill(number)
    await expect(page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' })).toBeEnabled({ timeout: 1000 })
  }).toPass({ timeout: 120000 })
  await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/scan/')),
    page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  ])
}

const rackRow = async () => (await rest(`forge_warehouse_racks?id=eq.${fixture.rackId}&select=*`))[0]

/** A NoteAction button: open its dialog, fill the note, confirm and wait for the dialog to close. */
const noteAction = async (page, scope, name, note) => {
  await scope.locator(`[data-warehouse-action="${name}"]`).click()
  const dialog = page.locator(`[data-warehouse-dialog="${name}"]`)

  await expect(dialog).toBeVisible()
  if (note) await dialog.locator('textarea[name="note"]').fill(note)
  await dialog.locator(`[data-warehouse-confirm="${name}"]`).click()
  await expect(dialog).toHaveCount(0, { timeout: 120000 })
}

test.beforeAll(async () => {
  fixture.savedSettings = psql(`select row_to_json(s) from public.forge_warehouse_settings s where organization_id = '${ORG}';`).trim()
  fixture.employeeNumber = `${TAG}-${RUN}`
  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: TAG, last_name: `Picker ${RUN}`, employee_number: fixture.employeeNumber, location_id: LOCATION, employment_status: 'active' }
  })

  fixture.personnelId = person.id
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s24_racks on commit drop as select id from public.forge_warehouse_racks where organization_id = '${ORG}' and label = '${RACK}';
    create temp table s24_docks on commit drop as select id from public.forge_warehouse_docks where organization_id = '${ORG}' and door_number = '${DOOR}';
    create temp table s24_zones on commit drop as select id from public.forge_warehouse_zones where organization_id = '${ORG}' and name = '${ZONE}';
    create temp table s24_damage on commit drop as select id from public.forge_warehouse_rack_damage where rack_id in (select id from s24_racks);
    create temp table s24_checks on commit drop as select id from public.forge_warehouse_dock_checks where dock_id in (select id from s24_docks);
    create temp table s24_capas on commit drop as select id from public.forge_corrective_actions where organization_id = '${ORG}' and (
      (source_type = 'warehouse_rack_damage' and source_id in (select id::text from s24_damage))
      or (source_type = 'warehouse_dock_check' and source_id in (select id::text from s24_checks)));
    create temp table s24_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and target_id in (select id from s24_racks union all select id from s24_docks);
    delete from public.forge_qr_scans where qr_code_id in (select id from s24_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from s24_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from s24_qrs);
    delete from public.forge_qr_codes where id in (select id from s24_qrs);
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id in (select id from s24_capas));
    delete from public.forge_notification_events where resource_id in (select id from s24_capas);
    delete from public.forge_record_links where target_resource_id in (select id from s24_capas) or source_resource_id in (select id from s24_racks);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from s24_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from s24_capas);
    delete from public.forge_corrective_actions where id in (select id from s24_capas);
    delete from public.forge_warehouse_notice_log where subject_id in (select id from s24_racks union all select id from s24_damage union all select id from s24_checks);
    delete from public.forge_warehouse_activity where rack_id in (select id from s24_racks)
      or subject_id in (select id from s24_racks union all select id from s24_docks union all select id from s24_zones union all select id from s24_damage union all select id from s24_checks);
    delete from public.forge_warehouse_rack_damage where id in (select id from s24_damage);
    delete from public.forge_warehouse_rack_inspections where rack_id in (select id from s24_racks);
    delete from public.forge_warehouse_dock_checks where id in (select id from s24_checks);
    delete from public.forge_warehouse_racks where id in (select id from s24_racks);
    delete from public.forge_warehouse_docks where id in (select id from s24_docks);
    delete from public.forge_warehouse_zones where id in (select id from s24_zones);
    delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and employee_number = '${fixture.employeeNumber}');
    delete from public.forge_personnel where organization_id = '${ORG}' and employee_number = '${fixture.employeeNumber}';
    delete from public.forge_warehouse_settings where organization_id = '${ORG}';
    ${fixture.savedSettings ? `insert into public.forge_warehouse_settings select * from json_populate_record(null::public.forge_warehouse_settings, '${fixture.savedSettings.replace(/'/g, "''")}'::json);` : ''}
    commit;`)
})

test('a zone with layout problems', async ({ page }) => {
  await login(page)
  await open(page, '/warehouse/zones/new?location=' + LOCATION)
  const form = page.locator('[data-zone-form="new"]')

  await expect(form.locator('select[name="location_id"]')).toHaveValue(LOCATION)
  await form.locator('input[name="name"]').fill(ZONE)
  await form.locator('input[name="max_stack_height_in"]').fill('290')
  await form.locator('input[name="sprinkler_deflector_in"]').fill('300')
  await form.locator('select[name="traffic"]').selectOption('two_way')
  await form.locator('input[name="aisle_width_in"]').fill('100')
  await form.locator('input[name="widest_vehicle_in"]').fill('48')
  await form.locator('select[name="pedestrian_separation"]').selectOption('marked')
  await form.locator('input[name="speed_limit_mph"]').fill('5')
  await form.locator('input[name="mirrors_at_intersections"]').check()
  await expect(form.locator('[data-aisle-needed]')).toHaveAttribute('data-aisle-needed', '132')
  await expect(form.locator('[data-zone-problem]')).toHaveCount(2)
  await expect(form.locator('[data-zone-problem="aisle_width"]')).toBeVisible()
  await expect(form.locator('[data-zone-problem="sprinkler_clearance"]')).toBeVisible()
  await form.locator('[data-zone-save]').click()
  await page.waitForURL(url => url.pathname === '/warehouse/zones', { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  const row = page.locator(`[data-zone-row="${ZONE}"]`)

  await expect(row).toHaveAttribute('data-zone-problems', '2')
  await expect(row.locator('[data-zone-db-problem="aisle_width"]')).toContainText('needs 132 in')
  await expect(row.locator('[data-zone-db-problem="sprinkler_clearance"]')).toContainText('leaves 10 in below the sprinklers')
  fixture.zoneId = (await rest(`forge_warehouse_zones?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(ZONE)}&select=id`))[0].id
})

test('a rack set up with its load check and QR code', async ({ page }) => {
  await login(page)
  await open(page, '/warehouse/racks/new')
  const form = page.locator('[data-rack-form="new"]')

  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('select[name="zone_id"]').selectOption(fixture.zoneId)
  await form.locator('input[name="label"]').fill(RACK)
  await form.locator('input[name="bays"]').fill('10')
  await form.locator('input[name="levels"]').fill('4')
  await form.locator('input[name="beam_capacity_lb"]').fill('4000')
  await form.locator('input[name="bay_capacity_lb"]').fill('16000')
  await form.locator('input[name="top_of_storage_in"]').fill('280')
  await expect(form.locator('[data-rack-problem]').filter({ hasText: 'plaque' })).toHaveCount(1)
  await form.locator('input[name="load_plaque_posted"]').check()
  await expect(form.locator('[data-rack-problem]').filter({ hasText: 'plaque' })).toHaveCount(0)
  await form.locator('[data-rack-save]').click()
  await page.waitForURL(url => /^\/warehouse\/racks\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  fixture.rackId = new URL(page.url()).pathname.split('/').pop()

  const rack = await rackRow()

  expect(rack).toMatchObject({ label: RACK, zone_id: fixture.zoneId, status: 'in_service', load_plaque_posted: true, anchored: true })
  expect(Number(rack.beam_capacity_lb)).toBe(4000)
  await expect(page.locator('[data-rack-heading]')).toHaveAttribute('data-rack-heading', rack.rack_number)
  await expect(page.locator('[data-rack-status]').first()).toHaveAttribute('data-rack-status', 'in_service')

  const loadCheck = page.locator('[data-load-check]')

  await loadCheck.locator('input[name="levelLoad"]').fill('4500')
  await expect(loadCheck.locator('[data-load-verdict]')).toHaveAttribute('data-load-verdict', 'no')
  await loadCheck.locator('input[name="levelLoad"]').fill('3500')
  await expect(loadCheck.locator('[data-load-verdict]')).toHaveAttribute('data-load-verdict', 'yes')

  // The rack's QR code, made from its page (employees by number may report damage).
  await page.locator('[data-create-qr="warehouse_rack"] select[name="accessMode"]').selectOption('employee_number')
  await page.locator('[data-create-qr="warehouse_rack"] [data-create-qr-submit]').click()
  await expect(page.locator('[data-warehouse-qr-code]')).toHaveCount(1, { timeout: 120000 })
  const [qr] = await rest(`forge_qr_codes?organization_id=eq.${ORG}&target_type=eq.warehouse_rack&target_id=eq.${fixture.rackId}&select=id,token,access_mode,qr_number`)

  expect(qr.access_mode).toBe('employee_number')
  await expect(page.locator(`[data-warehouse-qr-code="${qr.qr_number}"]`)).toBeVisible()
  fixture.qr = qr
})

test('an inspection with red damage, offload, repair and back in service', async ({ page }) => {
  await login(page)
  await open(page, `/warehouse/racks/${fixture.rackId}`)
  await page.locator('[data-rack-inspect]').click()
  await page.waitForURL(url => url.pathname === `/warehouse/racks/${fixture.rackId}/inspect`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const form = page.locator('[data-rack-inspection-form]')

  await form.locator('select[name="kind"]').selectOption('internal')
  await form.locator('[data-all-yes]').click()
  await form.locator('input[name="check_plumb"][value="no"]').check()
  await expect(form.locator('[data-failed-items]')).toHaveAttribute('data-failed-items', '1')
  await form.locator('[data-add-damage]').click()
  const row = form.locator('[data-damage-row="0"]')

  await row.locator('input[name="damage_0_bay"]').fill('3')
  await row.locator('input[name="damage_0_level"]').fill('1')
  await row.locator('select[name="damage_0_component"]').selectOption('upright')
  await row.locator('select[name="damage_0_measurement_kind"]').selectOption('upright_front')
  await row.locator('input[name="damage_0_measurement_mm"]').fill('12')
  await row.locator('[name="damage_0_description"]').fill('Front of the upright bent by a forklift')
  await expect(form.locator('[data-inspection-outcome]')).toHaveAttribute('data-inspection-outcome', 'red')
  await form.locator('[data-inspection-save]').click()
  await page.waitForURL(url => url.pathname === `/warehouse/racks/${fixture.rackId}`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  expect((await rackRow()).status).toBe('out_of_service')
  await expect(page.locator('[data-rack-oos]')).toBeVisible()
  await expect(page.locator('[data-load-check] [data-load-verdict]')).toHaveCount(0)
  await page.locator('[data-load-check] input[name="levelLoad"]').fill('100')
  await expect(page.locator('[data-load-check] [data-load-verdict]')).toHaveAttribute('data-load-verdict', 'blocked')

  const [damage] = await rest(`forge_warehouse_rack_damage?rack_id=eq.${fixture.rackId}&select=id,severity,status,reported_via,repair_due_on,inspection_id`)

  expect(damage).toMatchObject({ severity: 'red', status: 'open', reported_via: 'inspection' })
  expect(damage.inspection_id).toBeTruthy()
  fixture.redId = damage.id
  const item = page.locator(`#damage-${damage.id}`)

  await expect(item).toHaveAttribute('data-damage-item', 'red')
  // Red damage is offloaded before it can be repaired.
  await expect(item.locator('[data-warehouse-action="repair"]')).toHaveCount(0)
  await noteAction(page, item, 'offload', 'Bays 3 and 4 unloaded and taped off')
  await expect(item.locator('[data-damage-next]')).toContainText('Waiting for repair', { timeout: 120000 })
  await noteAction(page, item, 'repair', 'Upright replaced by the rack vendor')
  await expect.poll(async () => (await rackRow()).status, { timeout: 120000 }).toBe('in_service')
  await expect(item).toHaveAttribute('data-damage-status', 'repaired', { timeout: 120000 })
  const [after] = await rest(`forge_warehouse_rack_damage?id=eq.${damage.id}&select=status,offload_note,repair_note,offloaded_at,repaired_at`)

  expect(after).toMatchObject({ status: 'repaired', offload_note: 'Bays 3 and 4 unloaded and taped off', repair_note: 'Upright replaced by the rack vendor' })
  expect((await rackRow()).last_internal_on).toBeTruthy()
  await expect(page.locator('[data-inspection-row="internal"]')).toHaveCount(1)
})

test('anonymous damage report from the rack QR', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const token = fixture.qr.token

  await open(page, '/scan/' + token)
  await expect(page.getByTestId('scan-action-warehouse_rack_damage')).toHaveAttribute('data-locked', 'identify')
  // Inspecting needs a signed-in inspector: shown locked behind sign-in, not unlockable by an employee number.
  await expect(page.getByTestId('scan-action-warehouse_rack_inspect')).toHaveAttribute('data-locked', 'sign_in')

  await open(page, `/scan/${token}/warehouse/damage`)
  expect(new URL(page.url()).searchParams.get('next')).toBe('warehouse-damage')
  await identify(page, fixture.employeeNumber)
  await page.waitForURL(url => url.pathname === `/scan/${token}/warehouse/damage`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const form = page.locator('[data-report-damage-form]')

  await form.locator('select[name="damage_0_component"]').selectOption('beam')
  await form.locator('select[name="damage_0_severity"]').selectOption('amber')
  await form.locator('[name="damage_0_description"]').fill('Beam lip dented at level 2')
  await form.locator('[data-report-damage-save]').click()
  await page.waitForURL(url => url.pathname === `/scan/${token}`, { timeout: 240000 })

  const rows = await rest(`forge_warehouse_rack_damage?rack_id=eq.${fixture.rackId}&reported_via=eq.qr&select=id,severity,status,reporter_name,reported_by_user_id,repair_due_on`)

  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ severity: 'amber', status: 'open', reported_by_user_id: null })
  expect(rows[0].reporter_name).toContain(`Picker ${RUN}`)
  expect(rows[0].repair_due_on).toBeTruthy()
  fixture.amberId = rows[0].id
  expect((await rackRow()).status).toBe('restricted')
  const scans = await rest(`forge_qr_scans?qr_code_id=eq.${fixture.qr.id}&action=eq.report_issue&select=result,record_type,record_id,personnel_id`)

  expect(scans.filter(scan => scan.result === 'ok')).toEqual([{ result: 'ok', record_type: 'warehouse_rack', record_id: fixture.rackId, personnel_id: fixture.personnelId }])
  await context.close()
})

test('an unsafe dock check, a corrective action and the trailer released', async ({ page }) => {
  await login(page)
  await open(page, '/warehouse/docks/new')
  const form = page.locator('[data-dock-form="new"]')

  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="door_number"]').fill(DOOR)
  await form.locator('select[name="leveler_type"]').selectOption('hydraulic')
  await form.locator('input[name="plate_capacity_lb"]').fill('20000')
  await form.locator('select[name="restraint"]').selectOption('vehicle_restraint')
  await form.locator('[data-dock-save]').click()
  await page.waitForURL(url => /^\/warehouse\/docks\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  fixture.dockId = new URL(page.url()).pathname.split('/').pop()

  await page.locator('[data-dock-check-start]').click()
  await page.waitForURL(url => url.pathname === `/warehouse/docks/${fixture.dockId}/check`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const check = page.locator('[data-dock-check-form]')

  await check.locator('select[name="operation"]').selectOption('unloading')
  await check.locator('input[name="trailer_number"]').fill(`TR-${RUN}`)
  await check.locator('input[name="heaviest_load_lb"]').fill('9000')
  for (const key of ['trailer_floor', 'plate_secured', 'leveler_ok', 'lights', 'area_clear']) await check.locator(`input[name="dock_${key}"][value="yes"]`).check()
  await check.locator('input[name="dock_restraint"][value="no"]').check()
  await expect(check.locator('[data-dock-live-result]')).toHaveAttribute('data-dock-live-result', 'unsafe')
  await check.locator('[data-dock-check-save]').click()
  await page.waitForURL(url => url.pathname === `/warehouse/docks/${fixture.dockId}`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  const [row] = await rest(`forge_warehouse_dock_checks?dock_id=eq.${fixture.dockId}&select=id,check_number,result,problems,released_at,capa_id`)

  expect(row).toMatchObject({ result: 'unsafe', problems: ["The vehicle restraint isn't engaged."], released_at: null, capa_id: null })
  const waiting = page.locator('[data-dock-waiting-card]').locator(`[data-dock-check="${row.check_number}"]`)

  await expect(waiting).toHaveAttribute('data-dock-check-result', 'unsafe')

  await waiting.locator(`[data-open-capa="${row.id}"]`).click()
  const dialog = page.locator('[data-capa-dialog]')

  await expect(dialog.locator('input[name="capaTitle"]')).toHaveValue(new RegExp(`door ${DOOR}`))
  await dialog.locator('input[name="capaDue"]').fill(new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10))
  await dialog.locator('[data-capa-submit]').click()
  await expect(dialog).toHaveCount(0, { timeout: 120000 })
  await expect.poll(async () => (await rest(`forge_warehouse_dock_checks?id=eq.${row.id}&select=capa_id`))[0].capa_id, { timeout: 120000 }).toBeTruthy()
  const [linked] = await rest(`forge_warehouse_dock_checks?id=eq.${row.id}&select=capa_id`)
  const [capa] = await rest(`forge_corrective_actions?id=eq.${linked.capa_id}&select=action_number,source_type,source_id`)

  expect(capa).toMatchObject({ source_type: 'warehouse_dock_check', source_id: row.id })
  await expect(page.locator(`[data-dock-capa="${capa.action_number}"]`)).toBeVisible({ timeout: 120000 })

  page.once('dialog', prompt => prompt.accept())
  await page.locator(`[data-release-trailer="${row.id}"]`).click()
  await expect.poll(async () => (await rest(`forge_warehouse_dock_checks?id=eq.${row.id}&select=released_at`))[0].released_at, { timeout: 120000 }).toBeTruthy()
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[data-dock-waiting-card]').locator('[data-dock-check]')).toHaveCount(0)
})

test('company settings save and the walkthrough templates are listed', async ({ page }) => {
  await login(page)
  await open(page, '/warehouse/settings')
  const form = page.locator('[data-warehouse-settings]')

  await form.locator('input[name="amber_repair_days"]').fill('21')
  await form.locator('input[name="reminder_days"]').fill('10')
  await form.locator('[data-settings-save]').click()
  await expect
    .poll(async () => (await rest(`forge_warehouse_settings?organization_id=eq.${ORG}&select=amber_repair_days,reminder_days`))[0] || null, { timeout: 120000 })
    .toEqual({ amber_repair_days: 21, reminder_days: 10 })
  await expect(page.locator('[data-warehouse-template="warehouse_housekeeping"]')).toBeVisible()
  await expect(page.locator('[data-warehouse-template="warehouse_traffic"]')).toBeVisible()
})

test('a view-only employee sees the rack but cannot inspect or manage it', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, `/warehouse/racks/${fixture.rackId}`)
  await expect(page.locator('[data-rack-heading]')).toBeVisible()
  await expect(page.locator(`#damage-${fixture.amberId}`)).toBeVisible()
  await expect(page.locator('[data-rack-report]')).toBeVisible()
  for (const selector of ['[data-rack-inspect]', '[data-rack-edit]', '[data-warehouse-action]', '[data-open-capa]', '[data-create-qr]']) {
    await expect(page.locator(selector)).toHaveCount(0)
  }

  const inspect = await page.request.get(baseURL + `/warehouse/racks/${fixture.rackId}/inspect`)

  expect(inspect.status()).toBe(404)
  await open(page, '/warehouse/settings')
  expect(new URL(page.url()).pathname).toBe('/warehouse')
  await open(page, '/warehouse/racks')
  await expect(page.locator('[data-new-rack]')).toHaveCount(0)
  await open(page, '/warehouse/docks/' + fixture.dockId)
  await expect(page.locator('[data-dock-check-start]')).toHaveCount(0)
  await expect(page.locator('[data-dock-edit]')).toHaveCount(0)
})
