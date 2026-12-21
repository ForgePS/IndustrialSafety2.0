/**
 * Field slice F6 browser check: operations, emergency, messages and My records in the Field app, as the seeded
 * employee on an iPhone (390×844), with one tablet (820×1180) check and the admin for the parts employees can't do.
 *
 * - Emergency: the location's main number is a tap-to-call link above the company-wide one; an active alert sent to
 *   the employee is answered "I'm safe" on its Field page; a company-wide fire procedure opens with its steps.
 * - The admin keeps emergency numbers on the full site (Emergency Plans → Emergency numbers); the employee sees them.
 * - Messages: a group conversation the admin started shows unread, opens in the Field app and takes a reply.
 * - SDS: search finds an approved chemical; its page shows hazards, PPE, first aid and the emergency number.
 * - Fleet: the vehicle assigned to the employee is under "Your vehicles"; its DVIR is filled, signed and submitted,
 *   and the result goes back to Fleet.
 * - Forklifts: an unauthorized operator is stopped (slice 19 rule); with that rule off, the pre-shift check passes and
 *   the result shows on the list; an out-of-service truck can't be opened.
 * - Safety supplies: the employee can request but not issue; the admin can issue.
 * - Sanitation: the employee reports a spill and sees it under open spills.
 * - My records lists the DVIR, the forklift check and the spill.
 * - Home's quick actions open the Field screens.
 *
 * Everything is tagged "PW-F6 <run>"; clean-up removes it.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f6-ops.spec.cjs --reporter=line --workers=1
 */
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const EMPLOYEE_PERSONNEL = '20000000-0000-4000-8000-000000000600'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-F6 ${RUN}`
const CODE = `PWF6-${RUN}`
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)
test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  })
    .toString()
    .trim()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'user@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

/** The Field app's location picker: the seeded location, so numbers and lists are the location's. */
const pickLocation = async page => {
  const picker = page.locator('header select')

  // A person with one location has nothing to pick: the screens use that location (fieldPlace).
  if (!(await picker.count()) || !(await picker.locator(`option[value="${LOCATION}"]`).count())) return

  if ((await picker.inputValue()) !== LOCATION) {
    await picker.selectOption(LOCATION)
    await page.waitForLoadState('networkidle')
  }
}

const draw = async (page, scope) => {
  const pad = scope.getByTestId('signature-pad')

  await pad.scrollIntoViewIfNeeded()
  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 20, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 90, { steps: 6 })
  await page.mouse.move(box.x + 160, box.y + 30, { steps: 6 })
  await page.mouse.up()
}

const fixture = {}

test.beforeAll(() => {
  // Emergency: a main number at the location (any real main number there is parked and restored), a company-wide
  // number, a company-wide fire procedure, and an active alert sent to the employee.
  fixture.parkedPrimary = psql(`select coalesce(string_agg(id::text, ','), '') from public.forge_emergency_numbers where organization_id = '${ORG}' and location_id = '${LOCATION}' and is_primary;`)
  psql(`update public.forge_emergency_numbers set is_primary = false where organization_id = '${ORG}' and location_id = '${LOCATION}' and is_primary;`)
  psql(`insert into public.forge_emergency_numbers (organization_id, location_id, label, phone, is_primary, created_by) values
    ('${ORG}', '${LOCATION}', '${TAG} Plant line', '555-0199 x4', true, '${ADMIN}'),
    ('${ORG}', null, '${TAG} Corporate security', '+1 (555) 010-0200', false, '${ADMIN}');`)
  fixture.planId = psql(`insert into public.forge_emergency_plans (organization_id, kind, title, status, scenario_type, summary, body, created_by)
    values ('${ORG}', 'scenario', '${TAG} Fire', 'active', 'fire', 'Fire anywhere in the plant', E'Pull the nearest alarm.\\nLeave by the nearest exit.\\nMeet at the east lot.', '${ADMIN}') returning id;`)
  fixture.alertNumber = `EA-20261217-${RUN}`
  fixture.alertId = psql(`insert into public.forge_emergency_alerts (organization_id, alert_number, alert_type, severity, headline, message, instructions, audience, recipient_count, sent_by, requires_response)
    values ('${ORG}', '${fixture.alertNumber}', 'evacuation', 'extreme', '${TAG} evacuate building 2', 'Leave building 2 now.', 'Go to the east lot.',
      '{"scope":"company","locationIds":[],"departmentIds":[],"personnelIds":[]}', 1, '${ADMIN}', true) returning id;`)
  psql(`insert into public.forge_emergency_alert_recipients (alert_id, organization_id, user_id, personnel_id, name) values ('${fixture.alertId}', '${ORG}', '${EMPLOYEE}', '${EMPLOYEE_PERSONNEL}', 'Forge Demo User');`)

  // Messages: a group conversation from the admin with one message.
  fixture.threadId = psql(`select public.forge_msg_start_thread('${ORG}', '${ADMIN}', 'group', '${TAG} crew', null, array['${EMPLOYEE}']::uuid[]);`)
  psql(`select public.forge_msg_send('${ORG}', '${ADMIN}', '${fixture.threadId}', '{"client_key":"${require('crypto').randomUUID()}","body":"Gate 3 is closed today.","links":[],"attachment_ids":[]}'::jsonb);`)

  // SDS: an approved chemical with its critical fields and a safety data sheet link.
  fixture.chemicalId = psql(`set forge.chemical_workflow = 'on'; insert into public.forge_chemicals (organization_id, chemical_number, product_name, manufacturer, emergency_phone, status, signal_word, pictograms, hazard_statements, first_aid, ppe_required)
    values ('${ORG}', '${CODE}', '${TAG} Solvent', 'Acme Chem', '800-555-0123', 'approved', 'danger', array['flammable'], 'Highly flammable liquid and vapour.',
      E'Eyes: rinse with water for 15 minutes.\\nSkin: wash with soap and water.', array['safety_glasses','chemical_gloves']) returning id;`)
  psql(`set forge.chemical_workflow = 'on'; insert into public.forge_chemical_sds (organization_id, chemical_id, revision_date, language, url, is_current) values ('${ORG}', '${fixture.chemicalId}', current_date, 'en', 'https://example.com/sds.pdf', true);`)

  // Fleet: a DOT vehicle assigned to the employee.
  fixture.vehicleId = psql(`insert into public.forge_fleet_vehicles (organization_id, vehicle_number, make, model, status, dot_regulated, location_id, assigned_driver_personnel_id, mileage)
    values ('${ORG}', '${CODE}', 'Ford', 'F-750', 'active', true, '${LOCATION}', '${EMPLOYEE_PERSONNEL}', 1000) returning id;`)

  // Forklifts: one truck in service and one out of service at the location, and the company's operator rule.
  fixture.settings = psql(`select coalesce((select require_authorized_operator::text from public.forge_forklift_settings where organization_id = '${ORG}'), 'none');`)
  const truck = (suffix, status) => {
    const assetId = psql(`insert into public.forge_assets (organization_id, asset_number, asset_type, name, status, location_id, created_by)
      values ('${ORG}', '${CODE}-${suffix}', 'equipment', '${TAG} Truck ${suffix}', '${status}', '${LOCATION}', '${ADMIN}') returning id;`)

    return psql(`insert into public.forge_forklifts (organization_id, asset_id, truck_class, power_source, created_by) values ('${ORG}', '${assetId}', 'I', 'electric', '${ADMIN}') returning id;`)
  }

  fixture.truckId = truck('A', 'active')
  fixture.downTruckId = truck('B', 'out_of_service')
})

test.afterAll(() => {
  const statements = [
    `delete from public.forge_emergency_numbers where organization_id = '${ORG}' and label like '${TAG}%';`,
    fixture.parkedPrimary ? `update public.forge_emergency_numbers set is_primary = true where id in (${fixture.parkedPrimary.split(',').map(id => `'${id}'`).join(',')});` : '',
    'set session_replication_role = replica;',
    fixture.alertId ? `delete from public.forge_emergency_alert_responses where alert_id = '${fixture.alertId}';` : '',
    fixture.alertId ? `delete from public.forge_emergency_alert_recipients where alert_id = '${fixture.alertId}';` : '',
    fixture.alertId ? `delete from public.forge_emergency_alert_updates where alert_id = '${fixture.alertId}';` : '',
    fixture.alertId ? `delete from public.forge_emergency_alerts where id = '${fixture.alertId}';` : '',
    `delete from public.forge_emergency_plans where organization_id = '${ORG}' and title like '${TAG}%';`,
    fixture.threadId ? `delete from public.forge_msg_messages where thread_id = '${fixture.threadId}';` : '',
    fixture.threadId ? `delete from public.forge_msg_members where thread_id = '${fixture.threadId}';` : '',
    fixture.threadId ? `delete from public.forge_msg_threads where id = '${fixture.threadId}';` : '',
    `delete from public.forge_chemical_sds where chemical_id in (select id from public.forge_chemicals where organization_id = '${ORG}' and chemical_number = '${CODE}');`,
    `delete from public.forge_chemicals where organization_id = '${ORG}' and chemical_number = '${CODE}';`,
    `delete from public.forge_fleet_dvir_defects where vehicle_id in (select id from public.forge_fleet_vehicles where organization_id = '${ORG}' and vehicle_number = '${CODE}');`,
    `delete from public.forge_fleet_dvirs where vehicle_id in (select id from public.forge_fleet_vehicles where organization_id = '${ORG}' and vehicle_number = '${CODE}');`,
    `delete from public.forge_fleet_vehicles where organization_id = '${ORG}' and vehicle_number = '${CODE}';`,
    `delete from public.forge_forklift_defects where forklift_id in (select f.id from public.forge_forklifts f join public.forge_assets a on a.id = f.asset_id where a.organization_id = '${ORG}' and a.asset_number like '${CODE}%');`,
    `delete from public.forge_forklift_activity where forklift_id in (select f.id from public.forge_forklifts f join public.forge_assets a on a.id = f.asset_id where a.organization_id = '${ORG}' and a.asset_number like '${CODE}%');`,
    `delete from public.forge_forklift_checks where asset_id in (select id from public.forge_assets where organization_id = '${ORG}' and asset_number like '${CODE}%');`,
    `delete from public.forge_asset_meter_readings where asset_id in (select id from public.forge_assets where organization_id = '${ORG}' and asset_number like '${CODE}%');`,
    `delete from public.forge_forklifts where asset_id in (select id from public.forge_assets where organization_id = '${ORG}' and asset_number like '${CODE}%');`,
    `delete from public.forge_asset_status_history where asset_id in (select id from public.forge_assets where organization_id = '${ORG}' and asset_number like '${CODE}%');`,
    `delete from public.forge_assets where organization_id = '${ORG}' and asset_number like '${CODE}%';`,
    `delete from public.forge_sanitation_spills where organization_id = '${ORG}' and product like '${TAG}%';`,
    'set session_replication_role = origin;',
    fixture.settings === 'none'
      ? `delete from public.forge_forklift_settings where organization_id = '${ORG}';`
      : fixture.settings
        ? `update public.forge_forklift_settings set require_authorized_operator = ${fixture.settings} where organization_id = '${ORG}';`
        : ''
  ]

  let replica = false

  for (const sql of statements.filter(Boolean)) {
    // Each psql call is its own session: the replica role (triggers off, for records the modules keep) goes with each statement.
    if (sql.startsWith('set session_replication_role')) {
      replica = sql.includes('replica')
      continue
    }

    try {
      psql(replica ? `set session_replication_role = replica; ${sql}` : sql)
    } catch (error) {
      console.error('clean-up step failed:', sql, String(error.stderr || error.message))
    }
  }
})

test('Home quick actions open the F6 Field screens', async ({ page }) => {
  await login(page)
  await open(page, '/field')

  for (const [key, href] of [
    ['emergency', '/field/emergency'],
    ['messages', '/field/messages'],
    ['sds', '/field/sds'],
    ['fleet', '/field/fleet'],
    ['forklifts', '/field/forklifts'],
    ['sanitation', '/field/sanitation'],
    ['supplies', '/field/supplies']
  ]) {
    await expect(page.locator(`[data-field-action="${key}"]`), key).toHaveAttribute('href', href)
  }
})

test("Emergency: the location's main number first, then the company's; an active alert is answered in the Field app", async ({ page }) => {
  await login(page)
  await open(page, '/field/emergency')
  await pickLocation(page)

  const main = page.getByTestId('field-plant-number')

  await expect(main).toContainText(`${TAG} Plant line`)
  await expect(main).toHaveAttribute('href', 'tel:5550199,4')
  await expect(page.locator(`[data-emergency-number="${TAG} Corporate security"]`)).toHaveAttribute('href', 'tel:+15550100200')

  const alert = page.locator(`[data-field-alert="${fixture.alertNumber}"]`)

  await expect(alert).toContainText('Respond now')
  await alert.click()
  await page.waitForURL(`**/field/emergency/alerts/${fixture.alertId}`)
  await expect(page.locator('[data-field-alert-status="active"]')).toContainText(`${TAG} evacuate building 2`)
  await page.locator('[data-emergency-respond] input[name="note"]').fill('At the east lot')
  await page.getByRole('button', { name: "I'm safe" }).click()
  await expect(page.locator('[data-emergency-my-response="safe"]')).toBeVisible({ timeout: 60000 })
  expect(psql(`select status || '|' || note from public.forge_emergency_alert_responses where alert_id = '${fixture.alertId}' and user_id = '${EMPLOYEE}';`)).toBe('safe|At the east lot')

  // Answered: the bell and Home no longer ask for a response; the alert still shows as active.
  await open(page, '/field/emergency')
  await expect(page.locator(`[data-field-alert="${fixture.alertNumber}"]`)).toContainText("You said you're safe")
  await expect(page.getByTestId('field-emergency')).toHaveCount(0)
})

test('Emergency: a company-wide fire procedure opens with its steps', async ({ page }) => {
  await login(page)
  await open(page, '/field/emergency')

  const procedure = page.getByTestId('field-procedures-fire').locator(`[data-field-procedure="${TAG} Fire"]`)

  await expect(procedure).toBeVisible()
  await procedure.click()
  await page.waitForURL(`**/field/emergency/${fixture.planId}`)
  await expect(page.locator('[data-field-procedure-body]')).toContainText('Leave by the nearest exit.')
  await expect(page.getByText('Fire · Company-wide')).toBeVisible()
})

test('the admin keeps emergency numbers on the full site, and the employee sees them', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/emergency/numbers')

  const form = page.locator('[data-emergency-number-form="new"]')

  await form.locator('select').selectOption('')
  await form.locator('input[name="label"]').fill(`${TAG} Nurse`)
  await form.locator('input[name="phone"]').fill('call the nurse')
  await form.getByRole('button', { name: 'Add number' }).click()
  await expect(page.getByText('Enter a phone number')).toBeVisible()
  await form.locator('input[name="phone"]').fill('555-0300 ext. 21')
  await form.getByRole('button', { name: 'Add number' }).click()
  await expect(page.locator('[data-emergency-numbers-place="Company-wide"]').locator(`input[value="${TAG} Nurse"]`)).toBeVisible({ timeout: 60000 })
  expect(psql(`select phone || '|' || (location_id is null)::text from public.forge_emergency_numbers where organization_id = '${ORG}' and label = '${TAG} Nurse';`)).toBe('555-0300 ext. 21|true')
  expect(psql(`select count(*) from public.forge_creator_audit_log where organization_id = '${ORG}' and action = 'emergency_number.created' and after_value->>'label' = '${TAG} Nurse';`)).toBe('1')

  await login(page)
  await open(page, '/field/emergency')
  await expect(page.locator(`[data-emergency-number="${TAG} Nurse"]`)).toHaveAttribute('href', 'tel:5550300,21')
  await open(page, '/emergency/numbers')
  await expect(page.locator('[data-emergency-number-form="new"]')).toHaveCount(0)
})

test('Messages: a conversation shows unread, opens in the Field app and takes a reply', async ({ page }) => {
  await login(page)
  await open(page, '/field/messages')

  const thread = page.locator(`[data-field-thread="${TAG} crew"]`)

  await expect(thread).toHaveAttribute('data-field-thread-unread', '1')
  await thread.click()
  await page.waitForURL(`**/field/messages/${fixture.threadId}`)
  await expect(page.getByText('Gate 3 is closed today.')).toBeVisible({ timeout: 60000 })

  const reply = `Thanks ${RUN}`

  await page.locator('textarea').first().fill(reply)
  await page.getByRole('button', { name: /^Send/ }).click()
  await expect(page.getByText(reply)).toBeVisible({ timeout: 60000 })
  // The thread shows the reply as soon as it is sent; the row lands with the server's answer.
  await expect.poll(() => psql(`select count(*) from public.forge_msg_messages where thread_id = '${fixture.threadId}' and body = '${reply}';`), { timeout: 60000 }).toBe('1')
  await page.getByRole('link', { name: 'Messages' }).first().click()
  await expect(page.locator(`[data-field-thread="${TAG} crew"]`)).toHaveAttribute('data-field-thread-unread', '0')
})

test('SDS: search finds the chemical; one screen has hazards, PPE, first aid and the emergency number', async ({ page }) => {
  await login(page)
  await open(page, '/field/sds')
  await page.getByTestId('field-sds-search').fill(`acme ${RUN}`)
  await page.getByTestId('field-sds-search').press('Enter')
  await page.waitForLoadState('networkidle')

  const result = page.locator(`[data-field-chemical="${TAG} Solvent"]`)

  await expect(result).toBeVisible()
  await result.click()
  await page.waitForURL(`**/field/sds/${fixture.chemicalId}`)
  await expect(page.getByTestId('field-sds-hazard-lines')).toContainText('Highly flammable liquid and vapour.')
  await expect(page.locator('[data-signal-word="danger"]')).toBeVisible()
  await expect(page.getByTestId('field-sds-ppe-lines')).toContainText('Chemical-resistant gloves')
  await expect(page.getByTestId('field-sds-first-aid-lines').locator('li')).toHaveText(['Eyes: rinse with water for 15 minutes.', 'Skin: wash with soap and water.'])
  await expect(page.getByTestId('field-sds-emergency')).toHaveAttribute('href', 'tel:8005550123')
  await expect(page.getByTestId('field-sds-open')).toHaveAttribute('href', /^\/chemicals\/sds\/[0-9a-f-]{36}$/)
})

test('Fleet: the assigned vehicle, its DVIR filled and signed on the phone, then back to Fleet', async ({ page }) => {
  await login(page)
  await open(page, '/field/fleet')

  const mine = page.getByTestId('field-fleet-mine').locator(`[data-field-vehicle="${CODE}"]`)

  await expect(mine).toBeVisible()
  await mine.click()
  await page.waitForURL(`**/field/dvir/${fixture.vehicleId}`)
  for (const section of ['truck', 'safety', 'trailer']) await page.getByTestId(`dvir-all-ok-${section}`).click()
  await page.locator('#dvir-odometer').fill('1010')
  await page.getByTestId('dvir-satisfactory').check()
  await draw(page, page.getByTestId('dvir-form'))
  await page.getByTestId('dvir-submit').click()

  const result = page.getByTestId('dvir-result')

  await expect(result).toBeVisible({ timeout: 60000 })
  await expect(result).toHaveAttribute('data-out-of-service', 'false')
  fixture.dvirNumber = await result.getAttribute('data-dvir-number')
  expect(psql(`select status || '|' || driver_user_id || '|' || odometer from public.forge_fleet_dvirs where organization_id = '${ORG}' and dvir_number = '${fixture.dvirNumber}';`)).toBe(`closed|${EMPLOYEE}|1010`)

  const back = page.getByTestId('dvir-back-to-menu')

  await expect(back).toHaveText('Back to Fleet')
  await back.click()
  await expect(page.getByTestId('field-fleet-dvirs').locator(`[data-field-dvir="${fixture.dvirNumber}"]`)).toBeVisible()
})

test("Forklifts: slice 19's operator rule holds; with it off the check passes; an out-of-service truck can't be opened", async ({ page }) => {
  psql(`insert into public.forge_forklift_settings (organization_id, require_authorized_operator) values ('${ORG}', true)
    on conflict (organization_id) do update set require_authorized_operator = true;`)
  await login(page)
  await open(page, '/field/forklifts')
  await pickLocation(page)

  const trucks = page.getByTestId('field-forklift-trucks')

  await expect(trucks.locator(`[data-field-forklift="${CODE}-B"]`)).toHaveAttribute('data-out-of-service', 'true')
  await expect(trucks.locator(`a[data-field-forklift="${CODE}-B"]`)).toHaveCount(0)
  await trucks.locator(`a[data-field-forklift="${CODE}-A"]`).click()
  await page.waitForURL(`**/field/forklifts/${fixture.truckId}`)

  const form = page.locator('[data-check-form]')

  await expect(form.locator('[data-operator-problem]')).toBeVisible()
  await expect(form.getByRole('button', { name: 'Submit check' })).toBeDisabled()

  psql(`update public.forge_forklift_settings set require_authorized_operator = false where organization_id = '${ORG}';`)
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(form.locator('[data-operator-problem]')).toHaveCount(0)
  for (const section of ['visual', 'operational']) await form.locator(`[data-all-ok="${section}"]`).click()
  await form.getByRole('button', { name: 'Submit check' }).click()
  await page.waitForURL(/\/field\/forklifts\?done=[0-9a-f-]{36}$/, { timeout: 60000 })
  await expect(page.getByTestId('field-forklift-result')).toHaveAttribute('data-result', 'pass')
  expect(psql(`select result || '|' || performed_by_user_id from public.forge_forklift_checks where forklift_id = '${fixture.truckId}';`)).toBe(`pass|${EMPLOYEE}`)
  await expect(page.getByTestId('field-forklift-trucks').locator(`[data-field-forklift="${CODE}-A"]`)).toContainText('passed')
})

test('Safety supplies: the employee requests but does not issue; the admin can issue', async ({ page }) => {
  await login(page)
  await open(page, '/field/supplies')
  await expect(page.locator('[data-field-supplies-action="request"]')).toBeVisible()
  await expect(page.locator('[data-field-supplies-action="issue"]')).toHaveCount(0)
  await page.locator('[data-field-supplies-action="request"]').click()
  await page.waitForURL('**/field/supplies/request')
  await expect(page.getByRole('heading', { name: 'Request supplies' })).toBeVisible()
  await open(page, '/field/supplies/issue')
  await expect(page.getByTestId('field-not-allowed')).toBeVisible()

  await login(page, 'admin@forge2.local')
  await open(page, '/field/supplies')
  await page.locator('[data-field-supplies-action="issue"]').click()
  await page.waitForURL('**/field/supplies/issue')
  await expect(page.getByRole('heading', { name: 'Issue supplies' })).toBeVisible()
  await expect(page.getByTestId('field-not-allowed')).toHaveCount(0)
})

test('Sanitation: the employee reports a spill and it shows under open spills', async ({ page }) => {
  await login(page)
  await open(page, '/field/sanitation')
  await pickLocation(page)
  await page.locator('[data-field-sanitation-action="spill"]').click()
  await page.waitForURL('**/field/sanitation/spill')

  const form = page.locator('[data-spill-form]')

  await expect(form.locator('select[name="location_id"]')).toHaveValue(LOCATION)
  await form.locator('input[name="product"]').fill(`${TAG} hydraulic oil`)
  await form.locator('input[name="exact_location"]').fill('Dock 4')
  await form.locator('[data-save-spill]').click()
  await page.waitForURL(/\/field\/sanitation\?done=spill/, { timeout: 60000 })
  await expect(page.getByTestId('field-sanitation-done')).toContainText('Spill reported')

  fixture.spillNumber = psql(`select spill_number from public.forge_sanitation_spills where organization_id = '${ORG}' and product = '${TAG} hydraulic oil' and reported_by = '${EMPLOYEE}';`)
  await expect(page.getByTestId('field-sanitation-spills').locator(`[data-field-spill="${fixture.spillNumber}"]`)).toBeVisible()
})

test('My records lists the DVIR, the forklift check and the spill', async ({ page }) => {
  await login(page)
  await open(page, '/field/me')
  await page.getByTestId('field-my-records').click()
  await page.waitForURL('**/field/me/records')

  const records = page.getByTestId('field-records')

  await expect(records.locator(`[data-field-record="dvir"][data-field-record-number="${fixture.dvirNumber}"]`)).toBeVisible()
  await expect(records.locator(`[data-field-record="forklift_check"][data-field-record-number="${CODE}-A"]`)).toBeVisible()
  await expect(records.locator(`[data-field-record="spill"][data-field-record-number="${fixture.spillNumber}"]`)).toBeVisible()

  await open(page, '/field/me/records?kind=spill')
  await expect(page.locator('[data-field-record]').first()).toHaveAttribute('data-field-record', 'spill')
  await expect(page.locator('[data-field-record="dvir"]')).toHaveCount(0)
})

test.describe('tablet', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', viewport: { width: 820, height: 1180 } })

  test('on a tablet, Emergency sits beside the rail with its main number', async ({ page }) => {
    await login(page)
    await open(page, '/field/emergency')
    await pickLocation(page)

    const nav = await page.getByRole('navigation', { name: 'Field app' }).boundingBox()
    const number = await page.getByTestId('field-plant-number').boundingBox()

    expect(nav.width).toBeLessThan(200)
    expect(number.x).toBeGreaterThanOrEqual(nav.x + nav.width)
  })
})
