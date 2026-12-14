/**
 * Port slice 28d browser checks: supply settings, the supply reports in Reporting and the personnel page's supplies card.
 *
 * - Gloves that are replaced every 40 days are issued, signed for, to a person. Their page shows the gloves held (due
 *   in 40 days: fine at the 30-day warning) and the issue.
 * - Settings: the PPE replacement warning goes to 60 days and the monthly department report is turned on. It becomes
 *   a saved report on a monthly schedule, and the card now warns that the gloves are due.
 * - Reporting lists the 8 supply reports; on-hand stock and PPE assigned both show the gloves.
 *
 * Everything is tagged "PW-S28D ... <run>"; clean-up removes only this run's records and puts the settings back.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s28d-supply-reports.spec.cjs --reporter=line --workers=1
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
const ADMIN = '20000000-0000-4000-8000-000000000001'
const PERSON = '60000000-0000-4000-8000-000000003002'
const TAG = 'PW-S28D'
const RUN = Date.now().toString().slice(-6)
const ROOM = `${TAG} Crib ${RUN}`
const GLOVES = `${TAG} Gloves ${RUN}`
const SIGNATURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const SUPPLY_REPORTS = [
  'supplies.on_hand',
  'supplies.movements',
  'supplies.usage',
  'supplies.department_usage',
  'supplies.ppe_assignments',
  'supplies.lots',
  'supplies.purchase_orders',
  'supplies.inspections'
]
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const rpc = (name, params) => rest('rpc/' + name, { method: 'POST', body: params })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  }).toString()

const lit = value => (value === null || value === undefined ? 'null' : `'${String(value).replace(/'/g, "''")}'`)

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const settings = async () => (await rest(`forge_supply_settings?organization_id=eq.${ORG}&select=*`))[0]

test.beforeAll(async () => {
  const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }

  // The company's settings before this run (put back afterwards), with the warning at 30 days for the first check.
  fixture.before = await settings()
  psql(`begin; select set_config('forge.supply_workflow', 'on', true);
    update public.forge_supply_settings set ppe_replacement_warning_days = 30 where organization_id = '${ORG}';
    commit;`)

  fixture.room = await rpc('forge_supply_location_save', {
    ...actor,
    p_supply_location_id: null,
    p_data: { location_id: LOCATION, name: ROOM, code: `S8D-${RUN}` }
  })
  fixture.gloves = await rpc('forge_supply_item_save', {
    ...actor,
    p_item_id: null,
    p_data: { name: GLOVES, assign_to_employee: true, replace_after_days: '40', standard_cost: '3' }
  })
  await rpc('forge_supply_receive', {
    ...actor,
    p_data: { supply_location_id: fixture.room, item_id: fixture.gloves, quantity: '10' }
  })
  fixture.issue = await rpc('forge_supply_issue', {
    ...actor,
    p_data: {
      supply_location_id: fixture.room,
      personnel_id: PERSON,
      recipient_name: `${TAG} Receiver ${RUN}`,
      signature_data_url: SIGNATURE,
      lines: [{ item_id: fixture.gloves, quantity: '1' }]
    }
  })
})

test.afterAll(async () => {
  const before = fixture.before || {}
  const after = (await settings().catch(() => null)) || {}
  // A saved report this run set up (there was none before) is removed with its schedule.
  const created =
    after.monthly_report_id && after.monthly_report_id !== before.monthly_report_id ? after.monthly_report_id : null

  psql(`begin; set local session_replication_role = replica;
    select set_config('forge.supply_workflow', 'on', true);
    update public.forge_supply_settings set
      ppe_replacement_warning_days = ${Number(before.ppe_replacement_warning_days) || 30},
      reminders_enabled = ${before.reminders_enabled === false ? 'false' : 'true'},
      monthly_department_report = ${before.monthly_department_report ? 'true' : 'false'},
      monthly_report_id = ${lit(before.monthly_report_id)}
      where organization_id = '${ORG}';
    ${
      created
        ? `delete from public.forge_report_schedule_recipients where schedule_id in (select id from public.forge_report_schedules where saved_report_id = '${created}');
    delete from public.forge_report_runs where schedule_id in (select id from public.forge_report_schedules where saved_report_id = '${created}');
    delete from public.forge_report_schedules where saved_report_id = '${created}';
    delete from public.forge_saved_reports where id = '${created}';`
        : ''
    }
    create temp table s28d_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name = '${ROOM}';
    create temp table s28d_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name = '${GLOVES}';
    delete from public.forge_supply_movements where item_id in (select id from s28d_items);
    delete from public.forge_supply_assignments where item_id in (select id from s28d_items);
    delete from public.forge_supply_issues where supply_location_id in (select id from s28d_rooms);
    delete from public.forge_supply_lots where item_id in (select id from s28d_items);
    delete from public.forge_supply_stock where item_id in (select id from s28d_items);
    delete from public.forge_supply_activity where subject_id in (select id from s28d_items union all select id from s28d_rooms);
    delete from public.forge_supply_items where id in (select id from s28d_items);
    delete from public.forge_supply_locations where id in (select id from s28d_rooms);
    commit;`)
})

test("the person's page shows the gloves held and the issue", async ({ page }) => {
  await login(page)
  await open(page, `/personnel/${PERSON}`)
  const card = page.getByTestId('personnel-supply-card')

  await expect(card).toBeVisible()
  const held = card.locator('[data-personnel-supply-assignment]', { hasText: GLOVES })

  await expect(held).toHaveCount(1)
  await expect(held.locator('[data-expiry-state]')).toHaveAttribute('data-expiry-state', 'ok')
  await expect(card.locator(`[data-personnel-supply-issue="${fixture.issue}"]`)).toBeVisible()
  await expect(card.getByRole('link', { name: 'All PPE assigned' })).toHaveAttribute(
    'href',
    `/supplies/assignments?person=${PERSON}`
  )
})

test('settings: a 60-day PPE warning and the monthly department report', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/settings')
  const form = page.locator('[data-supply-settings]')

  await form.locator('[data-setting="ppe_replacement_warning_days"]').fill('60')
  await form.locator('[data-setting="reminders_enabled"]').check()
  await form.locator('[data-setting="monthly_department_report"]').check()
  await form.getByRole('button', { name: 'Save settings' }).click()

  await expect.poll(async () => Number((await settings()).ppe_replacement_warning_days), { timeout: 60000 }).toBe(60)
  const saved = await settings()

  expect(saved.reminders_enabled).toBe(true)
  expect(saved.monthly_department_report).toBe(true)
  expect(saved.monthly_report_id).toBeTruthy()
  const [report] = await rest(`forge_saved_reports?id=eq.${saved.monthly_report_id}&select=report_key,visibility`)

  expect(report).toEqual({ report_key: 'supplies.department_usage', visibility: 'organization' })
  const [schedule] = await rest(
    `forge_report_schedules?saved_report_id=eq.${saved.monthly_report_id}&select=enabled,next_run_at`
  )

  expect(schedule.enabled).toBe(true)
  expect(new Date(schedule.next_run_at).getTime()).toBeGreaterThan(Date.now())

  // Due in 40 days is now inside the warning.
  await open(page, `/personnel/${PERSON}`)
  await expect(
    page
      .getByTestId('personnel-supply-card')
      .locator('[data-personnel-supply-assignment]', { hasText: GLOVES })
      .locator('[data-expiry-state]')
  ).toHaveAttribute('data-expiry-state', 'expiring')
})

test('Reporting lists the supply reports; on-hand stock and PPE assigned show the gloves', async ({ page }) => {
  await login(page)
  await open(page, '/reporting')
  for (const key of SUPPLY_REPORTS) await expect(page.locator(`[data-report-card="${key}"]`)).toBeVisible()

  await open(page, '/reporting/supplies.on_hand')
  const stock = page.locator('[data-report-rows] tbody tr', { hasText: GLOVES })

  await expect(stock).toHaveCount(1)
  await expect(stock).toContainText(ROOM)
  await expect(stock).toContainText('9')

  await open(page, '/reporting/supplies.ppe_assignments')
  await expect(page.locator('[data-report-rows] tbody tr', { hasText: GLOVES })).toHaveCount(1)
})
