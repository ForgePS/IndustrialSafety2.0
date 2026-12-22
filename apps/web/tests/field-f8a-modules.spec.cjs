/**
 * Field slice F8a browser check: crane, machine, warehouse and production line screens in the Field app, on an iPhone
 * (390×844) and a tablet (820×1180). The seeded employee inspects cranes and machines and reports rack damage and
 * safety stops at their location; the admin does what needs more (dock checks, startup checks, releasing a hold).
 *
 * - Home has the four tiles.
 * - Cranes: a passing shift inspection; without a connection nothing is sent and the answers stay; a critical defect
 *   takes the crane out of service, after which the inspection is refused. Rigging: a finding removes the sling.
 * - Machines: a failed safeguard takes the machine out of service; a defect that isn't critical doesn't.
 * - Warehouse: the employee reports red damage (rack out of service) but can't inspect or check docks; the admin
 *   marks it offloaded, records an unsafe dock check and releases the trailer.
 * - Production lines: an injury holds the line and the employee can't release it; the admin can; a failed startup
 *   check holds the line; a changeover is recorded.
 * - Someone without the modules sees no tiles and no records; records at another location are not found.
 * - A rack's scan menu and a crane's equipment page lead to the Field pages. My records lists the checks.
 *
 * Everything is tagged "PW-F8A <run>"; clean-up removes it.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f8a-modules.spec.cjs --reporter=line --workers=1
 */
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-F8A ${RUN}`
const CODE = `PWF8A-${RUN}`
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const PERMISSION = '^(cranes|machines|warehouse|manufacturing)[.]'

test.describe.configure({ mode: 'serial' })
test.setTimeout(180000)
test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true, actionTimeout: 20000 })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

// Setup rows go in past the modules' workflow guards.
const seed = sql => psql(`set session_replication_role = replica; ${sql}`)

const open = async (page, url) => {
  const response = await page.goto(baseURL + url)

  await page.waitForLoadState('networkidle')

  return response
}

async function login(page, email = 'user@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

const status = page => page.getByTestId('field-module-header')
const result = page => page.getByTestId('field-module-result')
const notFound = async (page, url) => {
  await open(page, url)
  await expect(page.getByTestId('field-module-header'), url).toHaveCount(0)
  await expect(page.getByTestId('field-module-form'), url).toHaveCount(0)
  await expect(page.getByText(/not found|could not be found|doesn.t exist/i).first(), url).toBeVisible()
}

const f = {}

test.beforeAll(() => {
  const asset = (suffix, location = LOCATION) =>
    seed(`insert into public.forge_assets (organization_id, asset_number, asset_type, name, status, location_id, created_by)
      values ('${ORG}', '${CODE}-${suffix}', 'equipment', '${TAG} ${suffix}', 'active', '${location}', '${ADMIN}') returning id;`)

  const crane = assetId => seed(`insert into public.forge_cranes (organization_id, asset_id, crane_type, rated_capacity_lb, created_by) values ('${ORG}', '${assetId}', 'overhead_bridge', 10000, '${ADMIN}') returning id;`)
  const machine = assetId => seed(`insert into public.forge_machines (organization_id, asset_id, machine_type, created_by) values ('${ORG}', '${assetId}', 'drill_press', '${ADMIN}') returning id;`)
  const rack = (suffix, location = LOCATION) => seed(`insert into public.forge_warehouse_racks (organization_id, rack_number, location_id, label, beam_capacity_lb, created_by) values ('${ORG}', '${CODE}-${suffix}', '${location}', '${TAG} ${suffix}', 5000, '${ADMIN}') returning id;`)
  const dock = (suffix, location = LOCATION) => seed(`insert into public.forge_warehouse_docks (organization_id, location_id, door_number, created_by) values ('${ORG}', '${location}', '${CODE}-${suffix}', '${ADMIN}') returning id;`)
  const line = (suffix, location = LOCATION) => seed(`insert into public.forge_mfg_lines (organization_id, line_number, location_id, name, created_by) values ('${ORG}', '${CODE}-${suffix}', '${location}', '${TAG} ${suffix}', '${ADMIN}') returning id;`)
  const sling = (suffix, location) =>
    seed(`insert into public.forge_rigging_items (organization_id, location_id, tag_number, item_type, category, wll_lb, created_by) values ('${ORG}', ${location ? `'${location}'` : 'null'}, '${CODE}-${suffix}', 'wire_rope_sling', 'sling', 2000, '${ADMIN}') returning id;`)

  f.otherLocation = seed(`insert into public.locations (organization_id, name, is_active) values ('${ORG}', '${TAG} Elsewhere', true) returning id;`)

  f.craneAsset = asset('CRANE')
  f.crane = crane(f.craneAsset)
  f.machine = machine(asset('PRESS'))
  seed(`insert into public.forge_machine_safeguards (organization_id, machine_id, safeguard_type, description, created_by) values ('${ORG}', '${f.machine}', 'fixed_guard', '${TAG} belt guard', '${ADMIN}');`)
  f.machine2 = machine(asset('SAW'))
  f.rack = rack('RACK')
  f.dock = dock('DOOR')
  f.line = line('LINE')
  f.sling = sling('SLING', LOCATION)
  f.sharedSling = sling('SHARED', null)
  f.away = {
    crane: crane(asset('AWAY-CRANE', f.otherLocation)),
    machine: machine(asset('AWAY-PRESS', f.otherLocation)),
    rack: rack('AWAY-RACK', f.otherLocation),
    dock: dock('AWAY-DOOR', f.otherLocation),
    line: line('AWAY-LINE', f.otherLocation),
    sling: sling('AWAY-SLING', f.otherLocation)
  }
  f.rackToken = require('crypto').randomBytes(24).toString('hex')
  seed(`insert into public.forge_qr_codes (organization_id, qr_number, token, name, target_type, target_id, default_action, access_mode) values ('${ORG}', 'QR-${CODE}', '${f.rackToken}', '${TAG} rack', 'warehouse_rack', '${f.rack}', 'scan_menu', 'employee_number');`)
})

test.afterAll(() => {
  const inOrg = (table, column) => `(select id from public.${table} where organization_id = '${ORG}' and ${column} like '${CODE}%')`
  const assets = inOrg('forge_assets', 'asset_number')
  const cranes = `(select id from public.forge_cranes where asset_id in ${assets})`
  const machines = `(select id from public.forge_machines where asset_id in ${assets})`
  const racks = inOrg('forge_warehouse_racks', 'rack_number')
  const docks = inOrg('forge_warehouse_docks', 'door_number')
  const lines = inOrg('forge_mfg_lines', 'line_number')
  const rigging = inOrg('forge_rigging_items', 'tag_number')

  psql(`begin;
    set local session_replication_role = replica;
    delete from public.forge_qr_scans where qr_code_id in ${inOrg('forge_qr_codes', 'qr_number').replace(`'${CODE}%'`, `'QR-${CODE}%'`)};
    delete from public.forge_qr_codes where organization_id = '${ORG}' and qr_number like 'QR-${CODE}%';
    delete from public.forge_crane_activity where crane_id in ${cranes} or rigging_item_id in ${rigging};
    delete from public.forge_crane_defects where crane_id in ${cranes};
    delete from public.forge_crane_inspections where crane_id in ${cranes};
    delete from public.forge_rigging_inspections where rigging_item_id in ${rigging};
    delete from public.forge_rigging_items where id in ${rigging};
    delete from public.forge_cranes where id in ${cranes};
    delete from public.forge_machine_activity where machine_id in ${machines};
    delete from public.forge_machine_defects where machine_id in ${machines};
    delete from public.forge_machine_inspections where machine_id in ${machines};
    delete from public.forge_machine_safeguards where machine_id in ${machines};
    delete from public.forge_machines where id in ${machines};
    delete from public.forge_warehouse_activity where rack_id in ${racks} or subject_id in ${docks} or subject_id in (select id from public.forge_warehouse_dock_checks where dock_id in ${docks});
    delete from public.forge_warehouse_rack_damage where rack_id in ${racks};
    delete from public.forge_warehouse_rack_inspections where rack_id in ${racks};
    delete from public.forge_warehouse_racks where id in ${racks};
    delete from public.forge_warehouse_dock_checks where dock_id in ${docks};
    delete from public.forge_warehouse_docks where id in ${docks};
    delete from public.forge_mfg_activity where line_id in ${lines};
    delete from public.forge_mfg_startup_checks where line_id in ${lines};
    delete from public.forge_mfg_safety_stops where line_id in ${lines};
    delete from public.forge_mfg_changeovers where line_id in ${lines};
    delete from public.forge_mfg_lines where id in ${lines};
    delete from public.forge_asset_status_history where asset_id in ${assets};
    delete from public.forge_assets where id in ${assets};
    delete from public.locations where organization_id = '${ORG}' and name = '${TAG} Elsewhere';
    delete from public.forge_user_permission_overrides where organization_id = '${ORG}' and user_id = '${EMPLOYEE}' and permission_id in (select id from public.forge_permission_registry where permission_key ~ '${PERMISSION}');
    commit;`)
})

test('Home has the four tiles', async ({ page }) => {
  await login(page)
  await open(page, '/field')
  for (const key of ['cranes', 'machines', 'warehouse', 'manufacturing']) await expect(page.locator(`[data-field-action="${key}"]`), key).toHaveAttribute('href', `/field/${key}`)
})

test('Cranes: no connection sends nothing and keeps the answers; then the shift inspection passes', async ({ page, context }) => {
  await login(page)
  await open(page, '/field/cranes')
  await page.locator(`[data-field-crane="${CODE}-CRANE"]`).click()
  await expect(status(page)).toHaveAttribute('data-status', 'active')
  await page.locator('[data-field-check="inspect"]').click()
  await page.waitForURL(`**/field/cranes/${f.crane}/inspect`)

  const form = page.locator('[data-inspection-form="frequent"]')

  await expect(form.locator('select[name="inspector"]')).toHaveCount(0)

  const radio = await form.locator('input[type=radio]').first().boundingBox()
  const label = await form.locator('label:has(input[type=radio])').first().boundingBox()

  expect(radio.width).toBeGreaterThanOrEqual(24)
  expect(label.height).toBeGreaterThanOrEqual(44)

  await form.locator('[data-all-ok]').click()
  await form.locator('textarea[name="notes"]').fill(`${TAG} notes`)
  await context.setOffline(true)
  await expect(page.getByTestId('field-offline-note')).toBeVisible()
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await expect(form.locator('[data-inspection-error]')).toContainText('No connection')
  expect(psql(`select count(*) from public.forge_crane_inspections where crane_id = '${f.crane}';`)).toBe('0')
  await context.setOffline(false)
  await expect(page.getByTestId('field-offline-note')).toHaveCount(0)

  // The connection drops while sending: the screen stays, with the answers.
  await page.route('**/field/cranes/**', route => (route.request().method() === 'POST' ? route.abort() : route.continue()))
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await expect(form.locator('[data-inspection-error]')).toContainText('may or may not have been saved')
  await expect(form.locator('textarea[name="notes"]')).toHaveValue(`${TAG} notes`)
  await page.unroute('**/field/cranes/**')

  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(/\/field\/cranes\/[0-9a-f-]+\?done=/)
  await expect(result(page)).toHaveAttribute('data-result', 'pass')
  await expect(page.locator('[data-field-check="inspect"]')).toContainText('Checked today')
  expect(psql(`select kind || '|' || result || '|' || performed_by_user_id || '|' || source || '|' || notes from public.forge_crane_inspections where crane_id = '${f.crane}';`)).toBe(`frequent|pass|${EMPLOYEE}|app|${TAG} notes`)
})

test('Cranes: a critical defect takes the crane out of service, and it can no longer be inspected', async ({ page }) => {
  await login(page)
  await open(page, `/field/cranes/${f.crane}/defect`)
  await page.locator('input[name="defectLabel"]').fill('Hook latch')
  await page.locator('textarea[name="defectDescription"]').fill(`${TAG} latch missing`)
  await page.locator('[data-scan-machine-defect-submit]').click()
  await expect(page.locator('[data-scan-machine-defect-done]')).toContainText('The crane is out of service')
  await page.getByRole('link', { name: 'Back to the crane' }).click()
  await expect(status(page)).toHaveAttribute('data-status', 'out_of_service')
  await expect(page.locator('[data-field-check="inspect"]')).toHaveCount(0)
  await expect(page.locator('[data-field-defect="Hook latch"]')).toContainText('Critical')

  await open(page, `/field/cranes/${f.crane}/inspect`)
  await expect(page.getByTestId('field-module-blocked')).toContainText('OUT OF SERVICE')
  await expect(page.locator('[data-inspection-form]')).toHaveCount(0)

  await open(page, '/field/cranes')
  await expect(page.locator(`[data-field-crane="${CODE}-CRANE"]`)).toHaveAttribute('data-out-of-service', 'true')
})

test('Rigging: a removal finding fails the sling and removes it from service', async ({ page }) => {
  await login(page)
  await open(page, '/field/cranes/rigging')
  await page.locator(`[data-field-rigging="${CODE}-SLING"]`).click()
  await page.locator('[data-field-rigging-form]').getByRole('button', { name: 'Save inspection' }).click()
  await expect(page.getByTestId('field-send-problem')).toContainText('Choose pass or fail')
  await page.locator('input[name="finding"]').first().check()
  await page.getByRole('button', { name: 'Save inspection' }).click()
  await expect(result(page)).toHaveAttribute('data-result', 'fail')
  await expect(status(page)).toHaveAttribute('data-status', 'removed')
  expect(psql(`select status from public.forge_rigging_items where id = '${f.sling}';`)).toBe('removed')

  await open(page, `/field/cranes/rigging/${f.sling}`)
  await expect(page.getByTestId('field-module-blocked')).toBeVisible()
  await expect(page.locator('[data-field-rigging-form]')).toHaveCount(0)

  // Gear with no location is everyone's to look at, but only a company-wide right inspects it.
  await open(page, `/field/cranes/rigging/${f.sharedSling}`)
  await expect(status(page)).toHaveAttribute('data-status', 'in_service')
  await expect(page.locator('[data-field-rigging-form]')).toHaveCount(0)
})

test('Machines: a failed safeguard takes the machine out of service; a defect that is not critical does not', async ({ page }) => {
  await login(page)
  await open(page, '/field/machines')
  await page.locator(`[data-field-machine="${CODE}-PRESS"]`).click()
  await page.locator('[data-field-check="inspect"]').click()

  const form = page.locator('[data-inspection-form="pre_use"]')
  const guard = form.locator(`[data-inspection-safeguard="${TAG} belt guard"]`)

  await form.locator('[data-all-ok]').click()
  await guard.locator('input[value="defect"]').check()
  await guard.locator('input[type="text"], input:not([type])').fill('Guard cracked')
  await expect(form.locator('[data-inspection-preview]')).toContainText('taken out of service')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(/\?done=/)
  await expect(result(page)).toContainText('OUT OF SERVICE')
  await expect(status(page)).toHaveAttribute('data-status', 'out_of_service')
  await open(page, `/field/machines/${f.machine}/inspect`)
  await expect(page.getByTestId('field-module-blocked')).toBeVisible()

  await open(page, `/field/machines/${f.machine2}/defect`)
  await page.locator('input[name="defectLabel"]').fill('Work light')
  await page.locator('textarea[name="defectDescription"]').fill(`${TAG} bulb out`)
  await page.locator('input[name="defectCritical"]').uncheck()
  await page.locator('[data-scan-machine-defect-submit]').click()
  await expect(page.locator('[data-scan-machine-defect-done]')).toContainText('Defect reported')
  await page.getByRole('link', { name: 'Back to the machine' }).click()
  await expect(status(page)).toHaveAttribute('data-status', 'active')
})

test('Warehouse: the employee reports red damage from the scan menu, and may not inspect racks or check docks', async ({ page }) => {
  await login(page)
  await open(page, `/scan/${f.rackToken}`)
  await page.getByText('Rack details').click()
  await page.waitForURL(`**/field/warehouse/racks/${f.rack}`)
  await expect(page.locator('[data-field-check="inspect"]')).toHaveCount(0)
  await page.locator('[data-field-check="damage"]').click()
  await page.locator('select[name="damage_0_severity"]').selectOption('red')
  await page.locator('textarea[name="damage_0_description"]').fill(`${TAG} upright bent`)

  // A photo goes up through the module's own route.
  await page.locator('input[name="damage_0_photo"]').setInputFiles({ name: 'rack.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') })
  await expect(page.locator('[data-damage-photos="1"]')).toBeVisible()
  await page.locator('[data-report-damage-save]').click()
  await page.waitForURL(/\?damage=/)
  await expect(result(page)).toHaveAttribute('data-result', 'out_of_service')
  await expect(status(page)).toHaveAttribute('data-status', 'out_of_service')
  await expect(page.locator('[data-field-damage="red"]')).toContainText('upright bent')
  await expect(page.locator('[data-field-action-button="offload"]')).toHaveCount(0)
  expect(psql(`select severity || '|' || reported_by_user_id || '|' || cardinality(photo_paths) from public.forge_warehouse_rack_damage where rack_id = '${f.rack}';`)).toBe(`red|${EMPLOYEE}|1`)

  await open(page, `/field/warehouse/racks/${f.rack}/inspect`)
  await expect(page.getByTestId('field-not-allowed')).toBeVisible()
  await open(page, `/field/warehouse/docks/${f.dock}/check`)
  await expect(page.getByTestId('field-not-allowed')).toBeVisible()
})

test('Warehouse: the admin marks the rack offloaded, inspects it, records an unsafe dock check and releases the trailer', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/field/warehouse/racks/${f.rack}`)
  await page.locator('[data-field-action-button="offload"]').click()
  await page.locator('[data-field-confirm="offload"] textarea').fill('Bays 1 and 2 emptied')
  await page.locator('[data-field-confirm-button="offload"]').click()
  await expect(page.getByText('Offloaded and isolated')).toBeVisible()

  await page.locator('[data-field-check="inspect"]').click()
  await page.locator('[data-all-yes]').click()
  await page.locator('[data-inspection-save]').click()
  await page.waitForURL(/racks\/[0-9a-f-]+\?done=/)
  await expect(result(page), 'the red damage still keeps it out of service').toHaveAttribute('data-result', 'out_of_service')

  await open(page, `/field/warehouse/docks/${f.dock}`)
  await page.locator('[data-field-check="dock"]').click()
  await page.locator('input[name="trailer_number"]').fill(`T-${RUN}`)
  for (const item of await page.locator('[data-dock-item]').all()) await item.locator('input[value="yes"]').check()
  await page.locator('input[name="dock_restraint"][value="no"]').check()
  await expect(page.locator('[data-dock-live-result]')).toHaveAttribute('data-dock-live-result', 'unsafe')
  await page.locator('[data-dock-check-save]').click()
  await page.waitForURL(/docks\/[0-9a-f-]+\?done=/)
  await expect(result(page)).toHaveAttribute('data-result', 'unsafe')

  const trailer = page.locator(`[data-field-trailer="T-${RUN}"]`)

  await expect(trailer).toContainText('NOT SAFE')
  await trailer.locator('[data-field-action-button="release"]').click()
  await trailer.locator('[data-field-confirm-button="release"]').click()
  await expect(trailer).toHaveCount(0)
  expect(psql(`select count(*) from public.forge_warehouse_dock_checks where dock_id = '${f.dock}' and result = 'unsafe' and released_at is not null;`)).toBe('1')
})

test('Production lines: an injury holds the line and the employee cannot release it', async ({ page }) => {
  await login(page)
  await open(page, '/field/manufacturing')
  await page.locator(`[data-field-line="${CODE}-LINE"]`).click()
  await expect(page.locator('[data-field-check="startup"]')).toHaveCount(0)
  await page.locator('[data-field-check="stop"]').click()
  await page.locator('select[name="category"]').selectOption('injury')
  await page.locator('textarea[name="description"]').fill(`${TAG} cut hand`)
  await expect(page.locator('[data-stop-holds]')).toBeVisible()
  await page.locator('[data-report-stop-save]').click()
  await page.waitForURL(/\?stop=/)
  await expect(status(page)).toHaveAttribute('data-status', 'safety_hold')
  await expect(result(page)).toContainText('safety hold')
  await expect(page.getByText('A manager must release this stop.')).toBeVisible()
  await expect(page.locator('[data-field-action-button="resume"]')).toHaveCount(0)

  for (const url of ['startup', 'changeover']) {
    await open(page, `/field/manufacturing/${f.line}/${url}`)
    await expect(page.getByTestId('field-not-allowed'), url).toBeVisible()
  }
})

test('Production lines: the admin releases the hold, a failed startup check holds the line, a good one starts it, and a changeover is recorded', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/field/manufacturing/${f.line}/changeover`)
  await expect(page.getByTestId('field-module-blocked')).toBeVisible()
  await open(page, `/field/manufacturing/${f.line}`)
  await page.locator('[data-field-action-button="resume"]').click()
  await page.locator('[data-field-confirm-button="resume"]').click()
  await expect(page.getByTestId('field-send-problem')).toContainText('Fill in the note')
  await page.locator('[data-field-confirm="resume"] textarea').fill('Guard refitted')
  await page.locator('[data-field-confirm-button="resume"]').click()
  await expect(status(page)).toHaveAttribute('data-status', 'active')

  const startup = async (guards, expected) => {
    await page.locator('[data-field-check="startup"]').click()
    await page.waitForURL('**/startup')
    if (await page.locator('select[name="shift"]').inputValue() === '') await page.locator('select[name="shift"]').selectOption('1')
    await page.locator('[data-all-yes]').click()
    if (!guards) await page.locator('input[name="check_guards"][value="no"]').check()
    await page.locator('[data-startup-save]').click()
    await page.waitForURL(/\?check=/)
    await expect(result(page)).toHaveAttribute('data-result', expected)
  }

  await startup(false, 'hold')
  await expect(status(page)).toHaveAttribute('data-status', 'safety_hold')
  await startup(true, 'pass')
  await expect(status(page)).toHaveAttribute('data-status', 'active')

  await page.locator('[data-field-check="changeover"]').click()
  await page.locator('input[name="to_product"]').fill(`${TAG} widgets`)
  await page.locator('input[name="energy_control"][value="not_needed"]').check()
  for (const name of ['guards_restored', 'tools_removed', 'first_piece_ok']) await page.locator(`input[name="${name}"]`).check()
  await page.locator('[data-changeover-save]').click()
  await page.waitForURL(url => url.pathname === `/field/manufacturing/${f.line}`)
  expect(psql(`select count(*) from public.forge_mfg_changeovers where line_id = '${f.line}' and to_product = '${TAG} widgets';`)).toBe('1')
})

test("records at a location the person isn't placed at are not listed and not found", async ({ page }) => {
  await login(page)

  for (const [url, attribute, suffix] of [
    ['/field/cranes', 'crane', 'AWAY-CRANE'],
    ['/field/cranes/rigging', 'rigging', 'AWAY-SLING'],
    ['/field/machines', 'machine', 'AWAY-PRESS'],
    ['/field/warehouse', 'rack', 'AWAY-RACK'],
    ['/field/manufacturing', 'line', 'AWAY-LINE']
  ]) {
    await open(page, url)
    await expect(page.locator(`[data-field-${attribute}^="${CODE}"]`).first(), url).toBeVisible()
    await expect(page.locator(`[data-field-${attribute}="${CODE}-${suffix}"]`), url).toHaveCount(0)
  }

  for (const url of [
    `/field/cranes/${f.away.crane}`,
    `/field/cranes/${f.away.crane}/inspect`,
    `/field/cranes/${f.away.crane}/defect`,
    `/field/cranes/rigging/${f.away.sling}`,
    `/field/machines/${f.away.machine}`,
    `/field/machines/${f.away.machine}/inspect`,
    `/field/warehouse/racks/${f.away.rack}`,
    `/field/warehouse/racks/${f.away.rack}/damage`,
    `/field/warehouse/docks/${f.away.dock}`,
    `/field/manufacturing/${f.away.line}`,
    `/field/manufacturing/${f.away.line}/stop`
  ])
    await notFound(page, url)
})

test("the crane's equipment page links to its checks, and My records lists what the person did", async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/field/equipment/${f.craneAsset}`)
  await expect(page.locator('[data-equipment-check="crane"]')).toHaveAttribute('href', `/field/cranes/${f.crane}`)

  await login(page)
  await open(page, '/field/me/records')
  await expect(page.locator(`[data-field-record="crane_check"][data-field-record-number="${CODE}-CRANE"]`)).toBeVisible()
  await expect(page.locator(`[data-field-record="machine_check"][data-field-record-number="${CODE}-PRESS"]`)).toBeVisible()
  await expect(page.locator(`[data-field-record="warehouse_check"][data-field-record-number="${CODE}-RACK"]`)).toBeVisible()
  await expect(page.locator('[data-field-record="line_check"]').filter({ hasText: TAG })).toBeVisible()
})

test.describe('tablet', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', viewport: { width: 820, height: 1180 } })

  test('every screen fits a phone and a tablet without sideways scrolling, and a tablet check is recorded', async ({ page }) => {
    await login(page, 'admin@forge2.local')

    for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
      await page.setViewportSize(viewport)

      for (const url of [
        '/field/cranes',
        '/field/cranes/rigging',
        `/field/cranes/${f.away.crane}/inspect`,
        `/field/cranes/rigging/${f.away.sling}`,
        `/field/machines/${f.away.machine}/inspect`,
        `/field/warehouse`,
        `/field/warehouse/racks/${f.away.rack}/inspect`,
        `/field/warehouse/racks/${f.away.rack}/damage`,
        `/field/warehouse/docks/${f.away.dock}/check`,
        `/field/manufacturing/${f.away.line}`,
        `/field/manufacturing/${f.away.line}/startup`,
        `/field/manufacturing/${f.away.line}/stop`,
        `/field/manufacturing/${f.away.line}/changeover`
      ]) {
        await open(page, url)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${url} at ${viewport.width}`).toBeLessThanOrEqual(0)
      }
    }

    await open(page, `/field/machines/${f.away.machine}/inspect`)

    const inspector = page.locator('select[name="inspector"]')

    if (!(await inspector.inputValue())) await inspector.selectOption({ index: 1 })
    await page.locator('[data-all-ok]').click()
    await page.getByRole('button', { name: 'Submit inspection' }).click()
    await page.waitForURL(/\?done=/)
    await expect(result(page)).toHaveAttribute('data-result', 'pass')

    const nav = await page.getByRole('navigation', { name: 'Field app' }).boundingBox()

    expect((await status(page).boundingBox()).x).toBeGreaterThanOrEqual(nav.x + nav.width)
  })
})

test('someone without the modules sees no tiles, no lists and no records', async ({ page }) => {
  psql(`insert into public.forge_user_permission_overrides (organization_id, user_id, permission_id, override_state, scope)
    select '${ORG}', '${EMPLOYEE}', id, 'deny', null from public.forge_permission_registry where permission_key ~ '${PERMISSION}'
    on conflict (organization_id, user_id, permission_id) do update set override_state = 'deny';`)
  await login(page)
  await open(page, '/field')
  await expect(page.locator('[data-field-action="report"]')).toBeVisible()

  for (const key of ['cranes', 'machines', 'warehouse', 'manufacturing']) {
    await expect(page.locator(`[data-field-action="${key}"]`), key).toHaveCount(0)
    await open(page, `/field/${key}`)
    await expect(page.getByTestId('field-not-allowed'), key).toBeVisible()
    await open(page, '/field')
  }

  await open(page, '/field/cranes/rigging')
  await expect(page.getByTestId('field-not-allowed')).toBeVisible()
  for (const url of [`/field/cranes/${f.crane}`, `/field/machines/${f.machine}/inspect`, `/field/warehouse/racks/${f.rack}`, `/field/warehouse/docks/${f.dock}`, `/field/manufacturing/${f.line}`]) await notFound(page, url)
})
