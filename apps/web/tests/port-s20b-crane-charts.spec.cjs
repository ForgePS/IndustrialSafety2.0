/**
 * Port slice 20 follow-up browser checks: crane load charts and tandem (two-crane) lifts.
 *
 * A load chart is added to a mobile crane (a capacity that rises with the radius is shown as a problem first), edited,
 * archived and restored; a lift plan picks the chart and its capacity is filled from the chart at the radius (and
 * marked off the chart beyond it), with the % in the live panel; the saved plan's page shows the chart. A tandem lift
 * with two overhead bridge cranes shows each crane's share, load and %, and the tandem-limit problem when the share is
 * uneven; the multi-crane box is checked and locked. The tandem limit setting saves.
 *
 * The company's crane settings row is saved first and put back after. Everything else is tagged "PW-S20C <run>" and
 * removed after (as supabase_admin in replica mode, children first).
 *
 * Run (from apps/web): playwright test tests/port-s20b-crane-charts.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { test, expect: baseExpect } = require('@playwright/test')

const expect = baseExpect.configure({ timeout: 20000 })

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
const ADMIN = '20000000-0000-4000-8000-000000000001'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const TAG = 'PW-S20C'
const RUN = Date.now().toString().slice(-6)
const LAST = `${TAG} ${RUN}`
const CHART = `${LAST} Main boom 60 ft, outriggers out`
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

  if (!response.ok) return { error: text, status: response.status }

  return text ? JSON.parse(text) : null
}

const rpc = (name, body) => rest('rpc/' + name, { method: 'POST', body })

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)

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

const createCrane = async (name, data) => {
  const id = await rpc('forge_crane_create', {
    p_organization_id: ORG,
    p_actor_user_id: ADMIN,
    p_data: { name: `${LAST} ${name}`, location_id: LOCATION, periodic_inspected_on: shift(-30), ...data }
  })

  if (id?.error) throw new Error(id.error)

  return id
}

const planRow = async id => (await rest(`forge_lift_plans?id=eq.${id}&select=*`))[0]

const chartRow = async name =>
  (await rest(`forge_crane_load_charts?crane_id=eq.${fixture.mobileId}&name=eq.${encodeURIComponent(name)}&select=*,forge_crane_load_chart_points(radius_ft,capacity_lb)`))[0]

const points = row => row.forge_crane_load_chart_points.map(point => [Number(point.radius_ft), Number(point.capacity_lb)]).sort((a, b) => a[0] - b[0])

test.beforeAll(async () => {
  fixture.dbToday = psql('select current_date;').trim()
  fixture.savedSettings = psql(`select row_to_json(s) from public.forge_crane_settings s where organization_id = '${ORG}';`).trim()
  // Known settings for the run: the default tandem limit (75%) and critical lifts from 75%.
  psql(`delete from public.forge_crane_settings where organization_id = '${ORG}';
    insert into public.forge_crane_settings (organization_id) values ('${ORG}');`)

  fixture.mobileId = await createCrane('Mobile crane', { crane_type: 'rough_terrain', rated_capacity_lb: 60000, max_radius_ft: 100, boom_length_ft: 60 })
  fixture.bridgeA = await createCrane('Bridge A', { crane_type: 'overhead_bridge', rated_capacity_lb: 10000, span_ft: 60 })
  fixture.bridgeB = await createCrane('Bridge B', { crane_type: 'overhead_bridge', rated_capacity_lb: 10000, span_ft: 60 })

  const people = await rest('forge_personnel', {
    method: 'POST',
    body: ['Ada', 'Ben'].map((first, index) => ({ organization_id: ORG, first_name: first, last_name: LAST, employee_number: `S20C-${RUN}-${index + 1}`, employment_status: 'active', location_id: LOCATION }))
  })

  if (people.error) throw new Error(people.error)
  for (const row of people) fixture[row.first_name] = row.id
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s20c_cranes on commit drop as select c.id, c.asset_id from public.forge_cranes c join public.forge_assets a on a.id = c.asset_id where a.organization_id = '${ORG}' and a.name like '${LAST}%';
    create temp table s20c_charts on commit drop as select id from public.forge_crane_load_charts where crane_id in (select id from s20c_cranes);
    create temp table s20c_plans on commit drop as select id from public.forge_lift_plans where organization_id = '${ORG}' and title like '${LAST}%';
    create temp table s20c_people on commit drop as select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${LAST}';
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where source_module = 'cranes' and resource_id in (select id from s20c_plans));
    delete from public.forge_notification_events where source_module = 'cranes' and resource_id in (select id from s20c_plans);
    delete from public.forge_lift_plan_rigging where lift_plan_id in (select id from s20c_plans);
    delete from public.forge_crane_activity where crane_id in (select id from s20c_cranes) or lift_plan_id in (select id from s20c_plans);
    delete from public.forge_lift_plans where id in (select id from s20c_plans);
    delete from public.forge_crane_load_chart_points where load_chart_id in (select id from s20c_charts);
    delete from public.forge_crane_load_charts where id in (select id from s20c_charts);
    delete from public.forge_crane_notice_log where subject_id in (select id from s20c_cranes);
    delete from public.forge_crane_inspections where crane_id in (select id from s20c_cranes);
    delete from public.forge_cranes where id in (select id from s20c_cranes);
    delete from public.forge_asset_status_history where asset_id in (select asset_id from s20c_cranes);
    delete from public.forge_asset_activity where asset_id in (select asset_id from s20c_cranes);
    delete from public.forge_assets where id in (select asset_id from s20c_cranes);
    delete from public.forge_personnel_employment_events where personnel_id in (select id from s20c_people);
    delete from public.forge_personnel where id in (select id from s20c_people);
    delete from public.forge_crane_settings where organization_id = '${ORG}';
    ${fixture.savedSettings ? `insert into public.forge_crane_settings select * from json_populate_record(null::public.forge_crane_settings, '${fixture.savedSettings.replace(/'/g, "''")}'::json);` : ''}
    commit;`)
})

const fillRow = async (form, index, radius, capacity) => {
  const row = form.locator(`[data-chart-row="${index}"]`)

  await row.locator('input[name="radius_ft"]').fill(String(radius))
  await row.locator('input[name="capacity_lb"]').fill(String(capacity))
}

test('add a load chart to a mobile crane: a rising capacity is a problem first', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/${fixture.mobileId}`)
  await expect(page.locator('[data-load-charts]')).toContainText('No load charts yet.')
  await page.locator('[data-add-load-chart]').click()
  await page.waitForURL(new RegExp(`/cranes/${fixture.mobileId}/charts/new$`))
  const form = page.locator('[data-load-chart-form="new"]')
  const problems = form.locator('[data-chart-problems]')

  await expect(form.locator('input[name="boom_length_ft"]')).toHaveValue('60')
  await form.locator('input[name="name"]').fill(CHART)
  await form.locator('input[name="counterweight_lb"]').fill('8000')
  await form.locator('input[name="outriggers"]').fill('Fully extended')
  await fillRow(form, 0, 20, 40000)
  await fillRow(form, 1, 40, 45000)
  await fillRow(form, 2, 60, 18000)
  await expect(problems).toContainText("Capacity can't go up as the radius gets longer (40 ft: 45,000 lb after 40,000 lb at 20 ft). Check the chart.")
  await form.locator('[data-chart-save]').click()
  await expect(page.getByText("Capacity can't go up as the radius gets longer").first()).toBeVisible()
  expect(await chartRow(CHART)).toBeUndefined()

  await fillRow(form, 1, 40, 30000)
  await expect(problems).toHaveCount(0)
  await form.locator('[data-chart-save]').click()
  await page.waitForURL(new RegExp(`/cranes/${fixture.mobileId}$`))

  const card = page.locator(`[data-load-chart="${CHART}"]`)

  await expect(card.locator('[data-load-chart-config]')).toContainText('60 ft boom')
  await expect(card.locator('[data-load-chart-config]')).toContainText('8,000 lb counterweight')
  await expect(card.locator('[data-load-chart-config]')).toContainText('outriggers: Fully extended')
  await expect(card.locator('[data-load-chart-point]')).toHaveCount(3)
  await expect(card.locator('[data-load-chart-point="40"]')).toContainText('30,000 lb')
  const row = await chartRow(CHART)

  expect(points(row)).toEqual([
    [20, 40000],
    [40, 30000],
    [60, 18000]
  ])
  expect(Number(row.counterweight_lb)).toBe(8000)
  expect(row.created_by).toBe(ADMIN)
  fixture.chartId = row.id
  await expect(page.locator('[data-crane-history]')).toContainText(`Load chart added: ${CHART} (3 points)`)
})

test('edit the chart; archive and restore it', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/${fixture.mobileId}`)
  await page.locator(`[data-load-chart="${CHART}"] [data-edit-load-chart]`).click()
  await page.waitForURL(new RegExp(`/charts/${fixture.chartId}/edit$`))
  const form = page.locator('[data-load-chart-form="edit"]')

  await expect(form.locator('[data-chart-row]')).toHaveCount(3)
  await form.locator('[data-add-chart-row]').click()
  await fillRow(form, 3, 80, 10000)
  // Beyond the crane's maximum radius (100 ft) is a problem.
  await form.locator('[data-add-chart-row]').click()
  await fillRow(form, 4, 110, 5000)
  await expect(form.locator('[data-chart-problems]')).toContainText("The radius 110 ft is beyond the crane's maximum (100 ft).")
  await form.locator('[data-chart-row="4"] [data-remove-chart-row]').click()
  await expect(form.locator('[data-chart-problems]')).toHaveCount(0)
  await form.locator('textarea[name="notes"]').fill('Manufacturer chart 4410, page 12')
  await form.locator('[data-chart-save]').click()
  await page.waitForURL(new RegExp(`/cranes/${fixture.mobileId}$`))

  const card = page.locator(`[data-load-chart="${CHART}"]`)

  await expect(card.locator('[data-load-chart-point]')).toHaveCount(4)
  await expect(card).toContainText('Manufacturer chart 4410, page 12')
  expect(points(await chartRow(CHART))).toEqual([
    [20, 40000],
    [40, 30000],
    [60, 18000],
    [80, 10000]
  ])

  await card.locator('[data-chart-archive="archive"]').click()
  await expect(page.locator(`[data-load-chart="${CHART}"]`)).toHaveAttribute('data-load-chart-archived', 'yes')
  await expect(page.locator('[data-archived-load-charts]')).toContainText('Archived (1)')
  expect((await chartRow(CHART)).archived_at).not.toBeNull()
  await page.locator('[data-archived-load-charts] summary').click()
  await page.locator(`[data-load-chart="${CHART}"] [data-chart-archive="restore"]`).click()
  await expect(page.locator(`[data-load-chart="${CHART}"]`)).toHaveAttribute('data-load-chart-archived', 'no')
  await expect(page.locator('[data-archived-load-charts]')).toHaveCount(0)
  expect((await chartRow(CHART)).archived_at).toBeNull()
})

const live = page => page.locator('[data-live-panel]')

test('a lift plan reads its capacity from the chart', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/lifts/new?crane=${fixture.mobileId}`)
  const form = page.locator('[data-lift-form]')

  await form.locator('input[name="title"]').fill(`${LAST} Set the transformer`)
  await form.locator('input[name="lift_date"]').fill(fixture.dbToday)
  await form.locator('input[name="load_weight_lb"]').fill('9000')
  await form.locator('select[name="weight_source"]').selectOption('scale')
  await expect(form.locator('select[name="load_chart_id"] option')).toHaveCount(2)
  await form.locator('select[name="load_chart_id"]').selectOption(fixture.chartId)
  await expect(form.locator('input[name="capacity_at_radius_lb"]')).toHaveAttribute('readonly', '')
  await expect(form.locator('[data-chart-reading]')).toHaveText('Enter the radius to read the chart.')

  // 30 ft reads the next listed radius at or beyond it: 40 ft, 30,000 lb.
  await form.locator('input[name="radius_ft"]').fill('30')
  await expect(form.locator('[data-chart-capacity]')).toHaveAttribute('data-chart-capacity', '30000')
  await expect(form.locator('input[name="capacity_at_radius_lb"]')).toHaveValue('30000')
  await expect(live(page).locator('[data-live-percent]')).toHaveAttribute('data-live-percent', '30')

  // Beyond the chart: no capacity, and a problem.
  await form.locator('input[name="radius_ft"]').fill('90')
  await expect(form.locator('[data-chart-reading]')).toHaveText('The radius is beyond this chart (up to 80 ft).')
  await expect(live(page).locator('[data-live-problems]')).toContainText(`The radius (90 ft) is beyond the load chart "${CHART}" (up to 80 ft).`)
  await expect(live(page).locator('[data-live-percent]')).toHaveAttribute('data-live-percent', '')

  await form.locator('input[name="radius_ft"]').fill('50')
  await expect(form.locator('[data-chart-capacity]')).toHaveAttribute('data-chart-capacity', '18000')
  await expect(live(page).locator('[data-live-percent]')).toHaveAttribute('data-live-percent', '50')
  await form.locator('[data-lift-save]').click()
  await page.waitForURL(/\/cranes\/lifts\/[0-9a-f-]{36}$/)
  fixture.chartPlanId = page.url().split('/').pop()

  await expect(page.locator('[data-lift-chart]')).toHaveAttribute('data-lift-chart', CHART)
  await expect(page.locator('[data-lift-capacity]')).toHaveAttribute('data-lift-capacity', '18000')
  await expect(page.locator('[data-lift-percent]')).toHaveAttribute('data-lift-percent', '50')
  await expect(page.locator('[data-lift-chart-used]')).toContainText(`${CHART}: 18,000 lb at 50 ft`)
  const row = await planRow(fixture.chartPlanId)

  expect(row.load_chart_id).toBe(fixture.chartId)
  expect(Number(row.capacity_at_radius_lb)).toBe(18000)
  expect(row.secondary_crane_id).toBeNull()

  // The edit form comes back with the chart chosen.
  await open(page, `/cranes/lifts/${fixture.chartPlanId}/edit`)
  await expect(page.locator('select[name="load_chart_id"]')).toHaveValue(fixture.chartId)
  await expect(page.locator('[data-chart-capacity]')).toHaveAttribute('data-chart-capacity', '18000')

  // The print sheet names the chart.
  await open(page, `/cranes/lifts/${fixture.chartPlanId}/print`)
  await expect(page.locator('[data-print-row="Load chart"]')).toContainText(CHART)
  await expect(page.locator('[data-print-row="Capacity at radius"]')).toContainText('18,000 lb (from the load chart)')
})

test('chart deductions and the interpolation setting change the capacity a plan reads', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/${fixture.mobileId}/charts/${fixture.chartId}/edit`)
  const form = page.locator('[data-load-chart-form="edit"]')
  const cuts = form.locator('[data-chart-deductions]')

  await cuts.locator('[data-add-chart-deduction]').click()
  await cuts.locator('input[name="deduction_weight_lb"]').fill('2000')
  await expect(form.locator('[data-chart-problems]')).toContainText('Say what each deduction is for')
  await cuts.locator('input[name="deduction_label"]').fill('Stowed jib')
  await expect(form.locator('[data-chart-problems]')).toHaveCount(0)
  await form.locator('[data-chart-save]').click()
  await page.waitForURL(new RegExp(`/cranes/${fixture.mobileId}$`))
  await expect(page.locator(`[data-load-chart="${CHART}"] [data-load-chart-deductions]`)).toHaveAttribute('data-load-chart-deductions', '2000')
  expect((await chartRow(CHART)).deductions).toEqual([{ label: 'Stowed jib', weight_lb: 2000 }])

  // The plan at 50 ft: 18,000 lb listed at 60 ft, less the 2,000 lb jib.
  await open(page, `/cranes/lifts/${fixture.chartPlanId}/edit`)
  await expect(page.locator('[data-chart-capacity]')).toHaveAttribute('data-chart-capacity', '16000')
  await expect(page.locator('[data-chart-reading]')).toContainText('less 2,000 lb of chart deductions')

  // Interpolation on: 50 ft reads halfway between 30,000 lb at 40 ft and 18,000 lb at 60 ft.
  await open(page, '/cranes/settings')
  const settings = page.locator('[data-crane-settings-form]')

  await settings.locator('input[name="chart_interpolation"]').check()
  await settings.getByRole('button', { name: 'Save settings' }).click()
  await expect.poll(async () => (await rest(`forge_crane_settings?organization_id=eq.${ORG}&select=chart_interpolation`))[0]?.chart_interpolation).toBe(true)
  await open(page, `/cranes/lifts/${fixture.chartPlanId}/edit`)
  await expect(page.locator('[data-chart-capacity]')).toHaveAttribute('data-chart-capacity', '22000')
  await expect(page.locator('[data-chart-reading]')).toContainText('(interpolated)')
  await open(page, `/cranes/lifts/${fixture.chartPlanId}`)
  await expect(page.locator('[data-lift-capacity]')).toHaveAttribute('data-lift-capacity', '22000')

  psql(`update public.forge_crane_settings set chart_interpolation = false where organization_id = '${ORG}';`)
})

test('a tandem lift with two bridge cranes: each share, and the tandem limit', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/lifts/new?crane=${fixture.bridgeA}`)
  const form = page.locator('[data-lift-form]')

  await form.locator('input[name="title"]').fill(`${LAST} Turn the press frame`)
  await form.locator('input[name="lift_date"]').fill(fixture.dbToday)
  await form.locator('input[name="load_weight_lb"]').fill('12000')
  await form.locator('select[name="weight_source"]').selectOption('drawing')
  await form.locator('input[name="capacity_at_radius_lb"]').fill('10000')
  await expect(form.locator('[data-lift-section="second-crane"]')).toHaveCount(0)
  await form.locator('[data-tandem-toggle]').check()
  await expect(form.locator('input[name="multi_crane"]')).toBeChecked()
  await expect(form.locator('input[name="multi_crane"]')).toBeDisabled()
  await expect(live(page).locator('[data-live-problems]')).toContainText('Choose the second crane for a multi-crane lift.')

  const second = form.locator('[data-lift-section="second-crane"]')

  await expect(second.locator(`select[name="secondary_crane_id"] option[value="${fixture.bridgeA}"]`)).toHaveCount(0)
  await second.locator('select[name="secondary_crane_id"]').selectOption(fixture.bridgeB)
  await second.locator('input[name="secondary_capacity_at_radius_lb"]').fill('10000')
  await expect(second.locator('input[name="primary_share_percent"]')).toHaveValue('50')
  await expect(second.locator('[data-secondary-share]')).toHaveAttribute('data-secondary-share', '50')
  await form.locator('select[name="operator_personnel_id"]').selectOption(fixture.Ada)
  await second.locator('select[name="secondary_operator_personnel_id"]').selectOption(fixture.Ben)

  const tandem = live(page).locator('[data-live-tandem]')

  await expect(tandem).toHaveAttribute('data-live-tandem-limit', '75')
  await expect(tandem.locator('[data-live-crane="primary"]')).toHaveAttribute('data-live-crane-load', '6000')
  await expect(tandem.locator('[data-live-crane="primary"]')).toHaveAttribute('data-live-crane-percent', '60')
  await expect(tandem.locator('[data-live-crane="secondary"]')).toHaveAttribute('data-live-crane-load', '6000')
  await expect(tandem.locator('[data-live-crane="secondary"]')).toHaveAttribute('data-live-crane-percent', '60')
  await expect(live(page).locator('[data-live-reasons]')).toContainText('More than one crane')
  await expect(live(page).locator('[data-live-problems]')).not.toContainText('In a tandem lift')

  // An uneven share puts the first crane over the tandem limit.
  await second.locator('input[name="primary_share_percent"]').fill('70')
  await expect(second.locator('[data-secondary-share]')).toHaveAttribute('data-secondary-share', '30')
  await expect(tandem.locator('[data-live-crane="primary"]')).toHaveAttribute('data-live-crane-percent', '84')
  await expect(tandem.locator('[data-live-crane="primary"]')).toHaveAttribute('data-live-crane-share', '70')
  await expect(tandem.locator('[data-live-crane="secondary"]')).toHaveAttribute('data-live-crane-percent', '36')
  await expect(tandem.locator('[data-live-crane="secondary"]')).toHaveAttribute('data-live-crane-share', '30')
  await expect(live(page).locator('[data-live-problems]')).toContainText("In a tandem lift each crane may carry at most 75% of its capacity. The crane's share is 84%.")

  await form.locator('[data-lift-save]').click()
  await page.waitForURL(/\/cranes\/lifts\/[0-9a-f-]{36}$/)
  fixture.tandemPlanId = page.url().split('/').pop()

  const card = page.locator('[data-lift-tandem]')

  await expect(card).toHaveAttribute('data-lift-tandem-limit', '75')
  await expect(card.locator('[data-lift-tandem-crane="primary"]')).toHaveAttribute('data-share', '70')
  await expect(card.locator('[data-lift-tandem-crane="primary"]')).toHaveAttribute('data-load', '8400')
  await expect(card.locator('[data-lift-tandem-crane="primary"]')).toHaveAttribute('data-percent', '84')
  await expect(card.locator('[data-lift-tandem-crane="secondary"]')).toHaveAttribute('data-share', '30')
  await expect(card.locator('[data-lift-tandem-crane="secondary"]')).toHaveAttribute('data-load', '3600')
  await expect(card.locator('[data-lift-tandem-crane="secondary"]')).toHaveAttribute('data-percent', '36')
  await expect(card.locator('[data-lift-tandem-crane="secondary"]')).toContainText(`${LAST} Bridge B`)
  await expect(page.locator('[data-lift-crew-row="secondary_operator"]')).toContainText(`Ben ${LAST}`)
  await expect(page.locator('[data-lift-verdict="problems"]')).toContainText("In a tandem lift each crane may carry at most 75% of its capacity. The crane's share is 84%.")

  const row = await planRow(fixture.tandemPlanId)

  expect(row.secondary_crane_id).toBe(fixture.bridgeB)
  expect(Number(row.primary_share_percent)).toBe(70)
  expect(Number(row.secondary_capacity_at_radius_lb)).toBe(10000)
  expect(row.secondary_operator_personnel_id).toBe(fixture.Ben)
  expect(row.multi_crane).toBe(true)

  // An even share clears the problem; turning tandem off clears the second crane.
  await open(page, `/cranes/lifts/${fixture.tandemPlanId}/edit`)
  await expect(page.locator('[data-tandem-toggle]')).toBeChecked()
  await expect(page.locator('input[name="primary_share_percent"]')).toHaveValue('70')
  await page.locator('input[name="primary_share_percent"]').fill('50')
  await expect(live(page).locator('[data-live-problems]')).not.toContainText('In a tandem lift')
  await page.locator('[data-lift-save]').click()
  await page.waitForURL(new RegExp(`/cranes/lifts/${fixture.tandemPlanId}$`))
  await expect(page.locator('[data-lift-tandem-crane="primary"]')).toHaveAttribute('data-percent', '60')
  await expect(page.locator('[data-lift-verdict="problems"]')).not.toContainText('In a tandem lift')

  await open(page, `/cranes/lifts/${fixture.tandemPlanId}/print`)
  await expect(page.locator('[data-print-row="Second crane"]')).toContainText(`${LAST} Bridge B`)
  await expect(page.locator('[data-print-row="Second crane share"]')).toContainText('50% of the load: 6,000 lb of 10,000 lb (60%)')
  await expect(page.locator('[data-print-row="Tandem limit"]')).toContainText('75%')
  await expect(page.locator('[data-print-signer="Second crane operator"]')).toContainText(`Ben ${LAST}`)

  await open(page, `/cranes/lifts/${fixture.tandemPlanId}/edit`)
  await page.locator('[data-tandem-toggle]').uncheck()
  await expect(page.locator('[data-lift-section="second-crane"]')).toHaveCount(0)
  await page.locator('[data-lift-save]').click()
  await page.waitForURL(new RegExp(`/cranes/lifts/${fixture.tandemPlanId}$`))
  await expect(page.locator('[data-lift-tandem]')).toHaveCount(0)
  const cleared = await planRow(fixture.tandemPlanId)

  expect(cleared.secondary_crane_id).toBeNull()
  expect(cleared.primary_share_percent).toBeNull()
  expect(cleared.secondary_operator_personnel_id).toBeNull()
  expect(cleared.multi_crane).toBe(false)
})

test('the tandem limit setting saves', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/settings')
  const form = page.locator('[data-crane-settings-form]')
  const field = form.locator('input[name="tandem_max_percent"]')

  await expect(field).toHaveValue('75')
  await field.fill('80')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect.poll(async () => (await rest(`forge_crane_settings?organization_id=eq.${ORG}&select=tandem_max_percent`))[0]?.tandem_max_percent).toBe(80)
  await open(page, '/cranes/settings')
  await expect(page.locator('[data-crane-settings-form] input[name="tandem_max_percent"]')).toHaveValue('80')
})
