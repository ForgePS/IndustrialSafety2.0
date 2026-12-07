/**
 * Port slice 28b browser checks: safety supply requests and QR request stations.
 *
 * - A request station is added for a supply room, open to contractors; it gets its QR code (open to anyone).
 * - A contractor scans it with no login, asks for gloves with their name and company, and lands on the request's status
 *   link. The request is from the QR, and the scan is logged.
 * - An employee identifies by number on the same QR and asks for boots in a size; "My supply requests" lists it.
 * - A signed-in employee asks for gloves from My requests; the supplies team is told.
 * - The supplies team approves it (stock is reserved), marks it ready and hands it over with a signature: an issue is
 *   made, stock comes off and the reservation is released. The requester is told at each step.
 * - The contractor's request is denied with a reason; the employee cancels their own request.
 * - Archiving the station archives its QR code.
 *
 * Everything is tagged "PW-S28B ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s28b-supply-requests.spec.cjs --reporter=line --workers=1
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
const USER = '20000000-0000-4000-8000-000000000002'
const TAG = 'PW-S28B'
const RUN = Date.now().toString().slice(-6)
const ROOM = `${TAG} Crib ${RUN}`
const STATION = `${TAG} Station ${RUN}`
const GLOVES = `${TAG} Gloves ${RUN}`
const BOOTS = `${TAG} Boots ${RUN}`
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

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  // Signing in as someone else on the same page: drop the current session first (the login page sends a signed-in user on).
  await page.context().clearCookies()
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
  }).toPass({ timeout: 30000 })
  await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/scan/')),
    page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  ])
}

const drawSignature = async page => {
  const canvas = page.locator('[data-signature] canvas')

  await canvas.scrollIntoViewIfNeeded()
  const box = await canvas.boundingBox()

  await page.mouse.move(box.x + 20, box.y + 30)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 60, { steps: 5 })
  await page.mouse.move(box.x + 140, box.y + 40, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('[data-signature]')).toContainText('Signed. Clear to redo.')
}

const stock = async itemId => {
  const [row] = await rest(`forge_supply_stock?item_id=eq.${itemId}&supply_location_id=eq.${fixture.room}&variant_id=is.null&select=on_hand,reserved,available`)

  return { on_hand: Number(row.on_hand), reserved: Number(row.reserved), available: Number(row.available) }
}

const requestRow = async id => (await rest(`forge_supply_requests?id=eq.${id}&select=*`))[0]

const notices = async (userId, eventType, requestId) =>
  rest(
    `forge_notification_events?source_module=eq.safety_supplies&event_type=eq.${eventType}&resource_id=eq.${requestId}&payload->>recipient_user_id=eq.${userId}&select=id,title`
  )

/** Choose the option whose text contains `text`. */
const choose = async (select, text) =>
  select.selectOption(await select.locator('option', { hasText: text }).first().getAttribute('value'))

/** Pick an item (and size) on the request form's first empty line and set its quantity. */
const addLine = async (form, index, itemName, quantity, size) => {
  const line = form.locator(`[data-request-line="${index}"]`)

  await choose(line.locator('[data-field="item_id"]'), itemName)
  if (size) await line.locator('[data-field="variant_id"]').selectOption({ label: size })
  await line.locator('[data-field="quantity"]').fill(String(quantity))
}

test.beforeAll(async () => {
  const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }

  fixture.room = await rpc('forge_supply_location_save', {
    ...actor,
    p_supply_location_id: null,
    p_data: { location_id: LOCATION, name: ROOM, code: `S8B-${RUN}` }
  })
  fixture.gloves = await rpc('forge_supply_item_save', {
    ...actor,
    p_item_id: null,
    p_data: { name: GLOVES, max_per_request: '10', unit_of_measure: 'PR' }
  })
  fixture.boots = await rpc('forge_supply_item_save', { ...actor, p_item_id: null, p_data: { name: BOOTS } })
  fixture.bootsNine = await rpc('forge_supply_variant_save', {
    ...actor,
    p_item_id: fixture.boots,
    p_variant_id: null,
    p_data: { name: 'Size 9', code: '9' }
  })
  await rpc('forge_supply_receive', { ...actor, p_data: { supply_location_id: fixture.room, item_id: fixture.gloves, quantity: '20' } })
  await rpc('forge_supply_receive', {
    ...actor,
    p_data: { supply_location_id: fixture.room, item_id: fixture.boots, variant_id: fixture.bootsNine, quantity: '3' }
  })

  fixture.employeeNumber = `${TAG}-${RUN}`
  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: {
      organization_id: ORG,
      first_name: TAG,
      last_name: `Welder ${RUN}`,
      employee_number: fixture.employeeNumber,
      location_id: LOCATION,
      employment_status: 'active'
    }
  })

  fixture.personnelId = person.id
  const [linked] = await rest(`forge_personnel?organization_id=eq.${ORG}&auth_user_id=eq.${USER}&select=id`)

  fixture.userPersonnelId = linked.id
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s28b_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name = '${ROOM}';
    create temp table s28b_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name in ('${GLOVES}', '${BOOTS}');
    create temp table s28b_requests on commit drop as select id from public.forge_supply_requests where supply_location_id in (select id from s28b_rooms);
    create temp table s28b_stations on commit drop as select id from public.forge_supply_stations where supply_location_id in (select id from s28b_rooms);
    create temp table s28b_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and target_type = 'supply_station' and target_id in (select id from s28b_stations);
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where source_module = 'safety_supplies' and resource_id in (select id from s28b_requests));
    delete from public.forge_notification_events where source_module = 'safety_supplies' and resource_id in (select id from s28b_requests);
    delete from public.forge_supply_request_events where request_id in (select id from s28b_requests);
    delete from public.forge_supply_request_lines where request_id in (select id from s28b_requests);
    delete from public.forge_supply_requests where id in (select id from s28b_requests);
    delete from public.forge_qr_scans where qr_code_id in (select id from s28b_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from s28b_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from s28b_qrs);
    delete from public.forge_qr_codes where id in (select id from s28b_qrs);
    delete from public.forge_supply_activity where subject_id in (select id from s28b_stations union all select id from s28b_items union all select id from s28b_rooms);
    delete from public.forge_supply_stations where id in (select id from s28b_stations);
    delete from public.forge_supply_movements where item_id in (select id from s28b_items);
    delete from public.forge_supply_assignments where item_id in (select id from s28b_items);
    delete from public.forge_supply_issues where supply_location_id in (select id from s28b_rooms);
    delete from public.forge_supply_stock where item_id in (select id from s28b_items);
    delete from public.forge_supply_variants where item_id in (select id from s28b_items);
    delete from public.forge_supply_items where id in (select id from s28b_items);
    delete from public.forge_supply_locations where id in (select id from s28b_rooms);
    delete from public.forge_personnel_employment_events where personnel_id = '${fixture.personnelId}';
    delete from public.forge_personnel where id = '${fixture.personnelId}';
    commit;`)
})

test('a request station gets a QR code open to contractors', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/stations/new')
  const form = page.locator('[data-station-form="new"]')

  await form.locator('[data-field="name"]').fill(STATION)
  await choose(form.locator('[data-field="supply_location_id"]'), ROOM)
  await form.locator('[data-field="work_area"]').fill('Weld bay')
  await form.locator('[data-field="stock_display"]').selectOption('exact')
  await form.locator('[data-field="allow_contractors"]').check()
  await form.locator('[data-submit-station]').click()
  await page.waitForURL(url => /^\/supplies\/stations\/[0-9a-f-]{36}$/.test(url.pathname))
  fixture.station = new URL(page.url()).pathname.split('/').pop()

  await expect(page.locator('[data-station-qrs] [data-station-qr]')).toHaveCount(1)
  await expect(page.locator('[data-station-qrs]')).toContainText('Open to anyone')
  await expect(page.locator('[data-station-offered]')).toContainText(GLOVES)
  await expect(page.locator('[data-station-offered]')).toContainText('In stock: 20')

  const [qr] = await rest(`forge_qr_codes?target_type=eq.supply_station&target_id=eq.${fixture.station}&select=id,token,access_mode,status`)

  expect(qr).toMatchObject({ access_mode: 'public_report', status: 'active' })
  fixture.qr = qr

  await open(page, '/supplies/stations')
  await expect(page.locator(`[data-station-row="${STATION}"]`)).toContainText('Anyone, including contractors')
})

test('a contractor asks at the station without a login', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()

  await open(page, '/scan/' + fixture.qr.token)
  await expect(page.getByTestId('scan-action-supply_request')).toBeVisible()
  await open(page, `/scan/${fixture.qr.token}/supplies`)
  const form = page.locator('[data-request-form="scan"]')

  await expect(form.locator('[data-requester-kind="contractor"]')).toBeChecked()
  await form.locator('[data-field="requester_name"]').fill(`Pat Contractor ${RUN}`)
  await form.locator('[data-field="requester_company"]').fill('Acme Welding')
  await addLine(form, 0, GLOVES, 2)
  await expect(form.locator('[data-line-stock]')).toContainText('In stock: 20')
  await form.locator('[data-submit-request]').click()
  await page.waitForURL(url => url.pathname.startsWith(`/scan/${fixture.qr.token}/supplies/status/`))
  await expect(page.locator('[data-scan-request-status]')).toContainText('Submitted')
  await expect(page.locator('[data-scan-request-status]')).toContainText(GLOVES)

  const [request] = await rest(
    `forge_supply_requests?station_id=eq.${fixture.station}&requester_kind=eq.contractor&select=id,request_number,source,qr_code_id,requester_name,requester_company,work_area,status`
  )

  expect(request).toMatchObject({
    source: 'qr',
    qr_code_id: fixture.qr.id,
    requester_name: `Pat Contractor ${RUN}`,
    requester_company: 'Acme Welding',
    work_area: 'Weld bay',
    status: 'submitted'
  })
  fixture.contractorRequest = request.id
  const scans = await rest(`forge_qr_scans?qr_code_id=eq.${fixture.qr.id}&action=eq.supply_request&select=result,record_id`)

  expect(scans).toEqual([{ result: 'ok', record_id: request.id }])

  // The status link keeps working on its own.
  await page.reload()
  await expect(page.locator('[data-scan-request-status]')).toContainText(request.request_number)
  await context.close()
})

test('an employee identified by number asks for boots in a size', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()

  await open(page, `/scan/${fixture.qr.token}?next=supply-request`)
  await identify(page, fixture.employeeNumber)
  await page.waitForURL(url => url.pathname === `/scan/${fixture.qr.token}/supplies`)
  const form = page.locator('[data-request-form="scan"]')

  await expect(form.locator('[data-request-for]')).toContainText(`Welder ${RUN}`)
  await addLine(form, 0, BOOTS, 1)
  await form.locator('[data-submit-request]').click()
  await expect(page.getByText('Choose a size for')).toBeVisible()
  await form.locator('[data-request-line="0"] [data-field="variant_id"]').selectOption({ label: 'Size 9' })
  await form.locator('[data-submit-request]').click()
  await page.waitForURL(url => url.pathname.startsWith(`/scan/${fixture.qr.token}/supplies/status/`))

  const [request] = await rest(`forge_supply_requests?personnel_id=eq.${fixture.personnelId}&select=id,request_number,requester_kind,source`)

  expect(request).toMatchObject({ requester_kind: 'employee', source: 'qr' })
  fixture.employeeRequest = request.id

  await open(page, `/scan/${fixture.qr.token}/supplies/mine`)
  await expect(page.locator(`[data-my-request="${request.request_number}"]`)).toContainText('Size 9')
  await context.close()
})

test('a signed-in employee asks for gloves; the supplies team is told', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/supplies/my-requests/new')
  const form = page.locator('[data-request-form="self"]')

  await choose(form.locator('[data-field="supply_location_id"]'), ROOM)
  await addLine(form, 0, GLOVES, 12)
  await form.locator('[data-submit-request]').click()
  await expect(page.getByText(`You can request at most 10 of ${GLOVES} at a time.`)).toBeVisible()
  await form.locator('[data-request-line="0"] [data-field="quantity"]').fill('3')
  await form.locator('[data-field="priority"]').selectOption('urgent')
  await form.locator('[data-submit-request]').click()
  await page.waitForURL(url => /^\/supplies\/my-requests\/[0-9a-f-]{36}$/.test(url.pathname))
  fixture.userRequest = new URL(page.url()).pathname.split('/').pop()
  await expect(page.locator('[data-request-status="submitted"]')).toBeVisible()

  const urgent = await notices(ADMIN, 'supply_request_urgent', fixture.userRequest)

  expect(urgent).toHaveLength(1)
  expect(urgent[0].title).toMatch(/^URGENT: Supply request SSR-/)

  await open(page, '/supplies/my-requests')
  await expect(page.locator('[data-my-request]').first()).toContainText(GLOVES)
})

test('the supplies team approves, readies and hands over', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/requests')
  await expect(page.locator('[data-request-row]').filter({ hasText: GLOVES }).first()).toBeVisible()

  await open(page, '/supplies/requests/' + fixture.userRequest)
  await page.locator('[data-request-action="approve"]').click()
  await page.getByRole('dialog').locator('[data-field="message"]').fill('Pick up at the crib window.')
  await page.locator('[data-request-confirm="approve"]').click()
  await expect(page.locator('[data-request-status="approved"]')).toBeVisible()
  expect(await stock(fixture.gloves)).toEqual({ on_hand: 20, reserved: 3, available: 17 })
  expect(await notices(USER, 'supply_request_approved', fixture.userRequest)).toHaveLength(1)

  await page.keyboard.press('Escape')
  await page.locator('[data-request-action="ready"]').click()
  await page.locator('[data-request-confirm="ready"]').click()
  await expect(page.locator('[data-request-status="ready"]')).toBeVisible()
  await expect(page.locator('[data-employee-message]')).toContainText('Pick up at the crib window.')

  await page.keyboard.press('Escape')
  await page.locator('[data-request-action="fulfil"]').click()
  await page.waitForURL(url => url.pathname.endsWith('/fulfil'))
  await expect(page.locator('[data-fulfil-line="1"] [data-field="quantity"]')).toHaveValue('3')
  await drawSignature(page)
  await page.locator('[data-submit-fulfil]').click()
  await page.waitForURL(url => url.pathname === '/supplies/requests/' + fixture.userRequest)
  await expect(page.locator('[data-request-status="fulfilled"]')).toBeVisible()
  await expect(page.locator('[data-request-timeline] [data-event="fulfilled"]')).toContainText('See the issue')

  expect(await stock(fixture.gloves)).toEqual({ on_hand: 17, reserved: 0, available: 17 })
  const issues = await rest(`forge_supply_issues?supply_location_id=eq.${fixture.room}&personnel_id=eq.${fixture.userPersonnelId}&select=id,signature_data_url`)

  expect(issues).toHaveLength(1)
  expect(issues[0].signature_data_url).toMatch(/^data:image\//)
  expect(await notices(USER, 'supply_request_ready', fixture.userRequest)).toHaveLength(1)
  expect(await notices(USER, 'supply_request_fulfilled', fixture.userRequest)).toHaveLength(1)
})

test('a request is denied and another cancelled by its requester', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/requests/' + fixture.contractorRequest)
  await page.locator('[data-request-action="deny"]').click()
  await page.locator('[data-request-confirm="deny"]').click()
  await expect(page.getByText('Give the reason the request is denied.')).toBeVisible()
  await page.getByRole('dialog').locator('[data-field="reason"]').fill('Contractors bring their own gloves.')
  await page.locator('[data-request-confirm="deny"]').click()
  await expect(page.locator('[data-request-status="denied"]')).toBeVisible()
  expect(await requestRow(fixture.contractorRequest)).toMatchObject({ status: 'denied', denial_reason: 'Contractors bring their own gloves.' })

  // The signed-in employee's own open request (made in the app, so it is theirs) can be cancelled by them.
  const made = await rpc('forge_supply_request_submit', {
    p_organization_id: ORG,
    p_actor_user_id: USER,
    p_data: { source: 'app', supply_location_id: fixture.room, requester_kind: 'employee', personnel_id: fixture.userPersonnelId, lines: [{ item_id: fixture.gloves, quantity: '1' }] }
  })

  await login(page, 'user@forge2.local')
  await open(page, '/supplies/my-requests/' + made.id)
  await page.locator('[data-request-action="cancel-mine"]').click()
  await page.locator('[data-request-confirm="cancel-mine"]').click()
  await expect(page.locator('[data-request-status="cancelled"]')).toBeVisible()
  expect(await requestRow(made.id)).toMatchObject({ status: 'cancelled', cancel_reason: 'No longer needed' })

  // Another person's request isn't theirs to see.
  await open(page, '/supplies/my-requests/' + fixture.employeeRequest)
  await expect(page.getByRole('heading', { name: 'Page Not Found' })).toBeVisible()
})

test('archiving the station archives its QR code', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/stations/' + fixture.station)
  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-station-archive]').click()
  await page.waitForURL(url => url.pathname === '/supplies/stations')
  const [qr] = await rest(`forge_qr_codes?id=eq.${fixture.qr.id}&select=status`)

  expect(qr.status).toBe('archived')
  await open(page, '/scan/' + fixture.qr.token)
  expect(new URL(page.url()).pathname).not.toBe('/scan/' + fixture.qr.token + '/supplies')
  await expect(page.getByTestId('scan-action-supply_request')).toHaveCount(0)
})
