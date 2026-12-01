/**
 * Port slice 24c / 24d browser checks: the Warehouse Safety pages without a browser test until now, collisions, and
 * rack and dock imports.
 *
 * - In-app damage report with a photo upload, the cause (forklift impact) and the forklift: the photo is stored under
 *   the rack's folder and opens from the rack page; the cause and forklift show on the rack page and the damage shows on
 *   the forklift's page.
 * - The printable inspection record of an inspection with red damage.
 * - The rack CSV export downloads with the rack, its status and its standing.
 * - From QR codes: "Inspect this rack" and "Dock check" record an inspection and a dock check and log the scans; the QR
 *   damage form asks for the cause but offers no forklift list.
 * - The dashboard's "Racks out of service" and "Rack damage past its repair date" match the database.
 * - Collision analytics: the overview links to it; repeat impacts, by forklift, by zone and by cause count this run's damage.
 * - A rack import and a dock import through the Import Center (CSV upload, mapping, preview, run, rollback): a rack
 *   created in the zone from export-style columns, a row with a bad capacity refused, a dock door created and another
 *   updated (duplicate mode update), then the rollback removes the created records and restores the updated one.
 *
 * Everything is tagged "PW-S24c ... <run>"; clean-up removes only this run's records (runs may overlap).
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s24c-warehouse.spec.cjs --reporter=line --workers=1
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

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const TAG = 'PW-S24c'
const RUN = Date.now().toString().slice(-6)
const ZONE = `${TAG} Zone ${RUN}`
const RACK = `${TAG} Row A ${RUN}`
const RACK_IMPORTED = `${TAG} Row B ${RUN}`
const DOOR = `${TAG} D${RUN}`
const DOOR_UPDATED = `${TAG} E${RUN}`
const DOOR_IMPORTED = `${TAG} F${RUN}`
const FORKLIFT = `${TAG} FL ${RUN}`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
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

const rpc = (name, args) => rest('rpc/' + name, { method: 'POST', body: args })
const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }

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
const uploadCsv = async (page, type, label, rows) => {
  await open(page, '/imports/new')
  const form = page.locator('[data-import-upload]')

  await form.locator('select[name="type"]').selectOption(type)
  await form.locator('input[name="file"]').setInputFiles({ name: `${TAG}-${label}-${RUN}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv(rows)) })
  await form.locator('[data-import-upload-submit]').click()
  await page.waitForURL(url => /^\/imports\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  return new URL(page.url()).pathname.split('/').pop()
}

const checkFile = async page => {
  await page.locator('[data-import-validate]').click()
  await expect(page.locator('[data-import-step="preview"]')).toBeVisible({ timeout: 240000 })
}

const runIt = async page => {
  await page.locator('[data-import-run]').click()
  await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })
}

const rollBack = async page => {
  const rollback = page.locator('[data-import-rollback]')

  await rollback.locator('textarea[name="rollback_reason"]').fill('Test import')
  await rollback.locator('[data-import-rollback-start]').click()
  await expect(page.locator('[data-import-status="rolled_back"]')).toBeVisible({ timeout: 300000 })
}

const rack = async () => (await rest(`forge_warehouse_racks?id=eq.${fixture.rackId}&select=*`))[0]
const damageOf = rackId => rest(`forge_warehouse_rack_damage?rack_id=eq.${rackId}&select=*&order=created_at`)

const ALL_YES = { plaque: 'yes', plumb: 'yes', beams: 'yes', locks: 'yes', anchors: 'yes', braces: 'yes', decking: 'yes', loads: 'yes', flue: 'yes', protection: 'yes' }

/** A QR code on a rack or dock door (signed-in members, the scan menu). */
const makeQr = (type, targetId, suffix) =>
  psql(
    `insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action, access_mode, created_by)
     values ('${ORG}', '${TAG}-${RUN}-${suffix}', '${TAG} ${RUN} ${suffix}', '${type}', '${targetId}', 'scan_menu', 'signed_in', '${ADMIN}') returning token;`
  )
    .trim()
    .split(/\s+/)[0]

test.beforeAll(async () => {
  fixture.location = (await rest(`locations?id=eq.${LOCATION}&select=name,code`))[0]
  fixture.zoneId = await rpc('forge_warehouse_zone_save', { ...actor, p_zone_id: null, p_data: { location_id: LOCATION, name: ZONE } })
  fixture.rackId = await rpc('forge_warehouse_rack_save', {
    ...actor,
    p_rack_id: null,
    p_data: { location_id: LOCATION, zone_id: fixture.zoneId, label: RACK, beam_capacity_lb: 4000, bay_capacity_lb: 16000, load_plaque_posted: true, anchored: true }
  })
  fixture.rackNumber = (await rack()).rack_number
  fixture.dockId = await rpc('forge_warehouse_dock_save', { ...actor, p_dock_id: null, p_data: { location_id: LOCATION, door_number: DOOR, leveler_type: 'none', restraint: 'wheel_chocks' } })
  fixture.dockUpdatedId = await rpc('forge_warehouse_dock_save', {
    ...actor,
    p_dock_id: null,
    p_data: { location_id: LOCATION, door_number: DOOR_UPDATED, leveler_type: 'hydraulic', plate_capacity_lb: 20000, restraint: 'vehicle_restraint' }
  })
  fixture.forkliftId = await rpc('forge_forklift_create', { ...actor, p_data: { name: FORKLIFT, location_id: LOCATION, truck_class: 'IV', power_source: 'lpg' } })
  fixture.rackToken = makeQr('warehouse_rack', fixture.rackId, 'R')
  fixture.dockToken = makeQr('warehouse_dock', fixture.dockId, 'D')
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table c_jobs on commit drop as select id, storage_path from public.forge_import_jobs where organization_id = '${ORG}' and file_name like '${TAG}-%-${RUN}.csv';
    create temp table c_racks on commit drop as
      select id from public.forge_warehouse_racks where organization_id = '${ORG}' and label like '${TAG} % ${RUN}'
      union select target_id from public.forge_import_rows where job_id in (select id from c_jobs) and target_table = 'forge_warehouse_racks';
    create temp table c_docks on commit drop as
      select id from public.forge_warehouse_docks where organization_id = '${ORG}' and door_number in ('${DOOR}', '${DOOR_UPDATED}', '${DOOR_IMPORTED}')
      union select target_id from public.forge_import_rows where job_id in (select id from c_jobs) and target_table = 'forge_warehouse_docks';
    create temp table c_zones on commit drop as select id from public.forge_warehouse_zones where organization_id = '${ORG}' and name = '${ZONE}';
    create temp table c_damage on commit drop as select id from public.forge_warehouse_rack_damage where rack_id in (select id from c_racks);
    create temp table c_checks on commit drop as select id from public.forge_warehouse_dock_checks where dock_id in (select id from c_docks);
    create temp table c_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and (qr_number like '${TAG}-${RUN}-%' or target_id in (select id from c_racks union all select id from c_docks));
    create temp table c_trucks on commit drop as select f.id, f.asset_id from public.forge_forklifts f join public.forge_assets a on a.id = f.asset_id where a.organization_id = '${ORG}' and a.name = '${FORKLIFT}';
    delete from public.forge_import_journal where job_id in (select id from c_jobs);
    delete from public.forge_import_rows where job_id in (select id from c_jobs);
    delete from public.forge_import_jobs where id in (select id from c_jobs);
    delete from storage.objects where bucket_id = 'forge-imports' and name in (select storage_path from c_jobs where storage_path is not null);
    delete from public.forge_qr_scans where qr_code_id in (select id from c_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from c_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from c_qrs);
    delete from public.forge_qr_codes where id in (select id from c_qrs);
    delete from public.forge_warehouse_notice_log where subject_id in (select id from c_racks union all select id from c_damage union all select id from c_checks);
    delete from public.forge_warehouse_activity where rack_id in (select id from c_racks)
      or subject_id in (select id from c_racks union all select id from c_docks union all select id from c_zones union all select id from c_damage union all select id from c_checks);
    delete from public.forge_warehouse_rack_damage where id in (select id from c_damage);
    delete from public.forge_warehouse_rack_inspections where rack_id in (select id from c_racks);
    delete from public.forge_warehouse_dock_checks where id in (select id from c_checks);
    delete from storage.objects where bucket_id = 'forge-warehouse' and name like '${ORG}/racks/${fixture.rackId}/%';
    delete from public.forge_warehouse_racks where id in (select id from c_racks);
    delete from public.forge_warehouse_docks where id in (select id from c_docks);
    delete from public.forge_warehouse_zones where id in (select id from c_zones);
    delete from public.forge_forklift_activity where forklift_id in (select id from c_trucks);
    delete from public.forge_forklifts where id in (select id from c_trucks);
    delete from public.forge_asset_activity where asset_id in (select asset_id from c_trucks);
    delete from public.forge_asset_status_history where asset_id in (select asset_id from c_trucks);
    delete from public.forge_assets where id in (select asset_id from c_trucks);
    commit;`)
})

test('in-app damage report with a photo, the cause and the forklift', async ({ page }) => {
  await login(page)
  await open(page, `/warehouse/racks/${fixture.rackId}/report`)
  const form = page.locator('[data-report-damage-form]')

  await form.locator('select[name="damage_0_component"]').selectOption('upright')
  await form.locator('select[name="damage_0_severity"]').selectOption('amber')
  await form.locator('[name="damage_0_description"]').fill(`${TAG} upright scraped by a truck`)
  // The forklift list appears for a forklift impact only.
  await expect(form.locator('[data-damage-forklift]')).toHaveCount(0)
  await form.locator('[data-damage-cause="0"]').selectOption('forklift_impact')
  await form.locator('[data-damage-forklift="0"]').selectOption(fixture.forkliftId)
  await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes(`/warehouse/racks/${fixture.rackId}/photos`)),
    form.locator('input[name="damage_0_photo"]').setInputFiles({ name: 'scrape.png', mimeType: 'image/png', buffer: PNG })
  ])
  await expect(form.locator('[data-damage-photos]')).toHaveAttribute('data-damage-photos', '1', { timeout: 120000 })
  await form.locator('[data-report-damage-save]').click()
  await page.waitForURL(url => url.pathname === `/warehouse/racks/${fixture.rackId}`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  const [damage] = await damageOf(fixture.rackId)

  expect(damage).toMatchObject({ severity: 'amber', reported_via: 'report', cause: 'forklift_impact', forklift_id: fixture.forkliftId })
  expect(damage.photo_paths).toHaveLength(1)
  expect(damage.photo_paths[0].startsWith(`${ORG}/racks/${fixture.rackId}/`)).toBe(true)
  fixture.photoDamageId = damage.id
  const item = page.locator(`#damage-${damage.id}`)

  await expect(item.locator('[data-damage-cause="forklift_impact"]')).toContainText('Forklift impact')
  await expect(item.locator(`[data-damage-forklift="${fixture.forkliftId}"]`)).toContainText(FORKLIFT)
  const photoLink = item.getByRole('link', { name: 'Photo 1' })
  const photo = await page.request.get(baseURL + (await photoLink.getAttribute('href')))

  expect(photo.status()).toBe(200)
  expect(photo.headers()['content-type']).toContain('image/png')
  expect(Buffer.compare(Buffer.from(await photo.body()), PNG)).toBe(0)

  // The forklift's own page lists the rack damage it caused.
  await open(page, `/forklifts/trucks/${fixture.forkliftId}`)
  await expect(page.locator('[data-truck-rack-damage]')).toContainText(fixture.rackNumber)
  await expect(page.locator('[data-truck-rack-damage-item]')).toHaveCount(1)
})

test('the printable inspection record', async ({ page }) => {
  fixture.inspectionId = await rpc('forge_warehouse_rack_inspect', {
    ...actor,
    p_rack_id: fixture.rackId,
    p_data: { kind: 'internal', checklist: { ...ALL_YES, plumb: 'no' }, notes: `${TAG} print notes` },
    p_damage: [{ bay: '2', level: '1', component: 'upright', measurement_kind: 'upright_front', measurement_mm: 12, description: `${TAG} upright bent at bay 2`, cause: 'other_vehicle' }]
  })
  expect((await rack()).status).toBe('out_of_service')
  await login(page)
  await open(page, `/warehouse/racks/${fixture.rackId}`)
  await page.locator(`a[data-inspection-print][href$="inspection=${fixture.inspectionId}"]`).click()
  await page.waitForURL(url => url.pathname === `/warehouse/racks/${fixture.rackId}/print`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const sheet = page.locator('[data-rack-print]')

  await expect(sheet.getByRole('heading', { name: 'Internal rack inspection' })).toBeVisible()
  await expect(sheet).toContainText(`${fixture.rackNumber} · ${RACK}`)
  await expect(sheet.locator('tr', { hasText: 'Uprights plumb' })).toContainText('No')
  await expect(sheet.locator('tr', { hasText: 'Load capacity plaque' })).toContainText('Yes')
  await expect(sheet.getByRole('heading', { name: 'Damage found (1)' })).toBeVisible()
  await expect(sheet.locator('tr', { hasText: `${TAG} upright bent at bay 2` })).toContainText('Red')
  await expect(sheet.locator('tr', { hasText: `${TAG} upright bent at bay 2` })).toContainText('Offload now')
  await expect(sheet).toContainText(`${TAG} print notes`)
  await expect(sheet).toContainText('Inspector signature')
  await expect(page.locator('[data-print-hide]')).toBeVisible()
})

test('the rack CSV export downloads with the rack and its standing', async ({ page }) => {
  await login(page)
  await open(page, `/warehouse/racks?location=${LOCATION}`)
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-racks-export]').click()])

  expect(download.suggestedFilename()).toBe('warehouse-racks.csv')
  const text = fs.readFileSync(await download.path(), 'utf8')
  const lines = text.trim().split(/\r?\n/)

  expect(lines[0]).toBe(
    'Rack number,Label,Location,Zone,Type,Status,Beam capacity (lb),Bay capacity (lb),Plaque posted,Anchored,Last internal,Internal due,Last expert,Expert due,Open red,Open amber,Amber past repair date,Red not offloaded,Problems'
  )
  const line = lines.find(item => item.startsWith(fixture.rackNumber + ','))

  expect(line).toBeTruthy()
  expect(line).toContain(`${RACK},${fixture.location.name},${ZONE},Selective pallet rack,Out of service (red damage),4000,16000,Yes,Yes,`)
  // One red (not offloaded) and one amber open.
  expect(line).toMatch(/,1,1,0,1,/)
})

test('inspect and dock check from QR codes; the QR damage form asks only for the cause', async ({ page }) => {
  await login(page)
  const inspectionsBefore = (await rest(`forge_warehouse_rack_inspections?rack_id=eq.${fixture.rackId}&select=id`)).length

  await open(page, `/scan/${fixture.rackToken}/warehouse/inspect`)
  const form = page.locator('[data-rack-inspection-form]')

  await form.locator('select[name="kind"]').selectOption('internal')
  await form.locator('[data-all-yes]').click()
  await expect(form.locator('[data-inspection-outcome]')).toHaveAttribute('data-inspection-outcome', 'none')
  await form.locator('[data-inspection-save]').click()
  await page.waitForURL(url => url.pathname === `/scan/${fixture.rackToken}`, { timeout: 240000 })
  const inspections = await rest(`forge_warehouse_rack_inspections?rack_id=eq.${fixture.rackId}&select=id,kind,result,inspector_user_id&order=created_at.desc`)

  expect(inspections).toHaveLength(inspectionsBefore + 1)
  expect(inspections[0]).toMatchObject({ kind: 'internal', result: 'no_damage', inspector_user_id: ADMIN })
  const [rackQr] = await rest(`forge_qr_codes?organization_id=eq.${ORG}&qr_number=eq.${TAG}-${RUN}-R&select=id`)
  const rackScans = await rest(`forge_qr_scans?qr_code_id=eq.${rackQr.id}&action=eq.inspection_complete&result=eq.ok&select=record_type,record_id`)

  expect(rackScans).toEqual([{ record_type: 'warehouse_rack', record_id: fixture.rackId }])

  // The QR damage form: the cause, but no forklift list even for a forklift impact.
  await open(page, `/scan/${fixture.rackToken}/warehouse/damage`)
  const damageForm = page.locator('[data-report-damage-form]')

  await damageForm.locator('[data-damage-cause="0"]').selectOption('forklift_impact')
  await expect(damageForm.locator('[data-damage-cause="0"]')).toHaveValue('forklift_impact')
  await expect(damageForm.locator('[data-damage-forklift]')).toHaveCount(0)

  await open(page, `/scan/${fixture.dockToken}/warehouse/dock`)
  const check = page.locator('[data-dock-check-form]')

  await check.locator('select[name="operation"]').selectOption('loading')
  await check.locator('input[name="trailer_number"]').fill(`TR-${RUN}`)
  for (const radio of await check.locator('[data-dock-item] input[type="radio"][value="yes"]').all()) await radio.check()
  await expect(check.locator('[data-dock-live-result]')).toHaveAttribute('data-dock-live-result', 'safe')
  await check.locator('[data-dock-check-save]').click()
  await page.waitForURL(url => url.pathname === `/scan/${fixture.dockToken}`, { timeout: 240000 })
  const checks = await rest(`forge_warehouse_dock_checks?dock_id=eq.${fixture.dockId}&select=id,result,trailer_number,checked_by_user_id`)

  expect(checks).toHaveLength(1)
  expect(checks[0]).toMatchObject({ result: 'safe', trailer_number: `TR-${RUN}`, checked_by_user_id: ADMIN })
  const [dockQr] = await rest(`forge_qr_codes?organization_id=eq.${ORG}&qr_number=eq.${TAG}-${RUN}-D&select=id`)
  const dockScans = await rest(`forge_qr_scans?qr_code_id=eq.${dockQr.id}&action=eq.inspection_complete&result=eq.ok&select=record_type,record_id`)

  expect(dockScans).toEqual([{ record_type: 'warehouse_dock_check', record_id: checks[0].id }])
})

test('the dashboard counts racks out of service and rack damage past its repair date', async ({ page }) => {
  // Amber damage reported 30 days ago (its repair date has passed), a forklift impact with the forklift.
  const lateId = await rpc('forge_warehouse_report_damage', {
    ...actor,
    p_rack_id: fixture.rackId,
    p_via: 'report',
    p_item: { component: 'beam', severity: 'amber', description: `${TAG} beam knocked`, cause: 'forklift_impact', forklift_id: fixture.forkliftId }
  })

  psql(`begin; set local session_replication_role = replica; update public.forge_warehouse_rack_damage set reported_on = current_date - 30, repair_due_on = current_date - 2 where id = '${lateId}'; commit;`)
  const expected = () =>
    psql(
      `select (select count(*) from public.forge_warehouse_racks where organization_id = '${ORG}' and status = 'out_of_service') || ',' ||
         (select count(*) from public.forge_warehouse_rack_damage d join public.forge_warehouse_racks r on r.id = d.rack_id
           where d.organization_id = '${ORG}' and r.status <> 'removed' and d.status = 'open' and d.severity = 'amber' and d.repair_due_on < public.forge_warehouse_today('${ORG}'));`
    ).trim()

  await login(page)
  await expect
    .poll(
      async () => {
        await open(page, '/dashboard')
        const out = await page.locator('[data-attention="warehouse-racks-out"] span').first().textContent()
        const late = await page.locator('[data-attention="warehouse-amber-late"] span').first().textContent()

        return `${out},${late}` === expected()
      },
      { timeout: 240000, intervals: [2000, 5000, 10000] }
    )
    .toBe(true)
  const [out, late] = expected().split(',').map(Number)

  expect(out).toBeGreaterThanOrEqual(1)
  expect(late).toBeGreaterThanOrEqual(1)
  await expect(page.locator('[data-attention="warehouse-racks-out"]')).toHaveAttribute('href', '/warehouse/racks?status=out_of_service')
  await expect(page.locator('[data-attention="warehouse-amber-late"]')).toHaveAttribute('href', '/warehouse/racks?status=restricted')
})

test('collision analytics: repeat impacts, by forklift, by zone and by cause', async ({ page }) => {
  // This rack now has three damage records in the last 90 days: two forklift impacts (one 30 days ago) and another vehicle.
  await login(page)
  await open(page, '/warehouse')
  await page.locator('[data-collisions-link]').click()
  await page.waitForURL(url => url.pathname === '/warehouse/collisions', { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  const repeat = page.locator(`[data-collisions-repeat="${fixture.rackNumber}"]`)

  await expect(repeat.locator('[data-repeat-count]')).toHaveText('3 impacts')
  await expect(page.locator(`[data-collisions-section="forklifts"] [data-collisions-row="${fixture.forkliftId}"]`)).toContainText(FORKLIFT)
  await expect(page.locator(`[data-collisions-section="forklifts"] [data-collisions-row="${fixture.forkliftId}"] [data-collisions-count]`)).toHaveText('2')
  await expect(page.locator(`[data-collisions-section="zones"] [data-collisions-row="${fixture.zoneId}"]`)).toContainText(ZONE)
  await expect(page.locator(`[data-collisions-section="zones"] [data-collisions-row="${fixture.zoneId}"] [data-collisions-count]`)).toHaveText('3')

  // The page's totals agree with the database for the last 12 months (other runs may add their own damage).
  const counts = psql(
    `select count(*) || ',' || count(*) filter (where cause = 'forklift_impact') || ',' || count(*) filter (where severity <> 'green') from public.forge_warehouse_rack_damage
     where organization_id = '${ORG}' and reported_on >= date_trunc('month', public.forge_warehouse_today('${ORG}') - interval '11 months')::date;`
  )
    .trim()
    .split(',')
    .map(Number)

  await expect(page.locator('[data-collisions-tile="impacts"] [data-tile-value]')).toHaveText(String(counts[0]))
  await expect(page.locator('[data-collisions-tile="forklift"] [data-tile-value]')).toHaveText(String(counts[1]))
  await expect(page.locator('[data-collisions-tile="severe"] [data-tile-value]')).toHaveText(`${Math.round((counts[2] / counts[0]) * 100)}%`)
  await expect(page.locator('[data-collisions-section="causes"] [data-collisions-row="forklift_impact"] [data-collisions-count]')).toHaveText(String(counts[1]))
  await expect(page.locator('[data-collisions-section="causes"] [data-collisions-row="forklift_impact"]')).toContainText('Forklift impact')
  await expect(page.locator('[data-collisions-month]')).toHaveCount(12)

  // The forklift's page now lists both impacts.
  await open(page, `/forklifts/trucks/${fixture.forkliftId}`)
  await expect(page.locator('[data-truck-rack-damage-item]')).toHaveCount(2)
})

test('a rack import through the Import Center: preview, run and roll back', async ({ page }) => {
  await login(page)
  const jobId = await uploadCsv(page, 'warehouse_racks', 'racks', [
    ['Label', 'Location', 'Zone', 'Type', 'Beam capacity (lb)', 'Bay capacity (lb)', 'Plaque posted', 'Anchored', 'Bays', 'Levels'],
    [RACK_IMPORTED, fixture.location.name, ZONE, 'Push-back', '3,000', '12000', 'Yes', 'yes', '6', '4'],
    [`${TAG} Row C ${RUN}`, fixture.location.name, '', 'Selective pallet rack', '5000', '4000', 'No', 'No', '', ''],
    [RACK, fixture.location.name, '', '', '', '', '', '', '8', '']
  ])

  await expect(page.locator('select[name="map:Beam capacity (lb)"]')).toHaveValue('beam_capacity_lb')
  await expect(page.locator('select[name="map:Plaque posted"]')).toHaveValue('load_plaque_posted')
  await expect(page.locator('select[name="map:Type"]')).toHaveValue('rack_type')
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await expect(page.locator('[data-import-count="invalid"]')).toContainText('1')
  await expect(page.locator('[data-import-line="3"] [data-row-problem]')).toContainText("bay capacity can't be less than one beam level's capacity")
  // The third row matches the rack set up for this run by its label at the location, and is skipped.
  await expect(page.locator('[data-import-line="4"]')).toContainText('label and location')
  await runIt(page)

  const [created] = await rest(`forge_warehouse_racks?organization_id=eq.${ORG}&label=eq.${encodeURIComponent(RACK_IMPORTED)}&select=*`)

  expect(created).toMatchObject({ location_id: LOCATION, zone_id: fixture.zoneId, rack_type: 'push_back', bays: 6, levels: 4, load_plaque_posted: true, anchored: true, status: 'in_service' })
  expect([Number(created.beam_capacity_lb), Number(created.bay_capacity_lb)]).toEqual([3000, 12000])
  expect(created.rack_number).toMatch(/^RK-\d{4}$/)
  expect((await rack()).bays).toBeNull()
  await open(page, `/warehouse/racks/${created.id}`)
  await expect(page.locator('[data-rack-heading]')).toHaveAttribute('data-rack-heading', created.rack_number)

  await open(page, '/imports/' + jobId)
  await rollBack(page)
  expect(await rest(`forge_warehouse_racks?id=eq.${created.id}&select=id`)).toEqual([])
  const job = (await rest(`forge_import_jobs?id=eq.${jobId}&select=status,created_count,rolled_back_count`))[0]

  expect(job).toEqual({ status: 'rolled_back', created_count: 1, rolled_back_count: 1 })
  const history = await rest(`forge_warehouse_activity?subject_id=eq.${created.id}&select=action&order=created_at`)

  expect(history.map(item => item.action)).toEqual(['created', 'removed'])
})

test('a dock import: one door created, one updated, then rolled back', async ({ page }) => {
  await login(page)
  await uploadCsv(page, 'warehouse_docks', 'docks', [
    ['Dock door', 'Location', 'Leveler', 'Rated capacity', 'Restraint', 'Lights', 'Signal light'],
    [DOOR_IMPORTED, fixture.location.code || fixture.location.name, 'Hydraulic leveler', '25000', 'Wheel chocks', 'Yes', 'No'],
    [DOOR_UPDATED, fixture.location.name, '', '35000', '', '', 'Yes'],
    [`${TAG} G${RUN}`, fixture.location.name, 'Mechanical', '0', '', '', '']
  ])

  await expect(page.locator('select[name="map:Dock door"]')).toHaveValue('door_number')
  await expect(page.locator('select[name="map:Rated capacity"]')).toHaveValue('plate_capacity_lb')
  await page.locator('input[name="duplicate_mode"][value="update"]').check()
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await expect(page.locator('[data-import-count="to_update"]')).toContainText('1')
  await expect(page.locator('[data-import-count="invalid"]')).toContainText('1')
  await expect(page.locator('[data-import-line="4"] [data-row-problem]')).toContainText('Plate capacity must be from 1 to 200,000 lb.')
  await runIt(page)

  const [created] = await rest(`forge_warehouse_docks?organization_id=eq.${ORG}&door_number=eq.${encodeURIComponent(DOOR_IMPORTED)}&select=*`)

  expect(created).toMatchObject({ location_id: LOCATION, leveler_type: 'hydraulic', restraint: 'wheel_chocks', has_lights: true, has_signal_light: false, status: 'in_service' })
  expect(Number(created.plate_capacity_lb)).toBe(25000)
  const [updated] = await rest(`forge_warehouse_docks?id=eq.${fixture.dockUpdatedId}&select=*`)

  // Only the cells the row gives change.
  expect(updated).toMatchObject({ leveler_type: 'hydraulic', restraint: 'vehicle_restraint', has_signal_light: true })
  expect(Number(updated.plate_capacity_lb)).toBe(35000)

  await rollBack(page)
  expect(await rest(`forge_warehouse_docks?id=eq.${created.id}&select=id`)).toEqual([])
  const [restored] = await rest(`forge_warehouse_docks?id=eq.${fixture.dockUpdatedId}&select=*`)

  expect(restored).toMatchObject({ leveler_type: 'hydraulic', restraint: 'vehicle_restraint', has_signal_light: false })
  expect(Number(restored.plate_capacity_lb)).toBe(20000)
})
