/**
 * Port slice 30c browser checks: Sanitation field reports (spills, concern reports, pest devices and checks,
 * environmental samples) and sanitation QR stickers.
 *
 * - An employee opens an area page, reports a spill with a dust hazard there, starts and finishes the clean-up, but
 *   can't verify it; a manager verifies it, records a major finding (with a corrective action) and closes it.
 * - An employee reports a concern; dismissing it needs a reason; a manager records it as a finding instead, and it is
 *   then done.
 * - A manager adds a pest device in the area and makes its QR code; scanning it signed in offers "Record a pest
 *   check", which opens the device's check; high activity opens a major finding and moves the next check on.
 * - A swab in a food-contact zone fails and opens a critical finding.
 * - The overview shows the field figures.
 *
 * The zone and area are made through the database workflow for the run. Everything is tagged "PW-S30C ... <run>";
 * clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30c-sanitation.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S30C'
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
const AREA = `${TAG} Packing room ${RUN}`
const PRODUCT = `${TAG} Rough rice ${RUN}`
const CONCERN = `${TAG} Torn screen on the loading door ${RUN}`
const PLACEMENT = `${TAG} North wall ${RUN}`
const POINT = `${TAG} Packing conveyor ${RUN}`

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

test.beforeAll(async () => {
  const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }

  fixture.zone = await rpc('forge_sanitation_zone_save', { ...actor, p_zone_id: null, p_data: { location_id: LOCATION, name: `${TAG} Food contact ${RUN}`, code: `P${RUN}`, is_food_contact: true } })
  fixture.area = await rpc('forge_sanitation_area_save', { ...actor, p_area_id: null, p_data: { location_id: LOCATION, zone_id: fixture.zone, name: AREA } })
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table c_areas on commit drop as select id from public.forge_sanitation_areas where organization_id = '${ORG}' and name = '${AREA}';
    create temp table c_zones on commit drop as select id from public.forge_sanitation_zones where organization_id = '${ORG}' and name = '${TAG} Food contact ${RUN}';
    create temp table c_spills on commit drop as select id from public.forge_sanitation_spills where organization_id = '${ORG}' and product = '${PRODUCT}';
    create temp table c_concerns on commit drop as select id from public.forge_sanitation_concerns where organization_id = '${ORG}' and description = '${CONCERN}';
    create temp table c_devices on commit drop as select id from public.forge_sanitation_pest_devices where organization_id = '${ORG}' and placement = '${PLACEMENT}';
    create temp table c_checks on commit drop as select id from public.forge_sanitation_pest_checks where device_id in (select id from c_devices) or area_id in (select id from c_areas);
    create temp table c_samples on commit drop as select id from public.forge_sanitation_samples where organization_id = '${ORG}' and sample_point = '${POINT}';
    create temp table c_src on commit drop as select id from c_spills union all select id from c_concerns union all select id from c_checks union all select id from c_samples;
    create temp table c_find on commit drop as select id from public.forge_sanitation_findings where organization_id = '${ORG}' and (source_id in (select id from c_src) or area_id in (select id from c_areas));
    create temp table c_capas on commit drop as select id from public.forge_corrective_actions where organization_id = '${ORG}' and source_type = 'sanitation_finding' and source_id in (select id::text from c_find);
    create temp table c_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and target_id in (select id from c_areas union all select id from c_devices);
    create temp table c_all on commit drop as select id from c_src union all select id from c_find union all select id from c_capas union all select id from c_devices union all select id from c_areas union all select id from c_zones;
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id in (select id from c_all));
    delete from public.forge_notification_events where resource_id in (select id from c_all);
    delete from public.forge_record_links where target_resource_id in (select id from c_capas) or source_resource_id in (select id from c_find);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from c_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from c_capas);
    delete from public.forge_corrective_actions where id in (select id from c_capas);
    delete from public.forge_qr_scans where qr_code_id in (select id from c_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from c_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from c_qrs);
    delete from public.forge_qr_codes where id in (select id from c_qrs);
    delete from public.forge_sanitation_activity where subject_id in (select id from c_all);
    delete from public.forge_sanitation_pest_checks where id in (select id from c_checks);
    delete from public.forge_sanitation_spills where id in (select id from c_spills);
    delete from public.forge_sanitation_concerns where id in (select id from c_concerns);
    delete from public.forge_sanitation_samples where id in (select id from c_samples);
    delete from public.forge_sanitation_findings where id in (select id from c_find);
    delete from public.forge_sanitation_pest_devices where id in (select id from c_devices);
    delete from public.forge_sanitation_areas where id in (select id from c_areas);
    delete from public.forge_sanitation_zones where id in (select id from c_zones);
    commit;`)
})

test('an employee reports a spill and cleans it up; a manager verifies, records a finding and closes it', async ({ page, browser }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/sanitation/areas/' + fixture.area)
  await page.locator('[data-area-action="spill"]').click()
  await page.waitForURL(url => url.pathname === '/sanitation/spills/new', { timeout: 240000 })
  const form = page.locator('[data-spill-form]')

  await expect(form.locator('select[name="area_id"]')).toHaveValue(fixture.area)
  await form.locator('input[name="product"]').fill(PRODUCT)
  await form.locator('input[name="estimated_quantity"]').fill('About 2 tons')
  await form.locator('input[name="dust_hazard"]').check()
  await form.locator('[data-save-spill]').click()
  await page.waitForURL(url => /^\/sanitation\/spills\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.spill = page.url().split('/').pop()
  await expect(page.locator('[data-spill-status="reported"]')).toBeVisible()
  await expect(page.locator('[data-spill-hazards]')).toContainText('Combustible dust hazard')
  await page.locator('[data-spill-move="start"]').click()
  await expect(page.locator('[data-spill-status="cleanup_in_progress"]')).toBeVisible({ timeout: 60000 })
  await page.locator('textarea[name="spill_note"]').fill('Vacuumed and swept')
  await page.locator('[data-spill-move="cleaned"]').click()
  await expect(page.locator('[data-spill-status="cleaned"]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-spill-move="verify"]')).toHaveCount(0)
  await expect(page.locator('[data-spill-finding]')).toHaveCount(0)

  const manager = await browser.newPage()

  await login(manager)
  await open(manager, '/sanitation/spills/' + fixture.spill)
  await manager.locator('[data-spill-move="verify"]').click()
  await expect(manager.locator('[data-spill-status="verified"]')).toBeVisible({ timeout: 60000 })
  await manager.locator('select[name="spill_finding_severity"]').selectOption('major')
  await manager.locator('[data-spill-finding]').click()
  await manager.waitForURL(url => url.pathname.startsWith('/sanitation/findings/'), { timeout: 240000 })
  const [spill] = await rest(`forge_sanitation_spills?id=eq.${fixture.spill}&select=finding_id,status`)
  const [finding] = await rest(`forge_sanitation_findings?id=eq.${spill.finding_id}&select=severity,source_type,capa_id`)

  expect(finding).toMatchObject({ severity: 'major', source_type: 'spill' })
  expect(finding.capa_id).toBeTruthy()
  await open(manager, '/sanitation/spills/' + fixture.spill)
  await manager.locator('[data-spill-move="close"]').click()
  await expect(manager.locator('[data-spill-status="closed"]')).toBeVisible({ timeout: 60000 })
  await expect(manager.locator('[data-spill-actions]')).toHaveCount(0)
  await manager.close()
})

test('a concern needs a reason to dismiss and becomes a finding', async ({ page, browser }) => {
  await login(page, 'user@forge2.local')
  await open(page, `/sanitation/concerns/new?area=${fixture.area}&type=pest`)
  const form = page.locator('[data-concern-form]')

  await expect(form.locator('select[name="concern_type"]')).toHaveValue('pest')
  await form.locator('textarea[name="description"]').fill(CONCERN)
  await form.locator('[data-save-concern]').click()
  await page.waitForURL(url => /^\/sanitation\/concerns\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.concern = page.url().split('/').pop()
  await expect(page.locator('[data-concern-status="open"]')).toBeVisible()
  await expect(page.locator('[data-concern-actions]')).toHaveCount(0)

  const manager = await browser.newPage()

  await login(manager)
  await open(manager, '/sanitation/concerns/' + fixture.concern)
  await manager.locator('[data-concern-move="dismiss"]').click()
  await expect(manager.getByText('Say why it is dismissed.')).toBeVisible()
  await manager.locator('textarea[name="concern_note"]').fill('Torn screen lets birds in')
  await manager.locator('select[name="concern_severity"]').selectOption('minor')
  await manager.locator('[data-concern-move="convert"]').click()
  await manager.waitForURL(url => url.pathname.startsWith('/sanitation/findings/'), { timeout: 240000 })
  await open(manager, '/sanitation/concerns/' + fixture.concern)
  await expect(manager.locator('[data-concern-status="converted"]')).toBeVisible()
  await expect(manager.locator('[data-concern-actions]')).toHaveCount(0)
  await manager.close()
})

test('a pest device gets a QR code whose scan opens its check; high activity opens a finding', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/pests/new?area=' + fixture.area)
  const form = page.locator('[data-pest-device-form]')

  await expect(form.locator('select[name="area_id"]')).toHaveValue(fixture.area)
  await form.locator('select[name="device_type"]').selectOption('bait_station')
  await form.locator('input[name="placement"]').fill(PLACEMENT)
  await form.locator('select[name="service_frequency"]').selectOption('weekly')
  await form.locator('[data-save-pest-device]').click()
  await page.waitForURL(url => /^\/sanitation\/pests\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.device = page.url().split('/').pop()
  await page.locator('[data-new-qr]').click()
  await expect(page.locator('[data-qr-codes] [data-qr]')).toHaveCount(1, { timeout: 60000 })

  const [qr] = await rest(`forge_qr_codes?target_type=eq.pest_device&target_id=eq.${fixture.device}&select=token,access_mode,default_action`)

  expect(qr).toMatchObject({ access_mode: 'signed_in', default_action: 'scan_menu' })
  await open(page, '/scan/' + qr.token)
  await expect(page.getByTestId('scan-target-name')).toHaveText(PLACEMENT)
  await page.getByTestId('scan-action-sanitation_pest_check').click()
  await page.waitForURL(url => url.pathname === `/sanitation/pests/${fixture.device}/check`, { timeout: 240000 })
  const check = page.locator('[data-pest-check-form]')

  await check.locator('select[name="activity_level"]').selectOption('high')
  await check.locator('select[name="pest_category"]').selectOption('rodent')
  await check.locator('input[name="number_observed"]').fill('3')
  await check.locator('input[name="droppings"]').check()
  await expect(page.locator('[data-pest-severity="major"]')).toBeVisible()
  await check.locator('[data-save-pest-check]').click()
  await page.waitForURL(url => url.pathname === '/sanitation/pests/' + fixture.device, { timeout: 240000 })
  await expect(page.locator('[data-pest-checks] [data-activity="high"]')).toBeVisible()

  const [device] = await rest(`forge_sanitation_pest_devices?id=eq.${fixture.device}&select=next_check_at,last_checked_at`)
  const [pestCheck] = await rest(`forge_sanitation_pest_checks?device_id=eq.${fixture.device}&select=finding_id`)
  const [finding] = await rest(`forge_sanitation_findings?id=eq.${pestCheck.finding_id}&select=severity,category,capa_id`)

  expect(new Date(device.next_check_at).getTime()).toBeGreaterThan(Date.now() + 6 * 86400000)
  expect(finding).toMatchObject({ severity: 'major', category: 'pest' })
  expect(finding.capa_id).toBeTruthy()
})

test('an area QR code offers the area actions', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/areas/' + fixture.area)
  await page.locator('[data-new-qr]').click()
  await expect(page.locator('[data-qr-codes] [data-qr]')).toHaveCount(1, { timeout: 60000 })
  const [qr] = await rest(`forge_qr_codes?target_type=eq.sanitation_area&target_id=eq.${fixture.area}&select=token`)

  await open(page, '/scan/' + qr.token)
  for (const id of ['sanitation_inspect', 'sanitation_dust', 'sanitation_spill', 'sanitation_concern', 'sanitation_area_record'])
    await expect(page.getByTestId('scan-action-' + id)).toBeVisible()
})

test('a failed swab in a food-contact zone opens a critical finding', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/samples/new?area=' + fixture.area)
  const form = page.locator('[data-sample-form]')

  await form.locator('input[name="sample_point"]').fill(POINT)
  await form.locator('input[name="test_name"]').fill('Listeria spp.')
  await form.locator('[data-save-sample]').click()
  await page.waitForURL(url => /^\/sanitation\/samples\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await expect(page.locator('[data-sample-status="pending"]')).toBeVisible()
  const result = page.locator('[data-sample-result]')

  await expect(result.locator('select[name="severity"]')).toHaveValue('critical')
  await result.locator('[data-sample-outcome="failed"]').click()
  await expect(page.getByText('Enter the result.')).toBeVisible()
  await result.locator('input[name="result"]').fill('Positive')
  await result.locator('[data-sample-outcome="failed"]').click()
  await expect(page.locator('[data-sample-status="failed"]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-sample-result]')).toHaveCount(0)

  const [sample] = await rest(`forge_sanitation_samples?sample_point=eq.${encodeURIComponent(POINT)}&select=finding_id`)
  const [finding] = await rest(`forge_sanitation_findings?id=eq.${sample.finding_id}&select=severity,category`)

  expect(finding).toMatchObject({ severity: 'critical', category: 'environmental' })
})

test('the overview shows the field figures', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation')
  const figures = page.locator('[data-field-figures]')

  for (const label of ['Open spills', 'Open concerns', 'Pest devices due a check', 'Samples awaiting results']) await expect(figures).toContainText(label)
  await expect(figures).toContainText('failed in 30 days')
})
