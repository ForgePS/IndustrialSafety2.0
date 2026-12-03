/**
 * Port slice 20 (agent A, cranes and rigging) browser checks: adding a crane (new equipment and existing equipment),
 * editing it, settings and a company checklist item, a passing shift inspection (the company item is required), a
 * failing critical shift inspection that takes the crane out of service, return to service refused while the critical
 * defect is open and allowed once it is repaired (recorded as maintenance), a periodic inspection entered for a past
 * date that moves the due date, incident links, rigging (add, duplicate tag refused, a failing inspection removes it,
 * returned after repair, destroyed), the archived checklist item leaving the form, and a view-only employee who sees
 * no manage actions. Everything is tagged "PW-S20A" and removed after (as supabase_admin in replica mode, children first).
 *
 * Run (from apps/web): playwright test tests/port-s20-cranes.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { test, expect: baseExpect } = require('@playwright/test')

// The dev server can be slow under load; server actions and refreshes get more time than the default 5 s.
const expect = baseExpect.configure({ timeout: 20000 })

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
const ADMIN = '20000000-0000-4000-8000-000000000001'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const TAG = 'PW-S20A'
const RUN = Date.now().toString().slice(-6)
const CRANE = `${TAG} Bridge ${RUN}`
const EXISTING = `${TAG} Hoist ${RUN}`
const ITEM = `${TAG} Festoon cable clear ${RUN}`
const SLING = `${TAG}-WS-${RUN}`
const LATCH = 'Hook safety latch present and closes'
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(240000)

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

/** Call an RPC as the service role; returns { data } or { error } (the database's message). */
const rpc = async (name, params) => {
  const response = await fetch(API_URL + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  })
  const text = await response.text()

  if (!response.ok) return { error: JSON.parse(text).message }

  return { data: text ? JSON.parse(text) : null }
}

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

async function login(page, email) {
  await page.context().clearCookies()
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

const craneRow = async id => (await rest(`forge_cranes?id=eq.${id}&select=*,forge_assets(*)`))[0]

/** A date n days before today in the company's time zone (the pages and actions use it). */
const daysAgo = days => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - days * 86400_000))

const answer = (form, label, value) => form.locator(`[data-inspection-item="${label}"] input[type="radio"][value="${value}"]`)

/** Open the shift inspection form for the main crane and pick the fixture inspector. */
const startShift = async page => {
  await open(page, `/cranes/${fixture.craneId}/inspect?kind=frequent`)
  const form = page.locator('[data-inspection-form="frequent"]')

  await form.locator('select[name="inspector"]').selectOption(fixture.inspectorId)
  await expect(form.locator('fieldset').first()).toBeEnabled()

  return form
}

test.beforeAll(async () => {
  fixture.settingsBefore = (await rest(`forge_crane_settings?organization_id=eq.${ORG}&select=*`))[0] || null
  const [inspector] = await rest('forge_personnel', {
    method: 'POST',
    body: [{ organization_id: ORG, first_name: TAG, last_name: `Inspector ${RUN}`, location_id: LOCATION, employment_status: 'active' }]
  })

  fixture.inspectorId = inspector.id
  fixture.inspectorName = `${TAG} Inspector ${RUN}`
  const [asset] = await rest('forge_assets', {
    method: 'POST',
    body: { organization_id: ORG, asset_number: `${TAG}-${RUN}`, asset_type: 'equipment', name: EXISTING, status: 'active', location_id: LOCATION, created_by: ADMIN }
  })

  fixture.existingAssetId = asset.id
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s20a_assets on commit drop as select id from public.forge_assets where organization_id = '${ORG}' and (name like '${TAG}%' or asset_number like '${TAG}%');
    create temp table s20a_cranes on commit drop as select id from public.forge_cranes where asset_id in (select id from s20a_assets);
    create temp table s20a_rigging on commit drop as select id from public.forge_rigging_items where organization_id = '${ORG}' and tag_number like '${TAG}%';
    create temp table s20a_people on commit drop as select id from public.forge_personnel where organization_id = '${ORG}' and first_name = '${TAG}';
    delete from public.forge_crane_incident_links where crane_id in (select id from s20a_cranes) or rigging_item_id in (select id from s20a_rigging);
    delete from public.forge_lift_plan_rigging where rigging_item_id in (select id from s20a_rigging);
    delete from public.forge_crane_activity where crane_id in (select id from s20a_cranes) or rigging_item_id in (select id from s20a_rigging);
    delete from public.forge_crane_notice_log where subject_id in (select id from s20a_cranes union select id from s20a_rigging);
    delete from public.forge_rigging_inspections where rigging_item_id in (select id from s20a_rigging);
    delete from public.forge_rigging_items where id in (select id from s20a_rigging);
    delete from public.forge_crane_defects where crane_id in (select id from s20a_cranes);
    delete from public.forge_crane_inspections where crane_id in (select id from s20a_cranes) or inspector_personnel_id in (select id from s20a_people);
    delete from public.forge_cranes where id in (select id from s20a_cranes);
    delete from public.forge_asset_maintenance where asset_id in (select id from s20a_assets);
    delete from public.forge_asset_meter_readings where asset_id in (select id from s20a_assets);
    delete from public.forge_asset_status_history where asset_id in (select id from s20a_assets);
    delete from public.forge_asset_activity where asset_id in (select id from s20a_assets);
    delete from public.forge_asset_assignments where asset_id in (select id from s20a_assets);
    delete from public.forge_assets where id in (select id from s20a_assets);
    delete from public.forge_crane_inspection_items where organization_id = '${ORG}' and label like '${TAG}%';
    delete from public.forge_personnel_employment_events where personnel_id in (select id from s20a_people);
    delete from public.forge_personnel where id in (select id from s20a_people);
    commit;`)
  if (fixture.settingsBefore !== undefined) {
    if (fixture.settingsBefore) {
      const { organization_id: _org, ...row } = fixture.settingsBefore

      await rest(`forge_crane_settings?organization_id=eq.${ORG}`, { method: 'PATCH', body: row }).catch(() => {})
    } else {
      await rest(`forge_crane_settings?organization_id=eq.${ORG}`, { method: 'DELETE' }).catch(() => {})
    }
  }
})

test('settings and a company checklist item', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/settings')
  const form = page.locator('[data-crane-settings-form]')

  await form.locator('input[name="expiry_notice_days"]').fill('45')
  await form.locator('input[name="rigging_inspection_months"]').fill('12')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect.poll(async () => (await rest(`forge_crane_settings?organization_id=eq.${ORG}&select=expiry_notice_days`))[0]?.expiry_notice_days).toBe(45)

  const list = page.locator('[data-crane-checklist]')
  const builtIn = list.locator(`[data-checklist-item="${LATCH}"]`)

  await expect(builtIn).toContainText('built in')
  await expect(builtIn.getByRole('button')).toHaveCount(0)
  const add = page.locator('[data-add-checklist-item]')

  await add.locator('input[name="itemLabel"]').fill(ITEM)
  await add.locator('select[name="itemKind"]').selectOption('frequent')
  await add.locator('input[name="itemGroup"][value="overhead"]').check()
  await add.locator('input[name="itemCritical"]').uncheck()
  await add.getByRole('button', { name: 'Add item' }).click()
  const item = list.locator(`[data-checklist-item="${ITEM}"]`)

  await expect(item).toContainText('company, not critical, Overhead')
  const [row] = await rest(`forge_crane_inspection_items?organization_id=eq.${ORG}&label=eq.${encodeURIComponent(ITEM)}&select=*`)

  expect(row).toMatchObject({ kind: 'frequent', critical: false, allow_na: false, crane_groups: ['overhead'], archived_at: null })
  fixture.itemId = row.id
})

test('add a crane as new equipment, then edit it', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/list')
  await page.locator('[data-new-crane]').click()
  await page.waitForURL(/\/cranes\/new$/)
  const form = page.locator('[data-crane-form="new"]')

  await form.locator('input[name="name"]').fill(CRANE)
  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="manufacturer"]').fill('Demag')
  await form.locator('select[name="crane_type"]').selectOption('overhead_bridge')
  await expect(form.locator('[data-crane-group]')).toContainText('OSHA 1910.179')
  await form.locator('input[name="rated_capacity_lb"]').fill('10000')
  await form.locator('select[name="control_type"]').selectOption('pendant')
  // The last periodic inspection, 350 days ago: due in about two weeks.
  await form.locator('input[name="periodic_inspected_on"]').fill(daysAgo(350))
  await form.getByRole('button', { name: 'Add crane' }).click()
  await page.waitForURL(/\/cranes\/[0-9a-f-]{36}$/)
  fixture.craneId = page.url().split('/').pop()

  const saved = await craneRow(fixture.craneId)

  expect(saved.forge_assets.asset_type).toBe('crane')
  expect(saved.forge_assets.location_id).toBe(LOCATION)
  expect(saved).toMatchObject({ crane_type: 'overhead_bridge', rated_capacity_lb: 10000, control_type: 'pendant', periodic_inspected_on: daysAgo(350) })
  fixture.assetId = saved.asset_id
  await expect(page.locator('[data-crane-summary]')).toContainText('Overhead bridge crane · 10,000 lb')
  await expect(page.locator('[data-crane-status]')).toHaveText('In service')
  await expect(page.locator('[data-periodic-standing] [data-due-standing]')).toHaveAttribute('data-due-standing', 'due_soon')
  await expect(page.locator('[data-crane-history]')).toContainText('Crane added')

  await page.getByRole('link', { name: 'Edit' }).click()
  await page.waitForURL(/\/edit$/)
  const edit = page.locator('[data-crane-form="edit"]')

  await expect(edit.locator('input[name="periodic_inspected_on"]')).toHaveCount(0)
  await expect(edit.locator('[data-periodic-readonly]')).toContainText('Record a periodic inspection to change it.')
  await edit.locator('input[name="model"]').fill('EKKE 10t')
  await edit.locator('input[name="span_ft"]').fill('60')
  await edit.getByRole('button', { name: 'Save' }).click()
  await page.waitForURL(/\/cranes\/[0-9a-f-]{36}$/)
  await expect(page.locator('[data-crane-page]')).toContainText('EKKE 10t')
  await expect(page.locator('[data-crane-history]')).toContainText('Crane details edited')
  const edited = await craneRow(fixture.craneId)

  expect(edited.forge_assets.model).toBe('EKKE 10t')
  expect(Number(edited.span_ft)).toBe(60)
  expect(edited.periodic_inspected_on).toBe(daysAgo(350))

  // The equipment record points back to the crane.
  await page.locator('[data-asset-link]').click()
  await page.waitForURL(new RegExp(`/assets/${saved.asset_id}$`))
  await expect(page.locator('[data-asset-crane]')).toContainText('This is a crane')
})

test('set up existing equipment as a crane', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/new')
  await page.locator('[data-existing-equipment]').click()
  await page.waitForURL(/existing=1/)
  const form = page.locator('[data-crane-form="existing"]')

  await expect(form.locator('input[name="name"]')).toHaveCount(0)
  await form.locator('select[name="asset_id"]').selectOption(fixture.existingAssetId)
  await form.locator('select[name="crane_type"]').selectOption('jib')
  await form.locator('input[name="rated_capacity_lb"]').fill('2000')
  await form.getByRole('button', { name: 'Set up as a crane' }).click()
  await page.waitForURL(/\/cranes\/[0-9a-f-]{36}$/)
  fixture.existingCraneId = page.url().split('/').pop()
  const saved = await craneRow(fixture.existingCraneId)

  expect(saved.asset_id).toBe(fixture.existingAssetId)
  expect(saved.forge_assets.asset_type).toBe('crane')
  await expect(page.locator('[data-crane-summary]')).toContainText('Jib crane · 2,000 lb')
  await expect(page.locator('[data-periodic-standing]')).toHaveAttribute('data-periodic-standing', 'none')

  // It is no longer offered.
  await open(page, '/cranes/new?existing=1')
  await expect(page.locator(`[data-crane-form="existing"] select[name="asset_id"] option[value="${fixture.existingAssetId}"]`)).toHaveCount(0)

  await open(page, '/cranes/list?type=jib&q=' + encodeURIComponent(EXISTING))
  await expect(page.locator(`[data-crane-row="${EXISTING}"]`)).toBeVisible()
  await open(page, '/cranes/list?type=gantry&q=' + encodeURIComponent(EXISTING))
  await expect(page.locator('[data-crane-row]')).toHaveCount(0)
})

test('a shift inspection: the company item is required, N/A only where allowed, a defect needs a note, then a pass', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  const form = await startShift(page)

  await expect(form.locator(`[data-inspection-item="${ITEM}"]`)).toBeVisible()
  // Overhead crane: runway and pendant items, no outrigger item.
  await expect(form.locator('[data-inspection-item^="Pendant / remote"]')).toHaveCount(1)
  await expect(form.locator('[data-inspection-item^="Outriggers / stabilizers"]')).toHaveCount(0)
  await expect(answer(form, ITEM, 'na')).toHaveCount(0)
  await expect(answer(form, LATCH, 'na')).toHaveCount(1)

  // The database refuses the inspection without the company item.
  const items = await rest(`forge_crane_inspection_items?or=(organization_id.is.null,organization_id.eq.${ORG})&archived_at=is.null&kind=eq.frequent&select=id,label,crane_groups`)
  const applicable = items.filter(item => !item.crane_groups || item.crane_groups.includes('overhead'))
  const refused = await rpc('forge_crane_record_inspection', {
    p_organization_id: ORG,
    p_crane_id: fixture.craneId,
    p_kind: 'frequent',
    p_actor_user_id: ADMIN,
    p_inspector_personnel_id: fixture.inspectorId,
    p_inspector_name: null,
    p_inspected_on: null,
    p_answers: applicable.filter(item => item.label !== ITEM).map(item => ({ item_id: item.id, answer: 'ok' }))
  })

  expect(refused.error).toBe(`Answer every item: "${ITEM}" is missing.`)

  await form.locator('[data-all-ok]').click()
  await answer(form, LATCH, 'defect').check()
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await expect(form.locator('[data-inspection-error]')).toHaveText(`Describe the defect for "${LATCH}".`)
  await answer(form, LATCH, 'na').check()
  await expect(form.locator('[data-inspection-preview]')).toContainText('will pass')
  await form.locator('textarea[name="notes"]').fill('Start of first shift.')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(/\/cranes\/inspections\/[0-9a-f-]{36}$/)
  fixture.passId = page.url().split('/').pop()
  await expect(page.locator('[data-inspection-outcome]')).toHaveAttribute('data-inspection-outcome', 'pass')
  await expect(page.locator('[data-inspection-inspector]')).toContainText(fixture.inspectorName)
  await expect(page.locator(`[data-inspection-answer="${LATCH}"]`)).toContainText('N/A')
  await expect(page.locator('[data-inspection-print]')).toContainText('Crane Shift (frequent) inspection')
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible()

  const [row] = await rest(`forge_crane_inspections?id=eq.${fixture.passId}&select=*`)

  expect(row).toMatchObject({ kind: 'frequent', result: 'pass', took_out_of_service: false, inspector_personnel_id: fixture.inspectorId, performed_by_user_id: ADMIN })

  await open(page, '/cranes/' + fixture.craneId)
  await expect(page.locator('[data-shift-standing]')).toHaveAttribute('data-shift-standing', 'done')
})

test('a failing critical shift inspection takes the crane out of service; it returns only after the defect is repaired', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  const form = await startShift(page)

  await form.locator('[data-all-ok]').click()
  await answer(form, LATCH, 'defect').check()
  await form.getByLabel('Describe the defect: ' + LATCH).fill('Latch spring broken')
  await expect(form.locator('[data-inspection-preview]')).toContainText('will be taken out of service')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(/\/cranes\/inspections\/[0-9a-f-]{36}$/)
  await expect(page.locator('[data-inspection-outcome]')).toHaveAttribute('data-inspection-outcome', 'out-of-service')
  expect((await craneRow(fixture.craneId)).forge_assets.status).toBe('out_of_service')

  await open(page, '/cranes/' + fixture.craneId)
  await expect(page.locator('[data-out-of-service-banner]')).toContainText('OUT OF SERVICE')
  await expect(page.locator('[data-out-of-service-reason]')).toContainText(`Shift inspection failed: ${LATCH}`)
  await expect(page.locator(`[data-defect-row="${LATCH}"]`)).toContainText('Critical')
  await expect(page.locator('[data-start-inspection]')).toHaveCount(0)

  // The inspection page says so before anything is filled in.
  await open(page, `/cranes/${fixture.craneId}/inspect?kind=frequent`)
  await expect(page.locator('[data-inspection-blocked]')).toContainText('OUT OF SERVICE')
  await expect(page.locator('[data-inspection-form]')).toHaveCount(0)

  // The overview lists it with its reason, and the open critical defect.
  await open(page, '/cranes')
  await expect(page.locator(`[data-overview-section="out-of-service"] [data-overview-crane="${CRANE}"]`)).toContainText(`Shift inspection failed: ${LATCH}`)
  await expect(page.locator('[data-overview-section="critical-defects"]')).toContainText('Latch spring broken')
  await expect(page.locator(`[data-overview-section="periodic"] [data-overview-crane="${EXISTING}"]`)).toContainText('No inspection on record')

  // Returning it to service is refused while the critical defect is open.
  await open(page, '/cranes/' + fixture.craneId)
  await page.locator('[data-crane-action="return"]').click()
  await expect(page.locator('[data-crane-dialog="return"]')).toContainText('open critical defect')
  await page.locator('[data-crane-confirm]').click()
  await expect(page.getByText(`This crane has an open critical defect (${LATCH}).`).first()).toBeVisible()
  await page.keyboard.press('Escape')
  expect((await craneRow(fixture.craneId)).forge_assets.status).toBe('out_of_service')

  // Close it as repaired, recorded as maintenance.
  await page.locator(`[data-defect-row="${LATCH}"] [data-defect-close]`).click()
  const dialog = page.locator('[data-defect-dialog]')

  await expect(dialog.locator('input[name="recordRepair"]')).toBeChecked()
  await dialog.locator('textarea[name="resolutionNote"]').fill('Replaced the latch spring')
  await dialog.locator('[data-defect-confirm]').click()
  await expect(page.locator(`[data-defect-row="${LATCH}"]`)).toHaveCount(0)
  const [defect] = await rest(`forge_crane_defects?crane_id=eq.${fixture.craneId}&item_label=eq.${encodeURIComponent(LATCH)}&select=*`)

  expect(defect).toMatchObject({ status: 'repaired', resolution_note: 'Replaced the latch spring' })
  expect(defect.maintenance_id).toBeTruthy()
  const [maintenance] = await rest(`forge_asset_maintenance?id=eq.${defect.maintenance_id}&select=*`)

  expect(maintenance).toMatchObject({ maintenance_type: 'corrective', status: 'completed', corrective_action: 'Replaced the latch spring' })

  await page.locator('[data-crane-action="return"]').click()
  await page.locator('[data-crane-dialog="return"] textarea[name="reason"]').fill('Latch tested OK')
  await page.locator('[data-crane-confirm]').click()
  await expect(page.locator('[data-out-of-service-banner]')).toHaveCount(0)
  await expect(page.locator('[data-crane-status]')).toHaveText('In service')
  await expect(page.locator('[data-crane-history]')).toContainText('Returned to service')

  await open(page, '/cranes/defects?status=closed')
  await expect(page.locator(`[data-defect-row="${LATCH}"]`).first()).toContainText('Recorded as maintenance')
})

test('a periodic inspection entered for a past date moves the due date', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/' + fixture.craneId)
  await page.locator('[data-record-periodic]').click()
  await page.waitForURL(/kind=periodic/)
  const form = page.locator('[data-inspection-form="periodic"]')

  // Periodic items only; no shift items.
  await expect(form.locator('[data-inspection-item^="Structural members"]')).toHaveCount(1)
  await expect(form.locator(`[data-inspection-item="${ITEM}"]`)).toHaveCount(0)
  await expect(form.locator('input[name="inspectedOn"]')).toHaveAttribute('min', daysAgo(90))
  await form.locator('input[name="inspectorName"]').fill(`${TAG} Third Party`)
  await form.locator('input[name="inspectorCompany"]').fill('Acme Crane Inspections')
  await form.locator('input[name="certificateNumber"]').fill('ACI-2026-0042')
  await form.locator('input[name="inspectedOn"]').fill(daysAgo(10))
  await form.locator('[data-all-ok]').click()
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(/\/cranes\/inspections\/[0-9a-f-]{36}$/)
  await expect(page.locator('[data-inspection-outcome]')).toHaveAttribute('data-inspection-outcome', 'pass')
  await expect(page.locator('[data-inspection-inspector]')).toContainText('Acme Crane Inspections')
  await expect(page.locator('[data-inspection-print]')).toContainText('ACI-2026-0042')

  expect((await craneRow(fixture.craneId)).periodic_inspected_on).toBe(daysAgo(10))
  await open(page, '/cranes/' + fixture.craneId)
  await expect(page.locator('[data-periodic-standing]')).toHaveAttribute('data-periodic-standing', 'current')

  await open(page, `/cranes/inspections?crane=${fixture.craneId}&kind=periodic`)
  await expect(page.locator(`[data-inspection-row="${CRANE}"]`)).toHaveCount(1)
  await open(page, `/cranes/inspections?crane=${fixture.craneId}&kind=frequent&result=fail`)
  await expect(page.locator(`[data-inspection-row="${CRANE}"]`)).toHaveCount(1)
})

test('incident links on a crane', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/' + fixture.craneId)
  const panel = page.locator('[data-crane-incident-links="crane_id"]')

  await expect(panel).toContainText('No incidents linked.')
  await panel.locator('select[name="incidentId"]').selectOption({ index: 1 })
  await panel.locator('input[name="note"]').fill(`${TAG} near miss`)
  await panel.getByRole('button', { name: 'Link incident' }).click()
  await expect(panel.locator('[data-incident-link]')).toHaveCount(1)
  await expect(panel).toContainText(`${TAG} near miss`)
  const links = await rest(`forge_crane_incident_links?crane_id=eq.${fixture.craneId}&select=*`)

  expect(links).toHaveLength(1)
  expect(links[0]).toMatchObject({ rigging_item_id: null, lift_plan_id: null, qualification_id: null, created_by: ADMIN })
  await panel.locator('[data-remove-incident-link]').click()
  await expect.poll(async () => (await rest(`forge_crane_incident_links?crane_id=eq.${fixture.craneId}&select=id`)).length, { timeout: 60000 }).toBe(0)
  await expect(panel.locator('[data-incident-link]')).toHaveCount(0, { timeout: 60000 })
  await expect(page.locator('[data-crane-history]')).toContainText('Removed the link to incident')
})

test('rigging: add, a failing inspection removes it, it returns after repair, then it is destroyed', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/rigging')
  await page.locator('[data-new-rigging]').click()
  await page.waitForURL(/\/cranes\/rigging\/new$/)
  const form = page.locator('[data-rigging-form="new"]')

  await form.locator('input[name="tag_number"]').fill(SLING)
  await form.locator('select[name="item_type"]').selectOption('web_sling')
  await form.locator('input[name="wll_lb"]').fill('3200')
  await form.locator('input[name="length_ft"]').fill('8')
  // Shared gear (no location), last inspected over a year ago.
  await expect(form.locator('select[name="location_id"]')).toHaveValue('')
  await form.locator('input[name="last_inspected_on"]').fill(daysAgo(400))
  await form.getByRole('button', { name: 'Add rigging' }).click()
  await page.waitForURL(/\/cranes\/rigging\/[0-9a-f-]{36}$/)
  fixture.riggingId = page.url().split('/').pop()
  const [saved] = await rest(`forge_rigging_items?id=eq.${fixture.riggingId}&select=*`)

  expect(saved).toMatchObject({ category: 'sling', status: 'in_service', location_id: null, wll_lb: 3200, last_inspected_on: daysAgo(400) })
  await expect(page.locator('[data-rigging-summary]')).toContainText('Synthetic web sling · 3,200 lb vertical')
  await expect(page.locator('[data-rigging-due]')).toHaveAttribute('data-rigging-due', 'overdue')
  await expect(page.locator('[data-capacity-row="choker"] [data-capacity-angle="90"]')).toHaveText('2,400 lb')
  await expect(page.locator('[data-capacity-row="basket"] [data-capacity-angle="60"]')).toHaveText('5,542 lb')
  await expect(page.locator('[data-capacity-row="vertical"] [data-capacity-angle="45"]')).toHaveText('2,262 lb')

  // The tag is unique in the company, whatever its case.
  await open(page, '/cranes/rigging/new')
  const again = page.locator('[data-rigging-form="new"]')

  await again.locator('input[name="tag_number"]').fill(SLING.toLowerCase())
  await again.locator('select[name="item_type"]').selectOption('shackle')
  await again.locator('input[name="wll_lb"]').fill('6500')
  await again.getByRole('button', { name: 'Add rigging' }).click()
  await expect(page.getByText('is already used by another rigging item').first()).toBeVisible()
  await expect(page).toHaveURL(/\/cranes\/rigging\/new$/)

  await open(page, '/cranes/rigging?location=shared&due=overdue&q=' + encodeURIComponent(SLING))
  await expect(page.locator(`[data-rigging-row="${SLING}"] [data-rigging-location]`)).toHaveText('Shared')
  await open(page, '/cranes/rigging?category=hardware&q=' + encodeURIComponent(SLING))
  await expect(page.locator('[data-rigging-row]')).toHaveCount(0)

  // A failing inspection removes it from service.
  await open(page, '/cranes/rigging/' + fixture.riggingId)
  await page.locator('[data-rigging-action="inspect"]').click()
  const dialog = page.locator('[data-rigging-dialog="inspect"]')

  await dialog.locator('input[name="finding"][value="red_core"]').check()
  await expect(dialog.locator('input[name="riggingResult"][value="fail"]')).toBeChecked()
  await dialog.locator('input[name="inspectorName"]').fill(`${TAG} Rigger`)
  await dialog.locator('textarea[name="inspectionNotes"]').fill('Red yarns at the eye')
  await page.locator('[data-rigging-confirm]').click()
  await expect(page.locator('[data-rigging-banner="removed"]')).toContainText('REMOVED FROM SERVICE')
  await expect(page.locator('[data-rigging-status]')).toHaveText('Removed from service')
  await expect(page.locator('[data-rigging-inspection="fail"]')).toContainText('Red warning yarns showing')
  await open(page, '/cranes')
  await expect(page.locator(`[data-overview-section="rigging"] [data-overview-rigging="${SLING}"]`)).toContainText('Removed from service')

  // A pass returns it only with "return to service" ticked and a note on the repair.
  await open(page, '/cranes/rigging/' + fixture.riggingId)
  await page.locator('[data-rigging-action="inspect"]').click()
  await dialog.locator('input[name="inspectorName"]').fill(`${TAG} Rigger`)
  await page.locator('[data-rigging-confirm]').click()
  await expect(page.getByText('This item is removed from service. Tick "return to service" if it was repaired and proof tested.').first()).toBeVisible()
  await dialog.locator('input[name="returnToService"]').check()
  await dialog.locator('textarea[name="inspectionNotes"]').fill('Re-sewn and proof tested by the manufacturer')
  await page.locator('[data-rigging-confirm]').click()
  await expect(page.locator('[data-rigging-banner]')).toHaveCount(0)
  await expect(page.locator('[data-rigging-status]')).toHaveText('In service')
  await expect(page.locator('[data-rigging-due]')).toHaveAttribute('data-rigging-due', 'current')
  await expect(page.locator('[data-rigging-history]')).toContainText('Inspection passed; returned to service')

  // Destroyed: kept on record, no more actions.
  await page.locator('[data-rigging-action="destroy"]').click()
  await page.locator('[data-rigging-dialog="destroy"] textarea[name="reason"]').fill('Cut during a lift')
  await page.locator('[data-rigging-confirm]').click()
  await expect(page.locator('[data-rigging-banner="destroyed"]')).toContainText('Cut during a lift')
  await expect(page.locator('[data-rigging-action]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0)
  const [destroyed] = await rest(`forge_rigging_items?id=eq.${fixture.riggingId}&select=status`)

  expect(destroyed.status).toBe('destroyed')
  await open(page, '/cranes/rigging?q=' + encodeURIComponent(SLING))
  await expect(page.locator('[data-rigging-row]')).toHaveCount(0)
  await open(page, '/cranes/rigging?status=destroyed&q=' + encodeURIComponent(SLING))
  await expect(page.locator(`[data-rigging-row="${SLING}"]`)).toBeVisible()
})

test('an archived company checklist item leaves the form', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/settings')
  const item = page.locator(`[data-crane-checklist] [data-checklist-item="${ITEM}"]`)

  await item.getByRole('button', { name: 'Archive' }).click()
  await expect(item).toContainText('archived')
  const [row] = await rest(`forge_crane_inspection_items?id=eq.${fixture.itemId}&select=archived_at`)

  expect(row.archived_at).toBeTruthy()
  await open(page, `/cranes/${fixture.craneId}/inspect?kind=frequent`)
  await expect(page.locator('[data-inspection-form="frequent"]')).toBeVisible()
  await expect(page.locator(`[data-inspection-item="${ITEM}"]`)).toHaveCount(0)
})

test('a view-only employee sees no manage actions', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/cranes/' + fixture.craneId)
  await expect(page.locator('[data-crane-page]')).toBeVisible()
  await expect(page.locator('[data-crane-action="out"]')).toHaveCount(0)
  await expect(page.locator('[data-crane-action="return"]')).toHaveCount(0)
  await expect(page.locator('[data-record-periodic]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0)
  await expect(page.locator('[data-incident-link-form]')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Cranes & Rigging' }).getByRole('link', { name: 'Settings' })).toHaveCount(0)

  // The shift inspection is for themselves only.
  await open(page, `/cranes/${fixture.craneId}/inspect?kind=frequent`)
  await expect(page.locator('[data-inspection-inspector]')).toContainText('Forge Demo User')
  await expect(page.locator('select[name="inspector"]')).toHaveCount(0)

  await open(page, '/cranes/defects?status=closed')
  await expect(page.locator(`[data-defect-row="${LATCH}"]`).first()).toBeVisible()
  await open(page, '/cranes/defects')
  await expect(page.locator('[data-defect-close]')).toHaveCount(0)
  await open(page, '/cranes/list')
  await expect(page.locator('[data-new-crane]')).toHaveCount(0)
  await open(page, '/cranes/rigging?status=destroyed&q=' + encodeURIComponent(SLING))
  await expect(page.locator(`[data-rigging-row="${SLING}"]`)).toBeVisible()
  await expect(page.locator('[data-new-rigging]')).toHaveCount(0)

  await open(page, '/cranes/settings')
  await expect(page).not.toHaveURL(/\/cranes\/settings/)
  await open(page, '/cranes/new')
  await expect(page).not.toHaveURL(/\/cranes\/new/)
  await open(page, `/cranes/${fixture.craneId}/edit`)
  await expect(page).not.toHaveURL(/\/edit$/)
  await open(page, `/cranes/${fixture.craneId}/inspect?kind=periodic`)
  await expect(page).not.toHaveURL(/kind=periodic/)
  await open(page, '/cranes/rigging/new')
  await expect(page.locator('[data-rigging-form]')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Rigging', exact: true })).toBeVisible()
})
