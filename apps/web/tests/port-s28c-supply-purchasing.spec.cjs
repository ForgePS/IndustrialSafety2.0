/**
 * Port slice 28c browser checks: vendors, reorder, purchase orders and receiving, purchase requests, counts, unit
 * inspections, kits and recalls.
 *
 * - A vendor is added and sells the vests, preferred, at 4.25.
 * - Vests are low (2 of a reorder point of 5): Reorder makes a draft order to the preferred vendor for the reorder
 *   quantity (20 at 4.25). It is marked ordered, 12 are received (stock 2 → 14), and it is closed short.
 * - A purchase request for 5 vests is raised, approved and put on a new order to the vendor.
 * - A count of the supply room finds one vest missing; submitting it posts the difference (14 → 13).
 * - The harness is inspected from its item page and fails: the unit goes out of service.
 * - A first aid kit is set up to hold 2 vests; it needs restocking, and a restock from the supply room makes it ready
 *   (13 → 11).
 * - A recall of every harness finds the unit; it is quarantined and the recall is closed.
 *
 * Everything is tagged "PW-S28C ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s28c-supply-purchasing.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S28C'
const RUN = Date.now().toString().slice(-6)
const ROOM = `${TAG} Crib ${RUN}`
const VENDOR = `${TAG} Vendor ${RUN}`
const VESTS = `${TAG} Vests ${RUN}`
const HARNESS = `${TAG} Harness ${RUN}`
const KIT = `${TAG} Kit ${RUN}`
const RECALL = `${TAG} Recall ${RUN}`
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
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

/** Choose the option whose text contains `text`. */
const choose = async (select, text) =>
  select.selectOption(await select.locator('option', { hasText: text }).first().getAttribute('value'))

/** Open an action dialog by name, optionally fill it, and confirm it. */
const act = async (page, name, fill) => {
  await page.locator(`[data-action="${name}"]`).click()
  const confirm = page.locator(`[data-action-confirm="${name}"]`)

  await expect(confirm).toBeVisible()
  if (fill) await fill(page.getByRole('dialog'))
  await confirm.click()
  await expect(confirm).toBeHidden({ timeout: 60000 })
}

const onHand = async itemId => {
  const [row] = await rest(`forge_supply_stock?item_id=eq.${itemId}&supply_location_id=eq.${fixture.room}&variant_id=is.null&select=on_hand`)

  return Number(row.on_hand)
}

const one = async (table, query) => (await rest(`${table}?${query}`))[0]
const idFromUrl = page => new URL(page.url()).pathname.split('/').pop()

test.beforeAll(async () => {
  const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }

  fixture.room = await rpc('forge_supply_location_save', {
    ...actor,
    p_supply_location_id: null,
    p_data: { location_id: LOCATION, name: ROOM, code: `S8C-${RUN}` }
  })
  fixture.vests = await rpc('forge_supply_item_save', {
    ...actor,
    p_item_id: null,
    p_data: { name: VESTS, reorder_point: '5', reorder_quantity: '20', standard_cost: '5' }
  })
  fixture.harness = await rpc('forge_supply_item_save', {
    ...actor,
    p_item_id: null,
    p_data: { name: HARNESS, inventory_type: 'serialized', serial_tracking: true, inspection_interval_days: '180' }
  })
  await rpc('forge_supply_receive', { ...actor, p_data: { supply_location_id: fixture.room, item_id: fixture.vests, quantity: '2' } })
  const received = await rpc('forge_supply_receive', {
    ...actor,
    p_data: { supply_location_id: fixture.room, item_id: fixture.harness, quantity: '1', serials: [`${TAG}-SN-${RUN}`] }
  })

  fixture.unit = received.serial_ids[0]
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s28_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name = '${ROOM}';
    create temp table s28_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name in ('${VESTS}', '${HARNESS}');
    create temp table s28_vendors on commit drop as select id from public.forge_supply_vendors where organization_id = '${ORG}' and name = '${VENDOR}';
    create temp table s28_pos on commit drop as select id from public.forge_supply_purchase_orders where vendor_id in (select id from s28_vendors) or supply_location_id in (select id from s28_rooms);
    create temp table s28_kits on commit drop as select id from public.forge_supply_kits where supply_location_id in (select id from s28_rooms);
    create temp table s28_recalls on commit drop as select id from public.forge_supply_recalls where item_id in (select id from s28_items);
    create temp table s28_counts on commit drop as select id from public.forge_supply_counts where supply_location_id in (select id from s28_rooms);
    create temp table s28_prs on commit drop as select id from public.forge_supply_purchase_requests where supply_location_id in (select id from s28_rooms);
    delete from public.forge_supply_recall_matches where recall_id in (select id from s28_recalls);
    delete from public.forge_supply_kit_checks where kit_id in (select id from s28_kits);
    delete from public.forge_supply_kit_contents where kit_id in (select id from s28_kits);
    delete from public.forge_supply_inspections where item_id in (select id from s28_items);
    delete from public.forge_supply_count_lines where count_id in (select id from s28_counts);
    delete from public.forge_supply_movements where item_id in (select id from s28_items);
    delete from public.forge_supply_receipt_lines where receipt_id in (select id from public.forge_supply_receipts where purchase_order_id in (select id from s28_pos));
    delete from public.forge_supply_receipts where purchase_order_id in (select id from s28_pos);
    delete from public.forge_supply_purchase_order_lines where purchase_order_id in (select id from s28_pos);
    delete from public.forge_supply_purchase_request_lines where purchase_request_id in (select id from s28_prs);
    delete from public.forge_supply_purchase_requests where id in (select id from s28_prs);
    delete from public.forge_supply_purchase_orders where id in (select id from s28_pos);
    delete from public.forge_supply_vendor_items where vendor_id in (select id from s28_vendors) or item_id in (select id from s28_items);
    delete from public.forge_supply_activity where subject_id in (select id from s28_vendors union all select id from s28_pos union all select id from s28_prs
      union all select id from s28_kits union all select id from s28_recalls union all select id from s28_counts);
    delete from public.forge_supply_recalls where id in (select id from s28_recalls);
    delete from public.forge_supply_kits where id in (select id from s28_kits);
    delete from public.forge_supply_counts where id in (select id from s28_counts);
    delete from public.forge_supply_vendors where id in (select id from s28_vendors);
    delete from public.forge_supply_activity where subject_id in (select id from public.forge_supply_serials where item_id in (select id from s28_items));
    delete from public.forge_supply_serials where item_id in (select id from s28_items);
    delete from public.forge_supply_lots where item_id in (select id from s28_items);
    delete from public.forge_supply_stock where item_id in (select id from s28_items);
    delete from public.forge_supply_activity where subject_id in (select id from s28_items union all select id from s28_rooms);
    delete from public.forge_supply_items where id in (select id from s28_items);
    delete from public.forge_supply_locations where id in (select id from s28_rooms);
    commit;`)
})

test('a vendor is added and sells the vests, preferred', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/vendors/new')
  const form = page.locator('[data-vendor-form="new"]')

  await form.locator('[data-field="name"]').fill(VENDOR)
  await form.locator('[data-field="email"]').fill('orders@vendor.example')
  await form.locator('[data-save-vendor]').click()
  await page.waitForURL(url => /^\/supplies\/vendors\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.vendor = idFromUrl(page)

  await act(page, 'add-vendor-item', async dialog => {
    await choose(dialog.locator('[data-field="item_id"]'), VESTS)
    await dialog.locator('[data-field="unit_cost"]').fill('4.25')
    await dialog.locator('[data-field="preferred"]').check()
  })
  const row = page.locator(`[data-vendor-item="${VESTS}"]`)

  await expect(row).toBeVisible()
  await expect(row.locator('[data-preferred]')).toBeVisible()
  await expect(row).toContainText('4.25')
})

test('reorder drafts an order to the preferred vendor; it is ordered, partly received and closed short', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/orders/reorder')
  const form = page.locator('[data-reorder-form]')
  const row = form.locator(`[data-reorder-row="${VESTS}"]`)

  await expect(row).toContainText(VENDOR)
  await expect(row).toContainText('20')
  // Only this run's row: other low stock in the dev database stays as it is.
  for (const box of await form.locator('input[type="checkbox"]').all()) await box.uncheck()
  await row.locator('input[type="checkbox"]').check()
  await form.locator('[data-make-orders]').click()
  await page.waitForURL(url => /^\/supplies\/orders\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.order = idFromUrl(page)

  const order = await one('forge_supply_purchase_orders', `id=eq.${fixture.order}&select=status,vendor_id,total`)

  expect(order.status).toBe('draft')
  expect(order.vendor_id).toBe(fixture.vendor)
  expect(Number(order.total)).toBe(85)
  await expect(page.locator(`[data-order-line="${VESTS}"]`)).toContainText('20')
  await expect(page.locator('[data-order-total]')).toContainText('85.00')

  await act(page, 'place-order', dialog => dialog.locator('[data-field="vendor_reference"]').fill(`CONF-${RUN}`))
  await expect.poll(async () => (await one('forge_supply_purchase_orders', `id=eq.${fixture.order}&select=status`)).status).toBe('ordered')

  await open(page, `/supplies/orders/${fixture.order}`)
  await page.locator('[data-receive-link]').click()
  await page.waitForURL(url => url.pathname.endsWith('/receive'), { timeout: 240000 })
  const line = page.locator(`[data-receive-line="${VESTS}"]`)

  await line.locator('[data-field="quantity"]').fill('12')
  await page.locator('[data-save-receipt]').click()
  await page.waitForURL(url => url.pathname === `/supplies/orders/${fixture.order}`, { timeout: 240000 })
  await expect(page.locator('[data-receipt]')).toHaveCount(1)
  expect(await onHand(fixture.vests)).toBe(14)
  expect((await one('forge_supply_purchase_orders', `id=eq.${fixture.order}&select=status`)).status).toBe('partially_received')

  await act(page, 'close-order', dialog => dialog.locator('[data-field="reason"]').fill('Backordered for months'))
  await expect.poll(async () => (await one('forge_supply_purchase_orders', `id=eq.${fixture.order}&select=status`)).status).toBe('closed')
})

test('a purchase request is raised, approved and put on an order', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/orders/requests/new')
  const form = page.locator('[data-purchase-request-form]')

  await choose(form.locator('[data-field="supply_location_id"]'), ROOM)
  const line = form.locator('[data-line="0"]')

  await choose(line.locator('[data-field="item_id"]'), VESTS)
  await line.locator('[data-field="quantity"]').fill('5')
  await form.locator('[data-field="reason"]').fill('Summer hires start Monday')
  await form.locator('[data-submit-purchase-request]').click()
  await page.waitForURL(url => /^\/supplies\/orders\/requests\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.request = idFromUrl(page)

  await act(page, 'approve-pr')
  await expect.poll(async () => (await one('forge_supply_purchase_requests', `id=eq.${fixture.request}&select=status`)).status).toBe('approved')
  await open(page, `/supplies/orders/requests/${fixture.request}`)

  await page.locator('[data-action="order-pr"]').click()
  const dialog = page.getByRole('dialog')

  await choose(dialog.locator('[data-field="vendor_id"]'), VENDOR)
  await page.locator('[data-action-confirm="order-pr"]').click()
  await page.waitForURL(url => /^\/supplies\/orders\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })

  const request = await one('forge_supply_purchase_requests', `id=eq.${fixture.request}&select=status,purchase_order_id`)

  expect(request.status).toBe('ordered')
  expect(request.purchase_order_id).toBe(idFromUrl(page))
  await expect(page.locator(`[data-order-line="${VESTS}"]`)).toContainText('5')
})

test('a count of the supply room posts the missing vest', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/counts')
  const start = page.locator('[data-start-count]')

  await choose(start.locator('[data-field="supply_location_id"]'), ROOM)
  await start.locator('[data-start-count-button]').click()
  await page.waitForURL(url => /^\/supplies\/counts\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.count = idFromUrl(page)

  const lines = await rest(`forge_supply_count_lines?count_id=eq.${fixture.count}&select=item_id,expected&order=line_number`)

  expect(lines.map(line => line.item_id)).toEqual([fixture.vests])
  const sheet = page.locator('[data-count-sheet]')

  await sheet.locator(`[data-count-line="${VESTS}"] [data-field="counted"]`).fill(String(Number(lines[0].expected) - 1))
  await expect(sheet.locator('[data-difference]')).toContainText('-1')
  page.once('dialog', dialog => dialog.accept())
  await sheet.locator('[data-submit-count]').click()
  await expect.poll(async () => (await one('forge_supply_counts', `id=eq.${fixture.count}&select=status`)).status, { timeout: 60000 }).toBe('completed')
  expect(await onHand(fixture.vests)).toBe(13)
})

test('the harness fails its inspection and goes out of service', async ({ page }) => {
  await login(page)
  await open(page, `/supplies/items/${fixture.harness}`)
  await page.locator('[data-inspect-unit]').first().click()
  await page.waitForURL(url => url.pathname === '/supplies/inspections/new', { timeout: 240000 })
  const form = page.locator('[data-inspection-form]')

  await form.locator('[data-result="fail"]').check()
  await form.locator('[data-field="deficiencies"]').fill('Frayed webbing at the dorsal D-ring')
  await form.locator('[data-save-inspection]').click()
  await page.waitForURL(url => /^\/supplies\/inspections\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })

  await expect(page.locator('[data-inspection-result="fail"]').first()).toBeVisible()
  await expect(page.locator('[data-inspection-details]')).toContainText('Damaged')
  expect((await one('forge_supply_serials', `id=eq.${fixture.unit}&select=status`)).status).toBe('out_of_service')
})

test('a kit is set up, needs restocking, and is restocked from the supply room', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/kits/new')
  const form = page.locator('[data-kit-form="new"]')

  await form.locator('[data-field="name"]').fill(KIT)
  await choose(form.locator('[data-field="supply_location_id"]'), ROOM)
  await form.locator('[data-field="placement"]').fill('Weld bay, north wall')
  const content = form.locator('[data-content="0"]')

  await choose(content.locator('[data-field="item_id"]'), VESTS)
  await content.locator('[data-field="expected_quantity"]').fill('2')
  await form.locator('[data-save-kit]').click()
  await page.waitForURL(url => /^\/supplies\/kits\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.kit = idFromUrl(page)

  await expect(page.locator('[data-kit-status="needs_restock"]').first()).toBeVisible()
  await expect(page.locator(`[data-kit-content="${VESTS}"]`)).toHaveAttribute('data-content-state', 'short')

  await act(page, 'restock-kit')
  await expect.poll(async () => (await one('forge_supply_kits', `id=eq.${fixture.kit}&select=status`)).status).toBe('ready')
  expect(await onHand(fixture.vests)).toBe(11)
  await open(page, `/supplies/kits/${fixture.kit}`)
  await expect(page.locator('[data-kit-check="restock"]')).toHaveCount(1)
})

test('a recall of every harness finds the unit; it is quarantined and the recall closed', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/recalls/new')
  const form = page.locator('[data-recall-form="new"]')

  await form.locator('[data-field="title"]').fill(RECALL)
  await choose(form.locator('[data-field="item_id"]'), HARNESS)
  await form.locator('[data-field="action_required"]').fill('Take out of service and return to the maker.')
  await form.locator('[data-save-recall]').click()
  await page.waitForURL(url => /^\/supplies\/recalls\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  fixture.recall = idFromUrl(page)

  const matches = page.locator('[data-recall-matches] [data-match-row]')

  await expect(matches).toHaveCount(1)
  await expect(page.locator('[data-action="close-recall"]')).toBeDisabled()
  await matches.first().locator('input[type="checkbox"]').check()
  await page.locator('[data-field="recall_action"]').selectOption('quarantine')
  await page.locator('[data-recall-apply]').click()
  await expect
    .poll(async () => (await rest(`forge_supply_recall_matches?recall_id=eq.${fixture.recall}&select=status`)).map(match => match.status))
    .toEqual(['quarantined'])

  await open(page, `/supplies/recalls/${fixture.recall}`)
  await act(page, 'close-recall', dialog => dialog.locator('[data-field="note"]').fill('Units held for the maker'))
  await expect.poll(async () => (await one('forge_supply_recalls', `id=eq.${fixture.recall}&select=status`)).status).toBe('closed')
})

test('the settings page has the 28c settings', async ({ page }) => {
  await login(page)
  await open(page, '/supplies/settings')
  for (const key of ['require_po_approval', 'enable_purchase_requests', 'require_count_approval', 'blind_counts', 'inspection_warning_days'])
    await expect(page.locator(`[data-setting="${key}"]`)).toBeVisible()
})
