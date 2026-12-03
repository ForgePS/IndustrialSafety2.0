/**
 * Port slice 25 browser checks: Manufacturing Safety.
 *
 * - A production line with two machines in order (one with an approved LOTO procedure) and a required course.
 * - A manual-lifting hazard: the NIOSH recommended weight limit and lifting index show while typing and are stored.
 * - A startup check with the guards not in place holds the line (an untrained crew member is flagged while picking);
 *   a new passing check releases it.
 * - A public QR for the line: an anonymous visitor reports a bypassed guard with their name, which holds the line; the
 *   startup check is locked behind sign-in on the scan menu; the scan is logged.
 * - A manager releases the line from the stop and reviews it with a root cause.
 * - A product changeover under the line's LOTO procedure.
 * - The overview shows the counts, the monthly trend and the startup pass rate; the CSV export lists the stop.
 * - Company settings save, and the production line walkthrough template is added to Inspections.
 *
 * Everything is tagged "PW-S25 ... <run>"; clean-up removes only this run's records (runs may overlap) and the
 * walkthrough template only when this run added it.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s25-manufacturing.spec.cjs --reporter=line --workers=1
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
const HUSKER = '65000000-0000-4000-8000-000000001008'
const HUSKER_LOTO = '65000000-0000-4000-8000-000000002003'
const SORTER = '65000000-0000-4000-8000-000000001012'
const HEARING = '65000000-0000-4000-8000-000000004005'
const TAG = 'PW-S25'
const RUN = Date.now().toString().slice(-6)
const LINE = `${TAG} Husking ${RUN}`
const REPORTER = `${TAG} Visitor ${RUN}`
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

const lineRow = async () => (await rest(`forge_mfg_lines?id=eq.${fixture.lineId}&select=*`))[0]

const linePage = async page => {
  await page.waitForURL(url => url.pathname === `/manufacturing/lines/${fixture.lineId}`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

/** Starts a startup check from the line page and answers every item yes. */
const startupForm = async page => {
  await open(page, `/manufacturing/lines/${fixture.lineId}`)
  await page.locator('[data-line-startup]').click()
  await page.waitForURL(url => url.pathname === `/manufacturing/lines/${fixture.lineId}/startup`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const form = page.locator('[data-startup-form]')

  await form.locator('[data-all-yes]').click()

  return form
}

test.beforeAll(async () => {
  fixture.savedSettings = psql(`select row_to_json(s) from public.forge_mfg_settings s where organization_id = '${ORG}';`).trim()
  fixture.templateExisted = psql(`select count(*) from public.forge_inspection_templates where organization_id = '${ORG}' and template_key = 'mfg_production_line';`).trim() !== '0'
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s25_lines on commit drop as select id from public.forge_mfg_lines where organization_id = '${ORG}' and name = '${LINE}';
    create temp table s25_hazards on commit drop as select id from public.forge_mfg_hazards where line_id in (select id from s25_lines);
    create temp table s25_stops on commit drop as select id from public.forge_mfg_safety_stops where line_id in (select id from s25_lines);
    create temp table s25_checks on commit drop as select id from public.forge_mfg_startup_checks where line_id in (select id from s25_lines);
    create temp table s25_capas on commit drop as select id from public.forge_corrective_actions where organization_id = '${ORG}' and (
      (source_type = 'mfg_safety_stop' and source_id in (select id::text from s25_stops))
      or (source_type = 'mfg_hazard' and source_id in (select id::text from s25_hazards))
      or (source_type = 'mfg_startup_check' and source_id in (select id::text from s25_checks)));
    create temp table s25_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and target_id in (select id from s25_lines);
    create temp table s25_events on commit drop as select id from public.forge_notification_events where resource_id in (select id from s25_lines union all select id from s25_capas);
    delete from public.forge_qr_scans where qr_code_id in (select id from s25_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from s25_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from s25_qrs);
    delete from public.forge_qr_codes where id in (select id from s25_qrs);
    delete from public.forge_notification_deliveries where event_id in (select id from s25_events);
    delete from public.forge_notification_events where id in (select id from s25_events);
    delete from public.forge_record_links where target_resource_id in (select id from s25_capas) or source_resource_id in (select id from s25_lines);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from s25_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from s25_capas);
    delete from public.forge_corrective_actions where id in (select id from s25_capas);
    delete from public.forge_mfg_notice_log where subject_id in (select id from s25_lines union all select id from s25_hazards union all select id from s25_stops union all select id from s25_checks);
    delete from public.forge_mfg_activity where line_id in (select id from s25_lines);
    delete from public.forge_mfg_changeovers where line_id in (select id from s25_lines);
    delete from public.forge_mfg_safety_stops where id in (select id from s25_stops);
    delete from public.forge_mfg_startup_checks where id in (select id from s25_checks);
    delete from public.forge_mfg_hazards where id in (select id from s25_hazards);
    delete from public.forge_mfg_line_machines where line_id in (select id from s25_lines);
    delete from public.forge_mfg_line_courses where line_id in (select id from s25_lines);
    delete from public.forge_mfg_line_jsas where line_id in (select id from s25_lines);
    delete from public.forge_mfg_lines where id in (select id from s25_lines);
    ${
      fixture.templateExisted
        ? ''
        : `delete from public.forge_inspection_template_items where template_id in (select id from public.forge_inspection_templates where organization_id = '${ORG}' and template_key = 'mfg_production_line');
    delete from public.forge_inspection_templates where organization_id = '${ORG}' and template_key = 'mfg_production_line';`
    }
    delete from public.forge_mfg_settings where organization_id = '${ORG}';
    ${fixture.savedSettings ? `insert into public.forge_mfg_settings select * from json_populate_record(null::public.forge_mfg_settings, '${fixture.savedSettings.replace(/'/g, "''")}'::json);` : ''}
    commit;`)
})

test('a production line with its machines and required training', async ({ page }) => {
  await login(page)
  await open(page, '/manufacturing/lines/new')
  const form = page.locator('[data-line-form="new"]')

  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="name"]').fill(LINE)
  await form.locator('select[name="add_machine"]').selectOption(SORTER)
  await form.locator('[data-add-machine]').click()
  await form.locator('select[name="add_machine"]').selectOption(HUSKER)
  await form.locator('[data-add-machine]').click()
  await expect(form.locator('[data-line-machines]')).toHaveAttribute('data-line-machines', '2')
  await form.locator('input[name="machine_0_station"]').fill('Sort')
  await form.locator('input[name="machine_1_station"]').fill('Husk')
  // The husker's approved LOTO procedure shows read-only under it.
  await expect(form.locator('[data-line-machine]').nth(1).locator('[data-machine-loto]')).toHaveAttribute('data-machine-loto', '1')
  await form.locator(`input[name="course_ids"][value="${HEARING}"]`).check()
  await form.locator('[data-line-save]').click()
  await page.waitForURL(url => /^\/manufacturing\/lines\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  fixture.lineId = new URL(page.url()).pathname.split('/').pop()

  const line = await lineRow()

  expect(line).toMatchObject({ name: LINE, location_id: LOCATION, status: 'active' })
  expect(line.line_number).toMatch(/^LN-\d{4}$/)
  await expect(page.locator('[data-line-heading]')).toHaveAttribute('data-line-heading', line.line_number)
  await expect(page.locator('[data-detail-machine]')).toHaveCount(2)
  await expect(page.locator(`[data-detail-loto]`)).toHaveCount(1)
  const machines = await rest(`forge_mfg_line_machines?line_id=eq.${fixture.lineId}&select=asset_id,station&order=sort_order`)

  expect(machines).toEqual([
    { asset_id: SORTER, station: 'Sort' },
    { asset_id: HUSKER, station: 'Husk' }
  ])
  expect(await rest(`forge_mfg_line_courses?line_id=eq.${fixture.lineId}&select=course_id`)).toEqual([{ course_id: HEARING }])
})

test('a manual-lifting hazard with its NIOSH lifting index', async ({ page }) => {
  await login(page)
  await open(page, `/manufacturing/lines/${fixture.lineId}`)
  await page.locator('[data-add-hazard]').click()
  await page.waitForURL(url => url.pathname === `/manufacturing/lines/${fixture.lineId}/hazards/new`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const form = page.locator('[data-hazard-form]')

  await form.locator('select[name="category"]').selectOption('ergonomic_lifting')
  await form.locator('select[name="asset_id"]').selectOption(HUSKER)
  await form.locator('textarea[name="description"]').fill('Loading 44 lb sacks of corn into the husker hopper')
  await form.locator('select[name="severity"]').selectOption('3')
  await form.locator('select[name="likelihood"]').selectOption('4')
  await expect(form.locator('[data-hazard-band]')).toHaveAttribute('data-hazard-band', 'high')
  await expect(form.locator('[data-lift-fields]')).toBeVisible()
  await form.locator('input[name="lift_load_lb"]').fill('44')
  await form.locator('input[name="lift_h_in"]').fill('15')
  await form.locator('input[name="lift_v_in"]').fill('30')
  await form.locator('input[name="lift_d_in"]').fill('25')
  await form.locator('input[name="lift_a_deg"]').fill('30')
  await form.locator('input[name="lift_per_min"]').fill('2')
  await form.locator('select[name="lift_duration"]').selectOption('moderate')
  await form.locator('select[name="lift_coupling"]').selectOption('fair')
  const result = form.locator('[data-lift-result]')

  await expect(result).toHaveAttribute('data-lift-rwl', '23')
  await expect(result).toHaveAttribute('data-lift-index', '1.91')
  await expect(result).toHaveAttribute('data-lift-band', 'increased')
  // Only administrative controls on a high risk is flagged as weak.
  await form.locator('select[name="control_0_level"]').selectOption('administrative')
  await form.locator('input[name="control_0_text"]').fill('Two-person lift for sacks over 40 lb')
  await expect(form.locator('[data-weak-controls]')).toBeVisible()
  await expect(form.locator('[data-hazard-problems]')).toHaveCount(0)
  await form.locator('[data-hazard-save]').click()
  await linePage(page)

  const [hazard] = await rest(`forge_mfg_hazards?line_id=eq.${fixture.lineId}&select=id,hazard_number,category,status,lift_rwl_lb,lift_index,review_due_on`)

  expect(hazard).toMatchObject({ category: 'ergonomic_lifting', status: 'open' })
  expect(hazard.hazard_number).toMatch(/^HZ-\d{4}$/)
  expect(Number(hazard.lift_rwl_lb)).toBe(23)
  expect(Number(hazard.lift_index)).toBe(1.91)
  expect(hazard.review_due_on).toBeTruthy()
  const row = page.locator(`#hazard-${hazard.id}`)

  await expect(row).toHaveAttribute('data-hazard-row', hazard.hazard_number)
  await expect(row.locator('[data-detail-lift]')).toBeVisible()
  await expect(row.locator('[data-hazard-weak]')).toBeVisible()
})

test('a startup check with the guards off holds the line; a passing check releases it', async ({ page }) => {
  await login(page)
  let form = await startupForm(page)

  await form.locator('input[name="check_guards"][value="no"]').check()
  // Lockout removal can't be marked n/a.
  await expect(form.locator('input[name="check_loto_removed"][value="na"]')).toHaveCount(0)
  await expect(form.locator('[data-startup-live]')).toHaveAttribute('data-startup-live', 'hold')
  // Denise Carter has no current Hearing Conservation training: flagged as she is picked.
  await form.locator('[data-crew-person="CB-1001"] input[name="crew"]').check()
  await expect(form.locator('[data-crew-gaps]')).toHaveAttribute('data-crew-gaps', '1')
  await form.locator('[data-crew-person="CB-1001"] input[name="crew"]').uncheck()
  await form.locator('[data-crew-person="EMP-0001"] input[name="crew"]').check()
  await expect(form.locator('[data-crew-gaps]')).toHaveCount(0)
  await form.locator('[data-startup-save]').click()
  await linePage(page)

  await expect.poll(async () => (await lineRow()).status, { timeout: 120000 }).toBe('safety_hold')
  await expect(page.locator('[data-line-hold]')).toBeVisible()
  const [held] = await rest(`forge_mfg_startup_checks?line_id=eq.${fixture.lineId}&select=id,check_number,result&order=created_at.desc`)

  expect(held.result).toBe('hold')
  expect(held.check_number).toMatch(/^SC-\d{4}-\d{5}$/)
  await expect(page.locator(`#check-${held.id}`)).toHaveAttribute('data-check-result', 'hold')

  form = await startupForm(page)
  await form.locator('[data-crew-person="EMP-0001"] input[name="crew"]').check()
  await expect(form.locator('[data-startup-live]')).toHaveAttribute('data-startup-live', 'pass')
  await form.locator('[data-startup-save]').click()
  await linePage(page)

  await expect.poll(async () => (await lineRow()).status, { timeout: 120000 }).toBe('active')
  await expect(page.locator('[data-line-hold]')).toHaveCount(0)
  const checks = await rest(`forge_mfg_startup_checks?line_id=eq.${fixture.lineId}&select=result&order=created_at`)

  expect(checks.map(check => check.result)).toEqual(['hold', 'pass'])
  expect((await lineRow()).last_startup_on).toBeTruthy()
})

test('a public QR: an anonymous visitor reports a bypassed guard with their name', async ({ page, browser }) => {
  await login(page)
  await open(page, `/manufacturing/lines/${fixture.lineId}`)
  await page.locator('[data-create-qr="mfg_line"] select[name="accessMode"]').selectOption('public_report')
  await page.locator('[data-create-qr="mfg_line"] [data-create-qr-submit]').click()
  await expect(page.locator('[data-mfg-qr-code]')).toHaveCount(1, { timeout: 120000 })
  const [qr] = await rest(`forge_qr_codes?organization_id=eq.${ORG}&target_type=eq.mfg_line&target_id=eq.${fixture.lineId}&select=id,token,access_mode,qr_number`)

  expect(qr.access_mode).toBe('public_report')
  await expect(page.locator(`[data-mfg-qr-code="${qr.qr_number}"]`)).toHaveAttribute('data-qr-token', qr.token)
  fixture.qr = qr

  const context = await browser.newContext()
  const visitor = await context.newPage()

  await open(visitor, '/scan/' + qr.token)
  const stopTile = visitor.getByTestId('scan-action-mfg_safety_stop')

  await expect(stopTile).toBeVisible()
  expect(await stopTile.getAttribute('data-locked')).toBeNull()
  await expect(visitor.getByTestId('scan-action-mfg_startup_check')).toHaveAttribute('data-locked', 'sign_in')

  await open(visitor, `/scan/${qr.token}/manufacturing/stop`)
  expect(new URL(visitor.url()).pathname).toBe(`/scan/${qr.token}/manufacturing/stop`)
  const form = visitor.locator('[data-report-stop-form]')

  // No photo upload without a login.
  await expect(form.locator('input[name="stop_photo"]')).toHaveCount(0)
  await form.locator('input[name="stopped_by_name"]').fill(REPORTER)
  await form.locator('select[name="category"]').selectOption('guard_bypass')
  // A bypassed guard always holds the line.
  await expect(form.locator('input[name="holds_line"]')).toBeChecked()
  await expect(form.locator('input[name="holds_line"]')).toBeDisabled()
  await expect(form.locator('[data-stop-holds]')).toBeVisible()
  await form.locator('select[name="asset_id"]').selectOption(HUSKER)
  await form.locator('textarea[name="description"]').fill('Hopper guard propped open with a pallet board')
  await form.locator('[data-report-stop-save]').click()
  await visitor.waitForURL(url => url.pathname === `/scan/${qr.token}`, { timeout: 240000 })

  const stops = await rest(`forge_mfg_safety_stops?line_id=eq.${fixture.lineId}&select=id,stop_number,category,holds_line,status,reported_via,stopped_by_user_id,stopped_by_name,asset_id`)

  expect(stops).toHaveLength(1)
  expect(stops[0]).toMatchObject({ category: 'guard_bypass', holds_line: true, status: 'open', reported_via: 'qr', stopped_by_user_id: null, stopped_by_name: REPORTER, asset_id: HUSKER })
  expect(stops[0].stop_number).toMatch(/^SS-\d{4}-\d{5}$/)
  fixture.stop = stops[0]
  expect((await lineRow()).status).toBe('safety_hold')
  await open(visitor, '/scan/' + qr.token)
  await expect(visitor.getByTestId('scan-hold-reason')).toBeVisible()
  const scans = await rest(`forge_qr_scans?qr_code_id=eq.${qr.id}&action=eq.report_issue&result=eq.ok&select=record_type,record_id`)

  expect(scans).toEqual([{ record_type: 'mfg_line', record_id: fixture.lineId }])
  await context.close()
})

test('a manager releases the line and reviews the stop', async ({ page }) => {
  await login(page)
  await open(page, `/manufacturing/lines/${fixture.lineId}`)
  await expect(page.locator(`[data-line-stop-row="${fixture.stop.stop_number}"]`)).toBeVisible()
  // No changeover while the line is held.
  await open(page, `/manufacturing/lines/${fixture.lineId}/changeover`)
  await expect(page.locator('[data-changeover-hold]')).toBeVisible()
  await expect(page.locator('[data-changeover-save]')).toBeDisabled()

  await open(page, `/manufacturing/stops/${fixture.stop.id}`)
  await expect(page.locator('[data-stop-heading]')).toHaveAttribute('data-stop-heading', fixture.stop.stop_number)
  await expect(page.locator('[data-stop-holding]')).toBeVisible()
  await expect(page.locator('[data-mfg-action="review"]')).toHaveCount(0)
  await page.locator('[data-mfg-action="resume"]').click()
  const dialog = page.locator('[data-mfg-dialog="resume"]')

  await expect(dialog).toBeVisible()
  await dialog.locator('textarea[name="note"]').fill('Guard closed and interlock tested; operator coached')
  await dialog.locator('[data-mfg-confirm="resume"]').click()
  await expect(dialog).toHaveCount(0, { timeout: 120000 })
  await expect.poll(async () => (await rest(`forge_mfg_safety_stops?id=eq.${fixture.stop.id}&select=status`))[0].status, { timeout: 120000 }).toBe('resumed')
  await expect.poll(async () => (await lineRow()).status, { timeout: 120000 }).toBe('active')

  await page.reload()
  await page.waitForLoadState('networkidle')
  await page.locator('[data-mfg-action="review"]').click()
  const review = page.locator('[data-mfg-dialog="review"]')

  await expect(review).toBeVisible()
  await review.locator('select[name="root_cause"]').selectOption('guarding')
  await review.locator('textarea[name="review_note"]').fill('The hopper guard is awkward to open for jams; interlocked access door ordered')
  await review.locator('[data-mfg-confirm="review"]').click()
  await expect(review).toHaveCount(0, { timeout: 120000 })
  await expect.poll(async () => (await rest(`forge_mfg_safety_stops?id=eq.${fixture.stop.id}&select=status,root_cause,resume_note`))[0], { timeout: 120000 }).toEqual({
    status: 'reviewed',
    root_cause: 'guarding',
    resume_note: 'Guard closed and interlock tested; operator coached'
  })
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[data-stop-root-cause]')).toHaveAttribute('data-stop-root-cause', 'guarding')
})

test('a product changeover under the line LOTO procedure', async ({ page }) => {
  await login(page)
  await open(page, `/manufacturing/lines/${fixture.lineId}`)
  await page.locator('[data-line-changeover]').click()
  await page.waitForURL(url => url.pathname === `/manufacturing/lines/${fixture.lineId}/changeover`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const form = page.locator('[data-changeover-form]')

  await expect(form.locator('[data-changeover-hold]')).toHaveCount(0)
  // The line has a machine with LOTO, so "not needed" isn't offered as acceptable.
  await form.locator('input[name="energy_control"][value="not_needed"]').check()
  await expect(form.locator('[data-changeover-problems]')).toBeVisible()
  await form.locator('input[name="energy_control"][value="loto"]').check()
  await expect(form.locator('select[name="loto_procedure_id"]')).toHaveValue(HUSKER_LOTO)
  await form.locator('input[name="from_product"]').fill('Yellow dent corn')
  await form.locator('input[name="to_product"]').fill('White corn')
  await form.locator('input[name="guards_restored"]').check()
  await form.locator('input[name="tools_removed"]').check()
  await form.locator('input[name="first_piece_ok"]').check()
  await expect(form.locator('[data-changeover-problems]')).toHaveCount(0)
  await form.locator('[data-changeover-save]').click()
  await linePage(page)

  const [changeover] = await rest(`forge_mfg_changeovers?line_id=eq.${fixture.lineId}&select=changeover_number,energy_control,loto_procedure_id,guards_restored,tools_removed,first_piece_ok`)

  expect(changeover).toMatchObject({ energy_control: 'loto', loto_procedure_id: HUSKER_LOTO, guards_restored: true, tools_removed: true, first_piece_ok: true })
  expect(changeover.changeover_number).toMatch(/^CO-\d{4}-\d{5}$/)
  await expect(page.locator(`[data-changeover-row="${changeover.changeover_number}"]`)).toBeVisible()
})

test('the overview trends and the CSV export', async ({ page }) => {
  await login(page)
  await open(page, '/manufacturing')
  await expect(page.locator('[data-overview-count="weak"] [data-count-value]')).not.toHaveText('0')
  const month = new Date().toISOString().slice(0, 7)
  const trend = page.locator('[data-stop-trend]')

  await expect(trend).toBeVisible()
  const thisMonth = page.locator(`[data-trend-month="${month}"]`).first()

  await expect(thisMonth).toBeVisible()
  expect(Number(await thisMonth.getAttribute('data-trend-stops'))).toBeGreaterThanOrEqual(1)
  expect(await thisMonth.locator('[data-pass-rate]').getAttribute('data-pass-rate')).not.toBe('')
  await expect(page.locator('[data-trend-table="category"] [data-trend-row="guard_bypass"]')).toBeVisible()
  await expect(page.locator('[data-trend-table="root_cause"] [data-trend-row="guarding"]')).toBeVisible()
  await expect(page.locator('[data-days-since-injury]')).toBeVisible()

  const href = await page.locator('[data-stops-export]').getAttribute('href')
  const csv = await page.request.get(baseURL + href + (href.includes('?') ? '&' : '?') + 'line=' + fixture.lineId)

  expect(csv.status()).toBe(200)
  expect(csv.headers()['content-type']).toContain('text/csv')
  expect(csv.headers()['content-disposition']).toContain('safety-stops.csv')
  const body = await csv.text()

  expect(body.split(/\r?\n/)[0]).toContain('Stop number')
  expect(body).toContain(fixture.stop.stop_number)
  expect(body).toContain(REPORTER)
})

test('company settings save and the walkthrough template is added', async ({ page }) => {
  await login(page)
  await open(page, '/manufacturing/settings')
  const form = page.locator('[data-mfg-settings]')

  await form.locator('input[name="stop_review_days"]').fill('5')
  await form.locator('input[name="reminder_days"]').fill('10')
  await form.locator('[data-settings-save]').click()
  await expect
    .poll(async () => (await rest(`forge_mfg_settings?organization_id=eq.${ORG}&select=stop_review_days,reminder_days`))[0] || null, { timeout: 120000 })
    .toEqual({ stop_review_days: 5, reminder_days: 10 })

  const seed = page.locator('[data-seed-template]')

  if (!fixture.templateExisted) {
    await expect(seed).toBeEnabled()
    await seed.click()
    await expect
      .poll(async () => (await rest(`forge_inspection_templates?organization_id=eq.${ORG}&template_key=eq.mfg_production_line&select=id`)).length, { timeout: 120000 })
      .toBe(1)
    await page.reload()
    await page.waitForLoadState('networkidle')
  }

  await expect(page.locator('[data-mfg-template="mfg_production_line"]')).toBeVisible()
  await expect(page.locator('[data-seed-template]')).toBeDisabled()
})
