/**
 * Field slice F7b browser check: vehicle inspections (DVIR), forklift checks, supply requests and equipment problems
 * without a connection, on a phone. A small proxy cuts the connection or drops an answer after the server did the work.
 *
 * - Airplane mode: all four are written on the saved pages (the equipment by a typed QR code, with a photo), say that
 *   nothing is out of service yet, survive a reload, and arrive exactly once though the first answers are lost.
 * - Sent while connected and the answer lost: a DVIR and an equipment problem are kept, sent again and recorded once.
 * - The server refuses all four because things changed meanwhile: each stays with its reason and what was entered; the
 *   request is opened, corrected and sent; a DVIR opens with its answers.
 * - Repeats and other people's ids: ten sends at once are done once; another person can't use a record's id.
 * - Equipment is picked from the list; out of service is off without a connection and works with one.
 *
 * Needs a production build: service workers are off in development. Rows are tagged "PW-F7B <run>" and removed. It
 * switches the company's forklift operator rule off while it runs, so use one worker.
 *
 * Run from apps/web:
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f7b-offline.spec.cjs --reporter=line --workers=1
 * Under a base path, include it: SMOKE_BASE_URL=http://localhost:3000/v2 (built with BASEPATH=/v2).
 */
const { execSync } = require('child_process')
const http = require('http')
const { test, expect } = require('@playwright/test')

const upstream = new URL(process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000')
const BASE = upstream.pathname.replace(/\/+$/, '')
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const EMPLOYEE_PERSONNEL = '20000000-0000-4000-8000-000000000600'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-F7B ${RUN}`
const CODE = `PWF7B-${RUN}`
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test.setTimeout(240000)
test.use({ userAgent: ANDROID, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

const last = output => output.split(/\s+/).pop()

// ---------------------------------------------------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------------------------------------------------

const line = { down: false, dropAnswers: 0, dropped: 0 }
let proxy
let origin = ''

const startProxy = () =>
  new Promise(resolve => {
    proxy = http.createServer((request, response) => {
      if (line.down) return request.socket.destroy()

      const drop = request.url.startsWith(BASE + '/field/offline/') && request.method === 'POST' && line.dropAnswers > 0

      if (drop) line.dropAnswers--

      const forward = http.request({ host: upstream.hostname, port: upstream.port, path: request.url, method: request.method, headers: request.headers }, answer => {
        answer.on('aborted', () => request.socket.destroy())

        if (drop) {
          // The server has done the work; the phone never hears.
          answer.resume()
          answer.on('end', () => {
            line.dropped++
            response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' })
            response.write('{', () => request.socket.destroy())
          })

          return
        }

        const headers = { ...answer.headers }

        if (headers.location) headers.location = headers.location.replace(/^https?:\/\/[^/]+(?=\/)/, match => (match.endsWith(':' + upstream.port) ? origin : match))
        response.writeHead(answer.statusCode, headers)
        answer.pipe(response)
      })

      forward.on('error', () => request.socket.destroy())
      request.pipe(forward)
    })
    proxy.listen(0, '127.0.0.1', () => {
      origin = `http://localhost:${proxy.address().port}`
      resolve()
    })
  })

const goOffline = async context => {
  line.down = true
  await context.setOffline(true)
}

const goOnline = async context => {
  line.down = false
  await context.setOffline(false)
}

// ---------------------------------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------------------------------

const open = (page, url) => page.goto(origin + BASE + url, { timeout: 60000 })

/** Signed in, with the worker running and the copies saved now. */
const prepare = async (page, email = 'user@forge2.local') => {
  await open(page, '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith(BASE + '/auth/login'), { timeout: 60000 })
  await open(page, '/field/unsent')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  for (const domain of ['fleet', 'forklifts', 'supplies']) await expect(page.locator(`[data-saved="${domain}"]`)).toBeVisible({ timeout: 60000 })
  await page.getByTestId('field-saved-update').click()
  await expect(page.getByTestId('field-saved-update')).toHaveText('Update now', { timeout: 60000 })
}

const sync = page => page.getByTestId('field-sync')
const waiting = (page, count) => expect(sync(page)).toHaveAttribute('data-waiting', String(count), { timeout: 90000 })
const refused = (page, count) => expect(sync(page)).toHaveAttribute('data-rejected', String(count), { timeout: 90000 })
const queued = (page, state = 'waiting') => expect(page.getByTestId('field-queued')).toHaveAttribute('data-state', state, { timeout: 60000 })
const notOut = (page, state) => page.locator(`[data-testid="field-not-out-yet"][data-state="${state}"]`)
const unsent = (page, kind) => page.locator(`[data-unsent="${kind}"]`)

const draw = async page => {
  const pad = page.getByTestId('signature-pad')

  await pad.scrollIntoViewIfNeeded()

  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 20, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 90, { steps: 6 })
  await page.mouse.move(box.x + 160, box.y + 30, { steps: 6 })
  await page.mouse.up()
}

const fillDvir = async (page, odometer, defect) => {
  if (defect) {
    await page.locator('[data-dvir-item]').first().locator('[data-answer="no"]').click()
    await page.locator('[id^="dvir-note-"]').first().fill(defect)
  }

  for (const section of ['truck', 'safety', 'trailer']) await page.getByTestId(`dvir-all-ok-${section}`).click()
  await page.locator('#dvir-odometer').fill(String(odometer))
  if (!defect) await page.getByTestId('dvir-satisfactory').check()
  await draw(page)
}

const fillCheck = async (page, defect) => {
  const form = page.locator('[data-check-form]')

  for (const section of ['visual', 'operational']) await form.locator(`[data-all-ok="${section}"]`).click()

  if (defect) {
    const item = form.locator('[data-check-item]').filter({ hasText: 'critical' }).first()

    await item.locator('input[value="defect"]').check()
    await item.locator('input[name^="note-"]').fill(defect)
  }
}

const fillRequest = async (page, quantity) => {
  const form = page.locator('[data-request-form="self"]')

  await form.locator('[data-field="supply_location_id"]').selectOption(fx.room)
  await form.locator('[data-field="item_id"]').first().selectOption(fx.item)
  await form.locator('[data-field="quantity"]').first().fill(String(quantity))
  await form.locator('[data-field="work_area"]').fill(`${TAG} dock`)
}

const fx = {}
let number = 0

/** A vehicle, a forklift, and equipment with a QR code, for one test. */
const makeThings = () => {
  const code = `${CODE}-${++number}`

  const asset = suffix =>
    psql(`insert into public.forge_assets (organization_id, asset_number, asset_type, name, status, location_id, created_by)
          values ('${ORG}', '${code}-${suffix}', 'equipment', '${TAG} ${suffix} ${number}', 'active', '${LOCATION}', '${ADMIN}') returning id;`)

  const things = { code, truckAsset: asset('truck'), press: asset('press') }

  things.vehicle = psql(`insert into public.forge_fleet_vehicles (organization_id, vehicle_number, make, model, status, dot_regulated, location_id, assigned_driver_personnel_id, mileage)
    values ('${ORG}', '${code}', 'Ford', 'F-750', 'active', true, '${LOCATION}', '${EMPLOYEE_PERSONNEL}', 1000) returning id;`)
  things.truck = psql(`insert into public.forge_forklifts (organization_id, asset_id, truck_class, power_source, created_by) values ('${ORG}', '${things.truckAsset}', 'I', 'electric', '${ADMIN}') returning id;`)
  things.token = psql(`insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action, access_mode, created_by)
    values ('${ORG}', '${code}', '${TAG}', 'asset', '${things.press}', 'scan_menu', 'signed_in', '${ADMIN}') returning token;`)

  return things
}

const dvirs = things => psql(`select count(*) from public.forge_fleet_dvirs where vehicle_id = '${things.vehicle}';`)
const checks = things => psql(`select count(*) from public.forge_forklift_checks where forklift_id = '${things.truck}';`)
const requests = () => psql(`select count(*) from public.forge_supply_requests where supply_location_id = '${fx.room}';`)
const reports = things => psql(`select count(*) from public.forge_qr_issue_reports where target_id = '${things.press}';`)
const nothing = things => expect([dvirs(things), checks(things), requests(), reports(things)]).toEqual(['0', '0', '0', '0'])
const clearRequests = () => psql(`set session_replication_role = replica;
  delete from public.forge_supply_request_events where request_id in (select id from public.forge_supply_requests where supply_location_id = '${fx.room}');
  delete from public.forge_supply_request_lines where request_id in (select id from public.forge_supply_requests where supply_location_id = '${fx.room}');
  delete from public.forge_supply_requests where supply_location_id = '${fx.room}';`)

test.beforeAll(async () => {
  await startProxy()
  fx.settings = psql(`select coalesce((select require_authorized_operator::text from public.forge_forklift_settings where organization_id = '${ORG}'), 'none');`)
  psql(`insert into public.forge_forklift_settings (organization_id, require_authorized_operator) values ('${ORG}', false) on conflict (organization_id) do update set require_authorized_operator = false;`)
  fx.room = last(psql(`select set_config('forge.supply_workflow', 'on', false); insert into public.forge_supply_locations (organization_id, location_id, code, name) values ('${ORG}', '${LOCATION}', '${CODE}', '${TAG} room') returning id;`))
  fx.item = last(psql(`select set_config('forge.supply_workflow', 'on', false); insert into public.forge_supply_items (organization_id, item_number, name) values ('${ORG}', '${CODE}', '${TAG} gloves') returning id;`))
})

test.beforeEach(() => {
  Object.assign(line, { down: false, dropAnswers: 0, dropped: 0 })
  clearRequests()
})

test.afterAll(() => {
  proxy?.closeAllConnections()
  proxy?.close()
  clearRequests()
  psql(`
    set session_replication_role = replica;
    create temp table c_assets as select id from public.forge_assets where organization_id = '${ORG}' and asset_number like '${CODE}%';
    create temp table c_vehicles as select id from public.forge_fleet_vehicles where organization_id = '${ORG}' and vehicle_number like '${CODE}%';
    create temp table c_trucks as select id from public.forge_forklifts where asset_id in (select id from c_assets);
    create temp table c_qr as select id from public.forge_qr_codes where organization_id = '${ORG}' and name = '${TAG}';
    create temp table c_reports as select id, corrective_action_id from public.forge_qr_issue_reports where qr_code_id in (select id from c_qr);
    delete from public.forge_record_links where source_resource_id in (select corrective_action_id from c_reports);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select corrective_action_id from c_reports);
    delete from public.forge_corrective_actions where id in (select corrective_action_id from c_reports);
    delete from public.forge_qr_issue_uploads where qr_code_id in (select id from c_qr);
    delete from public.forge_qr_issue_reports where id in (select id from c_reports);
    delete from public.forge_qr_scans where qr_code_id in (select id from c_qr);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from c_qr);
    delete from public.forge_qr_codes where id in (select id from c_qr);
    delete from public.forge_fleet_dvir_defects where vehicle_id in (select id from c_vehicles);
    delete from public.forge_fleet_dvirs where vehicle_id in (select id from c_vehicles);
    delete from public.forge_fleet_meter_readings where vehicle_id in (select id from c_vehicles);
    delete from public.forge_fleet_status_history where vehicle_id in (select id from c_vehicles);
    delete from public.forge_fleet_maintenance where vehicle_id in (select id from c_vehicles);
    delete from public.forge_fleet_activity where vehicle_id in (select id from c_vehicles);
    delete from public.forge_fleet_vehicles where id in (select id from c_vehicles);
    delete from public.forge_forklift_defects where forklift_id in (select id from c_trucks);
    delete from public.forge_forklift_activity where forklift_id in (select id from c_trucks);
    delete from public.forge_forklift_checks where forklift_id in (select id from c_trucks);
    delete from public.forge_forklifts where id in (select id from c_trucks);
    delete from public.forge_asset_meter_readings where asset_id in (select id from c_assets);
    delete from public.forge_asset_status_history where asset_id in (select id from c_assets);
    delete from public.forge_asset_activity where asset_id in (select id from c_assets);
    delete from public.forge_assets where id in (select id from c_assets);
    delete from public.forge_supply_items where id = '${fx.item}';
    delete from public.forge_supply_locations where id = '${fx.room}';
    ${fx.settings === 'none' ? `delete from public.forge_forklift_settings where organization_id = '${ORG}';` : `update public.forge_forklift_settings set require_authorized_operator = ${fx.settings} where organization_id = '${ORG}';`}
  `)
})

/** All four, written on the offline pages. */
const writeAll = async (page, things) => {
  await open(page, '/field')
  await expect(page.getByTestId('field-offline-home')).toBeVisible({ timeout: 30000 })
  await page.locator('[data-offline-action="fleet"]').click()
  await page.locator(`[data-field-vehicle="${things.code}"]`).click()
  await fillDvir(page, 1010, 'Air leak at the front')
  await expect(notOut(page, 'before')).toContainText('Stop using this vehicle now. Tag it out by hand and tell your supervisor.')
  await page.getByTestId('dvir-submit').click()
  await queued(page)
  await expect(notOut(page, 'waiting')).toContainText('The vehicle is NOT marked out of service yet')

  await open(page, '/field/forklifts')
  await page.locator(`a[data-field-forklift="${things.code}-truck"]`).click()
  await fillCheck(page, 'Fork is bent')
  await expect(notOut(page, 'before')).toContainText('Stop using this forklift now')
  await page.getByRole('button', { name: 'Submit check' }).click()
  await queued(page)
  await expect(notOut(page, 'waiting')).toContainText('The forklift is NOT marked out of service yet')

  await open(page, '/field')
  await page.locator('[data-offline-action="supplies"]').click()
  await fillRequest(page, 3)
  await page.locator('[data-submit-request]').click()
  await queued(page)
  await expect(page.getByTestId('field-not-out-yet')).toHaveCount(0)

  // The equipment by its code: without a connection the phone can't look it up.
  await open(page, '/field/scan')
  await page.locator('#qr-manual').fill(things.token)
  await page.getByTestId('qr-manual-entry').getByRole('button').click()
  await expect(page.getByTestId('field-problem-form')).toBeVisible({ timeout: 30000 })
  await page.locator('textarea[name="description"]').fill('Guard missing on the press')
  await page.locator('input[name="immediateHazard"]').check()
  await expect(notOut(page, 'before')).toContainText('Stop using this equipment now')
  await page.getByTestId('field-problem-photo').setInputFiles({ name: 'press.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.getByTestId('field-problem-photos').locator('li')).toHaveCount(1)
  await page.getByTestId('field-problem-send').click()
  await queued(page)
  await waiting(page, 5)
}

// ---------------------------------------------------------------------------------------------------------------------

test('airplane mode: all four are written, survive a reload and arrive once, though the first answers are lost', async ({ page, context }) => {
  const things = makeThings()

  await prepare(page)
  await goOffline(context)
  await writeAll(page, things)
  nothing(things)

  // Closed and opened again: still there, readable, with the warning.
  await open(page, '/field/unsent')
  await page.reload()
  await waiting(page, 5)
  await expect(unsent(page, 'dvir.submit')).toContainText('Air leak at the front')
  await expect(unsent(page, 'dvir.submit').getByTestId('field-not-out-yet')).toHaveAttribute('data-state', 'waiting')
  await expect(unsent(page, 'forklift.check')).toContainText('Fork is bent')
  await expect(unsent(page, 'supply.request')).toContainText(`3 × ${TAG} gloves`)
  await expect(unsent(page, 'equipment.problem')).toContainText('Guard missing on the press')

  line.dropAnswers = 3
  await goOnline(context)
  await waiting(page, 0)
  await refused(page, 0)
  expect(line.dropped).toBe(3)

  expect(psql(`select count(*) || '|' || min(driver_user_id::text) || '|' || min(odometer) || '|' || (select count(*) from public.forge_fleet_dvir_defects where vehicle_id = '${things.vehicle}') from public.forge_fleet_dvirs where vehicle_id = '${things.vehicle}';`)).toBe(`1|${EMPLOYEE}|1010|1`)
  expect(psql(`select count(*) from public.forge_fleet_meter_readings where vehicle_id = '${things.vehicle}';`)).toBe('1')
  expect(psql(`select status || '|' || (select count(*) from public.forge_fleet_status_history where vehicle_id = v.id and to_status = 'out_of_service') from public.forge_fleet_vehicles v where id = '${things.vehicle}';`)).toBe('out_of_service|1')
  expect(psql(`select count(*) || '|' || min(result) || '|' || min(performed_by_user_id::text) from public.forge_forklift_checks where forklift_id = '${things.truck}';`)).toBe(`1|fail|${EMPLOYEE}`)
  expect(psql(`select status || '|' || (select count(*) from public.forge_asset_status_history where asset_id = a.id and to_status = 'out_of_service') from public.forge_assets a where id = '${things.truckAsset}';`)).toBe('out_of_service|1')
  expect(psql(`select count(*) || '|' || min(requested_by::text) || '|' || (select min(quantity_requested)::int from public.forge_supply_request_lines l where l.request_id = min(r.id::text)::uuid) from public.forge_supply_requests r where supply_location_id = '${fx.room}';`)).toBe(`1|${EMPLOYEE}|3`)
  expect(
    psql(`select count(*) || '|' || min(reporter_user_id::text) || '|' || min(jsonb_array_length(photos)) || '|' || count(corrective_action_id) || '|' ||
            (select count(*) from public.forge_corrective_actions c where c.source_id in (select id::text from public.forge_qr_issue_reports where target_id = '${things.press}'))
          from public.forge_qr_issue_reports where target_id = '${things.press}';`)
  ).toBe(`1|${EMPLOYEE}|1|1|1`)
})

test('sent while connected, the answer lost: a DVIR and an equipment problem are kept, sent again, recorded once', async ({ page }) => {
  const things = makeThings()

  await prepare(page)
  await open(page, `/field/dvir/${things.vehicle}`)
  await fillDvir(page, 1020)
  line.dropAnswers = 1
  await page.getByTestId('dvir-submit').click()
  await queued(page, 'sent')
  expect(line.dropped).toBe(1)
  expect(dvirs(things)).toBe('1')

  // From the scan menu to the Field form.
  await open(page, `/scan/${things.token}`)
  await page.getByTestId('scan-action-report_issue').click()
  await page.waitForURL(/\/field\/report\/equipment\?code=/, { timeout: 60000 })
  await page.locator('textarea[name="description"]').fill('Oil under the press')
  line.dropAnswers = 1
  await page.getByTestId('field-problem-send').click()
  await queued(page, 'sent')
  expect(line.dropped).toBe(2)
  expect(reports(things)).toBe('1')
  await waiting(page, 0)
})

test('things changed meanwhile: all four are refused, stay with the reason, and one is corrected and sent', async ({ page, context }) => {
  const things = makeThings()

  await prepare(page)
  await goOffline(context)
  await writeAll(page, things)

  psql(`update public.forge_fleet_vehicles set archived_at = now() where id = '${things.vehicle}';`)
  psql(`set session_replication_role = replica; update public.forge_assets set status = 'out_of_service' where id = '${things.truckAsset}';`)
  psql(`select set_config('forge.supply_workflow', 'on', false); update public.forge_supply_items set allow_requests = false where id = '${fx.item}';`)
  psql(`update public.forge_qr_codes set status = 'archived', archived_at = now() where qr_number = '${things.code}';`)

  try {
    await open(page, '/field/unsent')
    await goOnline(context)
    await refused(page, 4)
    await expect(unsent(page, 'dvir.submit')).toContainText('removed from the fleet')
    await expect(unsent(page, 'dvir.submit').locator('[data-testid="field-not-out-yet"]')).toContainText('This did not take the vehicle out of service. Stop using this vehicle now.')
    await expect(unsent(page, 'forklift.check')).toContainText('out of service')
    await expect(unsent(page, 'supply.request')).toContainText("can't be requested here")
    await expect(unsent(page, 'equipment.problem')).toContainText('not active any more')
    nothing(things)

    // Still there after a reload; never sent again by itself.
    await page.reload()
    await refused(page, 4)
    await expect(unsent(page, 'equipment.problem')).toContainText('Guard missing on the press')

    // The vehicle is back: the DVIR opens with its answers, and is signed again.
    psql(`update public.forge_fleet_vehicles set archived_at = null where id = '${things.vehicle}';`)
    await unsent(page, 'dvir.submit').getByTestId('field-unsent-fix').click()
    await expect(page.getByTestId('field-fix-note')).toContainText('Sign it again')
    await expect(page.locator('[id^="dvir-note-"]').first()).toHaveValue('Air leak at the front')
    await expect(page.locator('#dvir-odometer')).toHaveValue('1010')
    await draw(page)
    await page.getByTestId('dvir-submit').click()
    await expect(page.getByTestId('dvir-result')).toBeVisible({ timeout: 60000 })
    expect(dvirs(things)).toBe('1')

    // The request, for something written in instead.
    await open(page, '/field/unsent')
    await refused(page, 3)
    await unsent(page, 'supply.request').getByTestId('field-unsent-fix').click()
    await expect(page.locator('[data-field="work_area"]')).toHaveValue(`${TAG} dock`)
    psql(`select set_config('forge.supply_workflow', 'on', false); update public.forge_supply_items set allow_requests = true where id = '${fx.item}';`)
    await page.reload()
    await expect(page.locator('[data-field="quantity"]')).toHaveValue('3', { timeout: 30000 })
    await page.locator('[data-field="quantity"]').fill('4')
    await page.locator('[data-submit-request]').click()
    await page.waitForURL(/\/field\/supplies\?requested=/, { timeout: 60000 })
    await refused(page, 2)
    expect(requests()).toBe('1')

    // The person deletes the rest themselves.
    await open(page, '/field/unsent')

    for (const kind of ['forklift.check', 'equipment.problem']) {
      page.once('dialog', dialog => dialog.accept())
      await unsent(page, kind).getByTestId('field-unsent-discard').first().click()
      await expect(unsent(page, kind)).toHaveCount(0)
    }

    await refused(page, 0)
    expect([checks(things), reports(things)]).toEqual(['0', '0'])
  } finally {
    psql(`select set_config('forge.supply_workflow', 'on', false); update public.forge_supply_items set allow_requests = true where id = '${fx.item}';`)
  }
})

test('repeats are done once, and nobody else can use a record’s id', async ({ page, browser }) => {
  const things = makeThings()
  const other = makeThings()
  const items = JSON.parse(psql(`select json_agg(id) from public.forge_forklift_check_items where (organization_id is null or organization_id = '${ORG}') and archived_at is null and (power_sources is null or 'electric' = any (power_sources));`))
  const ids = JSON.parse(psql(`select json_build_object('dvir', gen_random_uuid(), 'check', gen_random_uuid(), 'request', gen_random_uuid(), 'report', gen_random_uuid());`))

  const payloads = to => ({
    'forklift.check': { checkId: ids.check, forkliftId: to.truck, input: { operatorPersonnelId: EMPLOYEE_PERSONNEL, hourMeter: '', notes: '', answers: items.map(id => ({ item_id: id, answer: 'ok' })) } },
    'supply.request': { requestId: ids.request, values: { supply_location_id: fx.room, requester_kind: 'employee', priority: 'routine', lines: [{ item_id: fx.item, quantity: '2' }] } },
    'equipment.problem': { reportId: ids.report, code: to.token, values: { description: 'Loose bolt', priority: 'medium' }, photoCount: 0 }
  })

  /** `times` sends of one item at once, then `later` new items carrying the same record. */
  const post = (target, userId, kind, payload, times, later = 0, organizationId = ORG) =>
    target.evaluate(
      async ([url, organization, sender, what, body, count, more]) => {
        const send = id => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 1, id, organizationId: organization, userId: sender, kind: what, payload: body, createdAt: Date.now() - 1000, sentAt: Date.now() }) }).then(async answer => ({ http: answer.status, ...(await answer.json()) }))
        const id = crypto.randomUUID()
        const answers = await Promise.all(Array.from({ length: count }, () => send(id)))

        for (let index = 0; index < more; index++) answers.push(await send(crypto.randomUUID()))

        return answers
      },
      [BASE + '/field/offline/sync', organizationId, userId, kind, payload, times, later]
    )

  await prepare(page)

  for (const [kind, payload] of Object.entries(payloads(things))) {
    const answers = await post(page, EMPLOYEE, kind, payload, 10, 2)

    expect(answers.every(answer => ['done', 'busy'].includes(answer.status)), `${kind} ${JSON.stringify(answers.find(answer => !['done', 'busy'].includes(answer.status)))}`).toBe(true)
    expect(answers.slice(-2).map(answer => answer.status), kind).toEqual(['done', 'done'])
  }

  expect([checks(things), requests(), reports(things)]).toEqual(['1', '1', '1'])

  // The same ids from the same person for something else, then from another person.
  for (const kind of ['forklift.check', 'equipment.problem']) expect((await post(page, EMPLOYEE, kind, payloads(other)[kind], 1))[0].status, kind).toBe('rejected')

  const context = await browser.newContext()
  const admin = await context.newPage()

  await prepare(admin, 'admin@forge2.local')

  for (const [kind, payload] of Object.entries(payloads(things))) {
    const [answer] = await post(admin, ADMIN, kind, payload, 1)

    expect(answer.status, kind).toBe('rejected')
    expect(JSON.stringify(answer), kind).not.toMatch(/SSR-|CA-/)
  }

  for (const answer of [...(await post(admin, EMPLOYEE, 'supply.request', payloads(things)['supply.request'], 1)), ...(await post(admin, ADMIN, 'supply.request', payloads(things)['supply.request'], 1, 0, '40000000-0000-4000-8000-000000000100'))]) expect(answer.http).toBe(409)
  await context.close()

  expect([checks(things), requests(), reports(things), checks(other), reports(other)]).toEqual(['1', '1', '1', '0', '0'])
  expect(psql(`select requested_by from public.forge_supply_requests where id = '${ids.request}';`)).toBe(EMPLOYEE)
})

test('equipment is picked from the list; out of service is off without a connection and works with one', async ({ page, context }) => {
  const things = makeThings()

  await prepare(page, 'admin@forge2.local')
  await goOffline(context)
  await open(page, '/field/report')
  await page.locator('[data-offline-report="equipment"]').click()
  await page.getByLabel('Find equipment').fill(`${things.code}-press`)
  await page.locator(`[data-problem-asset="${things.code}-press"]`).click()
  await expect(page.getByTestId('field-problem-form')).toBeVisible({ timeout: 30000 })
  await expect(page.locator('input[name="outOfService"]')).toHaveCount(0)

  await goOnline(context)
  await open(page, `/field/equipment/${things.press}`)
  await page.getByTestId('field-equipment-problem').click()
  await page.waitForURL(/\/field\/report\/equipment\?asset=/, { timeout: 60000 })
  await page.locator('textarea[name="description"]').fill('Cracked frame')
  await expect(page.locator('input[name="outOfService"]')).toBeEnabled({ timeout: 30000 })

  // The connection drops with the page open.
  await goOffline(context)
  await expect(page.locator('input[name="outOfService"]')).toBeDisabled({ timeout: 30000 })
  await expect(page.getByTestId('field-problem-form')).toContainText('Tag it out by hand now')
  await goOnline(context)
  await expect(page.locator('input[name="outOfService"]')).toBeEnabled({ timeout: 60000 })
  await page.locator('input[name="outOfService"]').check()
  await page.getByTestId('field-problem-send').click()
  await expect(page.getByTestId('field-problem-done')).toHaveAttribute('data-out-of-service', 'true', { timeout: 60000 })
  expect(psql(`select status from public.forge_assets where id = '${things.press}';`)).toBe('out_of_service')
  expect(reports(things)).toBe('1')
})
