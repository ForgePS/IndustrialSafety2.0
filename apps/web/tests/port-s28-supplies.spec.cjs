/**
 * Port slice 28 browser checks: Safety Supplies.
 *
 * - A supply room added at a company location.
 * - Two catalog items: lot-controlled gloves that expire (with a reorder point), and a serialized harness that is
 *   assigned to the person it is issued to and needs a training course. Turning on serial and lot tracking together
 *   shows the problem while typing.
 * - Gloves received in two lots (the second expiring sooner) and two harness units with serial numbers.
 * - Issuing gloves and a harness to a person without the training: the missing course shows and the issue is refused;
 *   once the settings allow an override, the issue goes through with a reason and a signature. The gloves come from
 *   the first-expiring lot, the harness unit becomes assigned, and the receipt shows the override and the signature.
 * - The harness comes back damaged: it is scrapped (out of service), not returned to stock.
 * - A stock adjustment with a reason shows in the movements.
 * - An employee without supplies rights can't open the module.
 *
 * Everything is tagged "PW-S28 ... <run>"; clean-up removes only this run's records (runs may overlap).
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s28-supplies.spec.cjs --reporter=line --workers=1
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
const COURSE = '64000000-0000-4000-8000-000000001002'
const TAG = 'PW-S28'
const RUN = Date.now().toString().slice(-6)
const ROOM = `${TAG} Crib ${RUN}`
const GLOVES = `${TAG} Gloves ${RUN}`
const HARNESS = `${TAG} Harness ${RUN}`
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
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const idFrom = (page, prefix) => new URL(page.url()).pathname.slice(prefix.length)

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

const setOverride = allowed =>
  psql(`begin; select set_config('forge.supply_workflow', 'on', true);
    insert into public.forge_supply_settings (organization_id, allow_training_override) values ('${ORG}', ${allowed})
    on conflict (organization_id) do update set allow_training_override = excluded.allow_training_override;
    commit;`)

test.beforeAll(async () => {
  fixture.savedSettings = psql(
    `select row_to_json(s) from public.forge_supply_settings s where organization_id = '${ORG}';`
  ).trim()
  fixture.employeeNumber = `${TAG}-${RUN}`
  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: {
      organization_id: ORG,
      first_name: TAG,
      last_name: `Rigger ${RUN}`,
      employee_number: fixture.employeeNumber,
      location_id: LOCATION,
      employment_status: 'active'
    }
  })

  fixture.personnelId = person.id
  setOverride(false)
})

test.afterAll(async () => {
  const saved = fixture.savedSettings

  psql(`begin; set local session_replication_role = replica;
    create temp table s28_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name = '${ROOM}';
    create temp table s28_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name in ('${GLOVES}', '${HARNESS}');
    delete from public.forge_supply_movements where item_id in (select id from s28_items);
    delete from public.forge_supply_activity where subject_id in (select id from s28_items union all select id from s28_rooms union all select id from public.forge_supply_assignments where item_id in (select id from s28_items));
    delete from public.forge_supply_assignments where item_id in (select id from s28_items);
    delete from public.forge_supply_issues where supply_location_id in (select id from s28_rooms);
    delete from public.forge_supply_serials where item_id in (select id from s28_items);
    delete from public.forge_supply_lots where item_id in (select id from s28_items);
    delete from public.forge_supply_stock where item_id in (select id from s28_items);
    delete from public.forge_supply_items where id in (select id from s28_items);
    delete from public.forge_supply_locations where id in (select id from s28_rooms);
    ${
      saved
        ? `update public.forge_supply_settings s set allow_negative_stock = o.allow_negative_stock, require_signature = o.require_signature, allow_training_override = o.allow_training_override, expiry_warning_days = o.expiry_warning_days from json_populate_record(null::public.forge_supply_settings, '${saved.replace(/'/g, "''")}') o where s.organization_id = '${ORG}';`
        : `delete from public.forge_supply_settings where organization_id = '${ORG}';`
    }
    delete from public.forge_personnel where id = '${fixture.personnelId}';
    commit;`)
})

test('supply room and catalog items', async ({ page }) => {
  await login(page)

  await open(page, '/supplies/rooms/new')
  await page.locator('[data-room-form] select[name="location_id"]').selectOption(LOCATION)
  await page.locator('[data-room-form] input[name="name"]').fill(ROOM)
  await page.locator('[data-save-room]').click()
  await page.waitForURL(/\/supplies\/rooms\/[0-9a-f-]{36}$/, { timeout: 120000 })
  fixture.roomId = idFrom(page, '/supplies/rooms/')
  await expect(page.locator('main')).toContainText(ROOM)

  // Gloves: lot-controlled, expiring, reorder at 10.
  await open(page, '/supplies/items/new')
  const form = page.locator('[data-item-form="new"]')

  await form.locator('input[name="name"]').fill(GLOVES)
  await form.locator('select[name="inventory_type"]').selectOption('lot_controlled')
  await expect(form.locator('input[name="lot_tracking"]')).toBeChecked()
  await form.locator('input[name="serial_tracking"]').check()
  await expect(form.locator('[data-item-problems]')).toContainText('not both')
  await form.locator('input[name="serial_tracking"]').uncheck()
  await form.locator('input[name="expiration_tracking"]').check()
  await expect(form.locator('[data-item-problems]')).toHaveCount(0)
  await form.locator('input[name="unit_of_measure"]').fill('PR')
  await form.locator('input[name="reorder_point"]').fill('10')
  await form.locator('[data-save-item]').click()
  await page.waitForURL(/\/supplies\/items\/[0-9a-f-]{36}$/, { timeout: 120000 })
  fixture.glovesId = idFrom(page, '/supplies/items/')

  // Harness: serialized, assigned to the person, needs a course.
  await open(page, '/supplies/items/new')
  await form.locator('input[name="name"]').fill(HARNESS)
  await form.locator('select[name="inventory_type"]').selectOption('serialized')
  await expect(form.locator('input[name="serial_tracking"]')).toBeChecked()
  await form.locator('input[name="assign_to_employee"]').check()
  await form.locator(`[data-required-courses] input[value="${COURSE}"]`).check()
  await form.locator('input[name="replace_after_days"]').fill('365')
  await form.locator('[data-save-item]').click()
  await page.waitForURL(/\/supplies\/items\/[0-9a-f-]{36}$/, { timeout: 120000 })
  fixture.harnessId = idFrom(page, '/supplies/items/')

  const [harness] = await rest(`forge_supply_items?id=eq.${fixture.harnessId}&select=*`)

  expect(harness.serial_tracking).toBe(true)
  expect(harness.assign_to_employee).toBe(true)
  expect(harness.required_course_ids).toEqual([COURSE])
})

test('receive two glove lots and two harness units', async ({ page }) => {
  await login(page)
  const receive = async (lot, quantity, expiresOn) => {
    await open(page, `/supplies/receive?room=${fixture.roomId}&item=${fixture.glovesId}`)
    const form = page.locator('[data-receive-form]')

    await form.locator('[data-field="quantity"]').fill(String(quantity))
    await form.locator('[data-field="unit_cost"]').fill('1.50')
    await form.locator('[data-field="lot_number"]').fill(lot)
    await form.locator('[data-field="expires_on"]').fill(expiresOn)
    await form.locator('[data-submit-receive]').click()
    await page.waitForURL(new RegExp(`/supplies/items/${fixture.glovesId}$`), { timeout: 120000 })
  }

  await receive(`LATE-${RUN}`, 30, '2030-06-01')
  await receive(`SOON-${RUN}`, 20, '2029-01-01')
  await expect(page.locator(`[data-lot="SOON-${RUN}"]`)).toBeVisible()
  await expect(page.locator('[data-item-total]')).toHaveAttribute('data-item-total', '50')

  await open(page, `/supplies/receive?room=${fixture.roomId}&item=${fixture.harnessId}`)
  const form = page.locator('[data-receive-form]')

  await form.locator('[data-field="quantity"]').fill('2')
  await form.locator('[data-serial="0"]').fill(`SN-A-${RUN}`)
  await form.locator('[data-serial="1"]').fill(`SN-B-${RUN}`)
  await form.locator('[data-submit-receive]').click()
  await page.waitForURL(new RegExp(`/supplies/items/${fixture.harnessId}$`), { timeout: 120000 })
  await expect(page.locator('[data-unit-row]')).toHaveCount(2)
})

test('issue: missing training is refused, then issued with an override and a signature', async ({ page }) => {
  await login(page)
  const fill = async () => {
    await open(page, `/supplies/issue?room=${fixture.roomId}`)
    const form = page.locator('[data-issue-form]')

    await form.locator('[data-person-search]').fill(fixture.employeeNumber)
    await form.locator(`[data-person="${fixture.employeeNumber}"]`).click()
    await expect(form.locator('[data-recipient]')).toBeVisible()
    await form.locator('[data-field="line-0-item"]').selectOption(fixture.glovesId)
    await form.locator('[data-field="line-0-quantity"]').fill('5')
    await form.locator('[data-add-line]').click()
    await form.locator('[data-field="line-1-item"]').selectOption(fixture.harnessId)
    await form.locator('[data-line="1"] input[data-unit]').first().check()
    await expect(form.locator('[data-field="line-1-assign"]')).toBeChecked()
    await expect(form.locator(`[data-training-missing="${fixture.harnessId}"]`)).toBeVisible({ timeout: 60000 })

    return form
  }

  // Overrides are off: the issue is refused.
  let form = await fill()

  await expect(form.locator('[data-field="training_override_reason"]')).toHaveCount(0)
  await drawSignature(page)
  await form.locator('[data-submit-issue]').click()
  await expect(page.getByText('The person needs current training for an item on the list.')).toBeVisible()
  expect(await rest(`forge_supply_issues?supply_location_id=eq.${fixture.roomId}&select=id`)).toHaveLength(0)

  // Allowed with a reason.
  setOverride(true)
  form = await fill()
  await form.locator('[data-field="training_override_reason"]').fill('Course booked; supervised until then.')
  await drawSignature(page)
  await form.locator('[data-submit-issue]').click()
  await page.waitForURL(/\/supplies\/issues\/[0-9a-f-]{36}$/, { timeout: 120000 })
  fixture.issueId = idFrom(page, '/supplies/issues/')

  await expect(page.locator('[data-issue-line]')).toHaveCount(2)
  await expect(page.locator('[data-override]')).toContainText('Course booked')
  await expect(page.locator('[data-signature-image]')).toBeVisible()

  const lots = await rest(`forge_supply_lots?item_id=eq.${fixture.glovesId}&select=lot_number,quantity`)
  const byLot = Object.fromEntries(lots.map(lot => [lot.lot_number, Number(lot.quantity)]))

  expect(byLot).toEqual({ [`SOON-${RUN}`]: 15, [`LATE-${RUN}`]: 30 })

  const units = await rest(`forge_supply_serials?item_id=eq.${fixture.harnessId}&select=status,assigned_personnel_id`)

  expect(units.filter(unit => unit.status === 'assigned').map(unit => unit.assigned_personnel_id)).toEqual([
    fixture.personnelId
  ])
})

test('the harness comes back damaged and is scrapped', async ({ page }) => {
  await login(page)
  await open(page, `/supplies/assignments?person=${fixture.personnelId}`)
  const row = page.locator('[data-assignment-status="assigned"]').filter({ hasText: HARNESS })

  await expect(row).toHaveCount(1)
  await row.locator('[data-action="return-assignment"]').click()
  await page.locator('[data-return-condition]').selectOption('damaged')
  await expect(page.locator('[data-return-disposition]')).toHaveAttribute('data-return-disposition', 'scrap')
  await page.locator('[data-action-confirm="return-assignment"]').click()
  await expect(page.locator('[data-action-confirm="return-assignment"]')).toHaveCount(0, { timeout: 120000 })

  const [assignment] = await rest(
    `forge_supply_assignments?item_id=eq.${fixture.harnessId}&select=status,return_condition,return_disposition`
  )

  expect(assignment).toEqual({ status: 'returned', return_condition: 'damaged', return_disposition: 'scrap' })

  const units = await rest(`forge_supply_serials?item_id=eq.${fixture.harnessId}&select=status&order=status`)

  expect(units.map(unit => unit.status)).toEqual(['available', 'out_of_service'])
})

test('an adjustment with a reason shows in the movements', async ({ page }) => {
  await login(page)
  await open(page, `/supplies/adjust?room=${fixture.roomId}&item=${fixture.glovesId}`)
  const form = page.locator('[data-adjust-form]')

  await form.locator('[data-field="room"]').selectOption(fixture.roomId)
  await form.locator('[data-field="item"]').selectOption(fixture.glovesId)
  const lot = form.locator('[data-field="lot"]')

  await lot.selectOption(await lot.locator('option', { hasText: `SOON-${RUN}` }).getAttribute('value'))
  // Counted: the SOON lot really holds 12 of its 15.
  await form.locator('[data-field="quantity"]').fill('12')
  await form.locator('[data-field="reason"]').fill('Torn pairs thrown out')
  await form.locator('[data-submit-adjust]').click()
  await page.waitForURL(new RegExp(`/supplies/items/${fixture.glovesId}$`), { timeout: 120000 })
  await expect(page.locator('[data-movement="adjust"]')).toHaveCount(1)
  await expect(page.locator('[data-item-total]')).toHaveAttribute('data-item-total', '42')

  await open(page, '/supplies/movements')
  await expect(page.locator('main')).toContainText('Torn pairs thrown out')
})

test('an employee without supplies rights cannot open the module', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await page.goto(baseURL + '/supplies', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[data-issue-form], a[href="/supplies/issue"]')).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('STOCK VALUE')
})
