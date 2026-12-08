/**
 * Port slice 28c database checks: Safety Supplies purchasing, counts, inspections, kits and recalls.
 *
 * Vendors and what they sell (one preferred vendor per item); purchase requests (turned off, approve, reject, put on an
 * order, back to approved when the order is cancelled); purchase orders (draft lines and costs, approval by someone else,
 * ordering, receiving in parts with lots and serial numbers, never past what was ordered, receipts, the vendor's last price,
 * closing short, cancelling); reorder from low stock less what is on order; cycle counts (per lot, blind, stock moving
 * during the count, approval, sending back, one open count per room); unit inspections (next date, failing takes a unit
 * out of service, passing puts it back); kits (contents, restock from lots, checks, expiry, out of service); recalls
 * (finding lots, units, stock and people, quarantine, remove, clear, closing); guards; no direct access; permissions.
 * Run: node apps/web/tests/port-s28c-supply-purchasing-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const PERSON = '60000000-0000-4000-8000-000000003002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S28C ${RUN}`
const CODE = `S8C${RUN}`
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgo='

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: {
      apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  return { status: response.status, data }
}

const rest = (table, query = '', options = {}) => request('/rest/v1/' + table + (query ? '?' + query : ''), options)
const rpc = (fn, body, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body })

async function ok(promise, label) {
  const result = await promise

  if (result.status >= 300) throw new Error(label + ' failed: ' + result.status + ' ' + JSON.stringify(result.data))

  return result.data
}

async function fails(promise, pattern, label) {
  const result = await promise

  assert.ok(
    result.status >= 400,
    label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data)
  )
  assert.match(String(result.data?.message || JSON.stringify(result.data)), pattern, label)
}

async function signIn(email) {
  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!' })
  })
  const data = await response.json()

  if (!data.access_token) throw new Error('Sign-in failed for ' + email)

  return data
}

const psql = sql =>
  execFileSync(
    'docker',
    ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }
  )

/** Run SQL as postgres (triggers fire); `workflow` turns the supply workflow flag on first. Returns 'ok' or the error. */
const asPostgres = (sql, workflow) => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: `begin; ${workflow ? "select set_config('forge.supply_workflow', 'on', true);" : ''} ${sql}; rollback;`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}

const today = () => psql(`select public.forge_supply_today('${ORG}');`).trim()
const addDays = (date, days) => {
  const value = new Date(date + 'T00:00:00Z')

  value.setUTCDate(value.getUTCDate() + days)

  return value.toISOString().slice(0, 10)
}

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const as = userId => ({ p_organization_id: ORG, p_actor_user_id: userId })
const roomSave = data =>
  rpc('forge_supply_location_save', {
    ...actor,
    p_supply_location_id: null,
    p_data: { location_id: LOCATION, ...data, name: `${TAG} ${data.name}` }
  })
const itemSave = data =>
  rpc('forge_supply_item_save', { ...actor, p_item_id: null, p_data: { ...data, name: `${TAG} ${data.name}` } })
const receive = data => rpc('forge_supply_receive', { ...actor, p_data: data })
const settings = data => ok(rpc('forge_supply_save_settings', { ...actor, p_data: data }), 'settings')
const num = value => (value === null || value === undefined ? null : Number(value))
const stock = async (itemId, roomId) => {
  const rows = await ok(
    rest('forge_supply_stock', `item_id=eq.${itemId}&supply_location_id=eq.${roomId}&variant_id=is.null&select=on_hand,reserved,available,last_counted_at`),
    'stock'
  )

  return rows[0] ? { ...rows[0], on_hand: num(rows[0].on_hand), available: num(rows[0].available) } : null
}
const row = async (table, id) => (await ok(rest(table, `id=eq.${id}&select=*`), table))[0]
const rows = (table, query) => ok(rest(table, query), table)

const vendorSave = (data, id = null) =>
  rpc('forge_supply_vendor_save', { ...actor, p_vendor_id: id, p_data: { ...data, name: data.name ? `${TAG} ${data.name}` : data.name } })
const vendorItem = (data, id = null) => rpc('forge_supply_vendor_item_save', { ...actor, p_vendor_item_id: id, p_data: data })
const poSave = (data, id = null, user = ADMIN) => rpc('forge_supply_po_save', { ...as(user), p_po_id: id, p_data: data })
const po = (fn, id, data, user = ADMIN) =>
  rpc('forge_supply_po_' + fn, { ...as(user), p_po_id: id, ...(data === undefined ? {} : { p_data: data }) })
const pr = (fn, id, data, user = ADMIN) => rpc('forge_supply_pr_' + fn, { ...as(user), p_request_id: id, p_data: data })
const poLines = async id =>
  (await rows('forge_supply_purchase_order_lines', `purchase_order_id=eq.${id}&select=*&order=line_number`)).map(line => ({
    ...line,
    quantity_ordered: num(line.quantity_ordered),
    quantity_received: num(line.quantity_received),
    unit_cost: num(line.unit_cost),
    line_total: num(line.line_total)
  }))
const count = (fn, id, data, user = ADMIN) =>
  rpc('forge_supply_count_' + fn, { ...as(user), p_count_id: id, ...(data === undefined ? {} : { p_data: data }) })
const countLines = async id =>
  (await rows('forge_supply_count_lines', `count_id=eq.${id}&select=*&order=line_number`)).map(line => ({
    ...line,
    expected: num(line.expected),
    counted: num(line.counted),
    variance: num(line.variance)
  }))
const inspect = (serialId, data) => rpc('forge_supply_inspect', { ...actor, p_serial_id: serialId, p_data: data })
const kit = (fn, id, data) => rpc('forge_supply_kit_' + fn, { ...actor, p_kit_id: id, p_data: data })
const contents = async id =>
  (await rows('forge_supply_kit_contents', `kit_id=eq.${id}&select=*`)).map(line => ({
    ...line,
    expected_quantity: num(line.expected_quantity),
    current_quantity: num(line.current_quantity)
  }))
const recall = (fn, id, data) =>
  rpc('forge_supply_recall_' + fn, { ...actor, p_recall_id: id, ...(data === undefined ? {} : { p_data: data }) })

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY)
    throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const hadSettings =
    psql(`select count(*) from public.forge_supply_settings where organization_id = '${ORG}';`).trim() === '1'
  const originalSettings = psql(`select row_to_json(s) from public.forge_supply_settings_for('${ORG}') s;`).trim()
  const day = today()

  try {
    // -----------------------------------------------------------------------
    // Setup: rooms and items
    // -----------------------------------------------------------------------
    await settings({
      allow_negative_stock: false,
      require_signature: true,
      allow_training_override: false,
      require_count_approval: false,
      blind_counts: false,
      require_po_approval: false,
      enable_purchase_requests: true
    })
    const defaults = psql(`select row_to_json(s) from public.forge_supply_settings_for('${OTHER_ORG}') s;`).trim()

    assert.match(defaults, /"enable_purchase_requests":true/, 'purchase requests on by default')
    assert.match(defaults, /"inspection_warning_days":14/)
    const room = await ok(roomSave({ name: 'Main crib', code: `${CODE}-M` }), 'room')
    const empty = await ok(roomSave({ name: 'Empty crib', code: `${CODE}-E` }), 'empty room')
    const gloves = await ok(itemSave({ name: 'Gloves', unit_of_measure: 'PR', standard_cost: '2.00' }), 'gloves')
    const wash = await ok(
      itemSave({ name: 'Eyewash', inventory_type: 'lot_controlled', lot_tracking: true, expiration_tracking: true }),
      'eyewash'
    )
    const harness = await ok(
      itemSave({ name: 'Harness', inventory_type: 'serialized', serial_tracking: true, inspection_interval_days: '180' }),
      'harness'
    )
    const vests = await ok(itemSave({ name: 'Vests', reorder_point: '5', reorder_quantity: '20' }), 'vests')
    const tape = await ok(itemSave({ name: 'Tape', reorder_point: '2' }), 'tape')
    const masks = await ok(itemSave({ name: 'Masks', reorder_point: '1' }), 'masks')

    // -----------------------------------------------------------------------
    // Vendors and what they sell
    // -----------------------------------------------------------------------
    await fails(rpc('forge_supply_vendor_save', { ...actor, p_vendor_id: null, p_data: { name: ' ' } }), /vendor's name/, 'vendor name')
    await fails(vendorSave({ name: 'Bad mail', email: 'nope' }), /valid email/, 'vendor email')
    const acme = await ok(
      vendorSave({ name: 'Acme Safety', email: 'orders@acme.test', payment_terms: 'Net 30', account_number: 'A-1' }),
      'acme'
    )
    const bolt = await ok(vendorSave({ name: 'Bolt Supply' }), 'bolt')

    await fails(vendorSave({ name: 'acme safety' }), /already a vendor/, 'vendor names are unique (any case)')
    const acmeRow = await row('forge_supply_vendors', acme)

    assert.match(acmeRow.vendor_number, /^VEN-\d{6}$/)
    assert.equal(acmeRow.status, 'active')
    const acmeGloves = await ok(
      vendorItem({ vendor_id: acme, item_id: gloves, vendor_part_number: 'AG-1', unit_cost: '1.50', minimum_order: '12', preferred: true }),
      'acme gloves'
    )
    const boltGloves = await ok(vendorItem({ vendor_id: bolt, item_id: gloves, unit_cost: '1.40', preferred: true }), 'bolt gloves')

    assert.equal((await row('forge_supply_vendor_items', acmeGloves)).preferred, false, 'one preferred vendor per item')
    assert.equal((await row('forge_supply_vendor_items', boltGloves)).preferred, true)
    await fails(vendorItem({ vendor_id: acme, item_id: gloves }), /already lists/, 'one line per vendor and item')
    await ok(vendorItem({ unit_cost: '1.50', minimum_order: '12', vendor_part_number: 'AG-1', preferred: true }, acmeGloves), 'acme preferred again')
    assert.equal((await row('forge_supply_vendor_items', boltGloves)).preferred, false)
    await ok(vendorItem({ vendor_id: acme, item_id: vests, unit_cost: '8', preferred: true }), 'acme vests')
    await ok(vendorItem({ vendor_id: acme, item_id: wash, unit_cost: '4.25' }), 'acme eyewash')
    await ok(rpc('forge_supply_vendor_item_remove', { ...actor, p_vendor_item_id: boltGloves }), 'remove bolt gloves')
    assert.equal((await rows('forge_supply_vendor_items', `id=eq.${boltGloves}&select=id`)).length, 0)
    await ok(vendorSave({ name: 'Bolt Supply', status: 'inactive' }, bolt), 'bolt inactive')
    console.log('ok - vendors and what they sell')

    // -----------------------------------------------------------------------
    // Purchase requests
    // -----------------------------------------------------------------------
    await settings({ enable_purchase_requests: false })
    await fails(
      rpc('forge_supply_pr_submit', { ...actor, p_data: { supply_location_id: room, lines: [{ item_id: gloves, quantity: 1 }] } }),
      /turned off/,
      'purchase requests can be turned off'
    )
    await settings({ enable_purchase_requests: true })
    await fails(
      rpc('forge_supply_pr_submit', { ...actor, p_data: { supply_location_id: room, lines: [] } }),
      /at least one item/,
      'a request needs an item'
    )
    await fails(
      rpc('forge_supply_pr_submit', { ...actor, p_data: { supply_location_id: room, vendor_id: bolt, lines: [{ item_id: gloves, quantity: 1 }] } }),
      /active vendor/,
      'inactive vendors cannot be suggested'
    )
    const request = await ok(
      rpc('forge_supply_pr_submit', {
        ...as(USER),
        p_data: {
          supply_location_id: room,
          vendor_id: acme,
          reason: 'Running low before the shutdown',
          lines: [
            { item_id: gloves, quantity: '24' },
            { description: 'Spill pillows', quantity: '2', estimated_unit_cost: '30' },
            { item_id: null, description: ' ' }
          ]
        }
      }),
      'submit request'
    )

    assert.match(request.request_number, /^PRQ-\d{6}$/)
    assert.equal((await rows('forge_supply_purchase_request_lines', `purchase_request_id=eq.${request.id}&select=id`)).length, 2)
    await fails(pr('decide', request.id, { approve: false }), /reason for rejecting/, 'rejecting needs a reason')
    await fails(pr('order', request.id, {}), /submitted/, 'only approved requests are ordered')
    await ok(pr('decide', request.id, { approve: true, note: 'OK' }), 'approve request')
    const requestPo = await ok(pr('order', request.id, {}), 'order request')
    const requestRow = await row('forge_supply_purchase_requests', request.id)

    assert.equal(requestRow.status, 'ordered')
    assert.equal(requestRow.purchase_order_id, requestPo)
    const fromRequest = await poLines(requestPo)

    assert.deepEqual(
      fromRequest.map(line => [line.item_id, line.description, line.quantity_ordered, line.unit_cost, line.vendor_part_number]),
      [
        [gloves, null, 24, 1.5, 'AG-1'],
        [null, 'Spill pillows', 2, 0, null]
      ],
      'request lines become order lines at the vendor price'
    )
    assert.ok(fromRequest.every(line => line.purchase_request_line_id), 'lines keep their request line')
    assert.equal(num((await row('forge_supply_purchase_orders', requestPo)).subtotal), 36)
    await ok(po('cancel', requestPo, {}), 'cancel the draft')
    assert.equal((await row('forge_supply_purchase_requests', request.id)).status, 'approved', 'back to approved')
    assert.equal((await row('forge_supply_purchase_requests', request.id)).purchase_order_id, null)
    const rejected = await ok(
      rpc('forge_supply_pr_submit', { ...actor, p_data: { supply_location_id: room, lines: [{ item_id: tape, quantity: 1 }] } }),
      'second request'
    )

    await ok(pr('decide', rejected.id, { approve: false, note: 'Use the stock in the other room' }), 'reject')
    await fails(pr('cancel', rejected.id, {}), /rejected/, 'a rejected request is closed')
    await ok(pr('cancel', request.id, { reason: 'Ordered by phone' }), 'cancel approved request')
    console.log('ok - purchase requests: approve, reject, order, back to approved, cancel')

    // -----------------------------------------------------------------------
    // Purchase orders: lines, approval, ordering, receiving
    // -----------------------------------------------------------------------
    await fails(poSave({ vendor_id: bolt, supply_location_id: room }), /active vendor/, 'inactive vendor')
    await fails(poSave({ vendor_id: acme, supply_location_id: null }), /ships to/, 'ship-to room')
    const order = await ok(
      poSave({
        vendor_id: acme,
        supply_location_id: room,
        tax: '3.10',
        shipping: '12',
        lines: [
          { item_id: gloves, quantity: '24' },
          { item_id: wash, quantity: '10', unit_cost: '4' },
          { item_id: harness, quantity: '2', unit_cost: '120' },
          { description: 'Freight insurance', quantity: '1', unit_cost: '5' }
        ]
      }),
      'new order'
    )
    let orderRow = await row('forge_supply_purchase_orders', order)

    assert.match(orderRow.po_number, /^PO-\d{6}$/)
    assert.equal(orderRow.status, 'draft')
    assert.equal(orderRow.location_id, LOCATION)
    assert.equal(num(orderRow.subtotal), 36 + 40 + 240 + 5)
    assert.equal(num(orderRow.total), 321 + 3.1 + 12)
    await fails(
      poSave({ lines: [{ item_id: harness, quantity: '1.5', unit_cost: '120' }] }, order),
      /whole units/,
      'serialized items are ordered whole'
    )
    let lines = await poLines(order)
    const editLines = lines.map(line => ({
      id: line.id,
      item_id: line.item_id,
      description: line.description,
      quantity: String(line.quantity_ordered),
      unit_cost: String(line.unit_cost)
    }))

    editLines[0].quantity = '36'
    await ok(poSave({ vendor_id: acme, supply_location_id: room, tax: '3.10', shipping: '12', lines: editLines.slice(0, 3) }, order), 'edit lines')
    lines = await poLines(order)
    assert.equal(lines.length, 3, 'lines left out are removed')
    assert.equal(lines[0].quantity_ordered, 36)
    assert.equal(num((await row('forge_supply_purchase_orders', order)).subtotal), 54 + 40 + 240)

    await settings({ require_po_approval: true })
    await fails(po('order', order, {}), /needs approval/, 'approval first when required')
    await fails(po('approve', order), /someone other than who wrote/i, 'the writer cannot approve')
    await ok(po('approve', order, undefined, USER), 'another user approves')
    await fails(poSave({ notes: 'x' }, order), /approved/, 'an approved order is not edited')
    await fails(po('receive', order, { lines: [] }), /approved/, 'nothing is received before ordering')
    await ok(po('order', order, { vendor_reference: 'SO-991' }), 'order')
    orderRow = await row('forge_supply_purchase_orders', order)
    assert.equal(orderRow.status, 'ordered')
    assert.equal(orderRow.order_date, day)
    assert.equal(orderRow.vendor_reference, 'SO-991')
    assert.equal(orderRow.approved_by, USER)
    await settings({ require_po_approval: false })

    const [gloveLine, washLine, harnessLine] = lines

    await fails(po('receive', order, { lines: [{ line_id: gloveLine.id, quantity: '37' }] }), /Only 36 of/, 'never past what was ordered')
    await fails(po('receive', order, { lines: [{ line_id: washLine.id, quantity: '4' }] }), /expiration date/, 'expiry is needed')
    await fails(
      po('receive', order, { lines: [{ line_id: washLine.id, quantity: '4', expires_on: addDays(day, 200) }] }),
      /lot number/,
      'lots need their number'
    )
    await fails(po('receive', order, { lines: [] }), /what was received/, 'something must be received')
    await fails(
      po('receive', order, { received_on: addDays(day, 1), lines: [{ line_id: gloveLine.id, quantity: '1' }] }),
      /future/,
      'not received in the future'
    )
    const receipt = await ok(
      po('receive', order, {
        packing_slip: 'PS-1',
        lines: [
          { line_id: gloveLine.id, quantity: '20', unit_cost: '1.60' },
          { line_id: washLine.id, quantity: '4', lot_number: `L${RUN}A`, expires_on: addDays(day, 200) },
          { line_id: harnessLine.id, quantity: '1', serials: [`SN-${RUN}-1`] }
        ]
      }),
      'first receipt'
    )

    assert.match(receipt.receipt_number, /^RCT-\d{6}$/)
    assert.equal((await row('forge_supply_purchase_orders', order)).status, 'partially_received')
    assert.equal((await stock(gloves, room)).on_hand, 20)
    assert.equal((await stock(wash, room)).on_hand, 4)
    assert.equal((await stock(harness, room)).on_hand, 1)
    const receiptLines = await rows('forge_supply_receipt_lines', `receipt_id=eq.${receipt.id}&select=*`)

    assert.equal(receiptLines.length, 3)
    assert.ok(receiptLines.find(line => line.item_id === wash).lot_id, 'the lot is linked')
    assert.equal(receiptLines.find(line => line.item_id === harness).serial_ids.length, 1, 'the unit is linked')
    const receiptMoves = await rows('forge_supply_movements', `receipt_id=eq.${receipt.id}&select=kind,quantity,unit_cost,reason`)

    assert.equal(receiptMoves.length, 3)
    assert.ok(receiptMoves.every(move => move.kind === 'receive' && move.reason.includes(orderRow.po_number)))
    assert.equal(num(receiptMoves.find(move => num(move.quantity) === 20).unit_cost), 1.6, 'the price paid')
    const acmeLine = await row('forge_supply_vendor_items', acmeGloves)

    assert.equal(num(acmeLine.last_cost), 1.6)
    assert.equal(acmeLine.last_purchased_on, day)
    assert.equal(
      (await rows('forge_supply_vendor_items', `vendor_id=eq.${acme}&item_id=eq.${harness}&select=last_cost`)).length,
      1,
      'a vendor line is made for what was bought'
    )
    await fails(po('cancel', order, { reason: 'x' }), /partially received/, 'part-received orders are closed, not cancelled')
    await fails(po('close', order, {}), /reason/, 'closing short needs a reason')
    await ok(
      po('receive', order, {
        lines: [
          { line_id: gloveLine.id, quantity: '16' },
          { line_id: washLine.id, quantity: '6', lot_number: `L${RUN}B`, expires_on: addDays(day, 400) },
          { line_id: harnessLine.id, quantity: '1' }
        ]
      }),
      'second receipt'
    )
    orderRow = await row('forge_supply_purchase_orders', order)
    assert.equal(orderRow.status, 'received')
    assert.ok(orderRow.received_at)
    await fails(po('receive', order, { lines: [{ line_id: gloveLine.id, quantity: '1' }] }), /received/, 'a received order is done')
    assert.ok(asPostgres(`update public.forge_supply_receipts set note = 'x' where id = '${receipt.id}'`, true).includes("can't be changed"), 'receipts are kept')

    const short = await ok(poSave({ vendor_id: acme, supply_location_id: room, lines: [{ item_id: gloves, quantity: '10' }] }), 'short order')

    await ok(po('order', short, {}), 'order short')
    await ok(po('receive', short, { lines: [{ line_id: (await poLines(short))[0].id, quantity: '4' }] }), 'part receipt')
    await ok(po('close', short, { reason: 'Vendor discontinued the rest' }), 'close short')
    assert.equal((await row('forge_supply_purchase_orders', short)).status, 'closed')
    const placed = await ok(poSave({ vendor_id: acme, supply_location_id: room, lines: [{ item_id: tape, quantity: '1' }] }), 'placed')

    await ok(po('order', placed, {}), 'order placed')
    await fails(po('cancel', placed, {}), /reason/, 'cancelling a placed order needs a reason')
    await ok(po('cancel', placed, { reason: 'Duplicate' }), 'cancel placed')
    console.log('ok - purchase orders: lines, approval by someone else, ordering, receiving in parts, closing, cancelling')

    // -----------------------------------------------------------------------
    // Reorder from low stock
    // -----------------------------------------------------------------------
    await ok(receive({ supply_location_id: room, item_id: vests, quantity: '3' }), 'vests')
    await ok(receive({ supply_location_id: room, item_id: tape, quantity: '1' }), 'tape')
    await ok(receive({ supply_location_id: room, item_id: masks, quantity: '9' }), 'masks')
    const stockId = async item =>
      (await rows('forge_supply_stock', `item_id=eq.${item}&supply_location_id=eq.${room}&select=id`))[0].id
    const ids = [await stockId(vests), await stockId(tape), await stockId(masks)]
    const reorder = await ok(rpc('forge_supply_reorder', { ...actor, p_data: { stock_ids: ids } }), 'reorder')

    assert.equal(reorder.orders.length, 1, 'one order for the one preferred vendor')
    assert.deepEqual(
      reorder.skipped.map(skip => skip.reason).sort(),
      ['No preferred vendor', 'Not low'],
      'tape has no vendor; masks are not low'
    )
    const reorderLines = await poLines(reorder.orders[0].id)

    assert.deepEqual(reorderLines.map(line => [line.item_id, line.quantity_ordered, line.unit_cost]), [[vests, 20, 8]])
    const again = await ok(rpc('forge_supply_reorder', { ...actor, p_data: { stock_ids: [ids[0]] } }), 'reorder again')

    assert.equal(again.orders.length, 0)
    assert.equal(again.skipped[0].reason, 'Already on order', 'what is on order counts')
    const onOrder = await ok(rpc('forge_supply_on_order', { p_organization_id: ORG }), 'on order')

    assert.equal(num(onOrder.find(line => line.item_id === vests).quantity), 20)
    await ok(po('cancel', reorder.orders[0].id, {}), 'cancel reorder')
    console.log('ok - reorder: preferred vendor, less what is on order')

    // -----------------------------------------------------------------------
    // Cycle counts
    // -----------------------------------------------------------------------
    await fails(rpc('forge_supply_count_start', { ...actor, p_data: { supply_location_id: empty } }), /nothing to count/, 'empty room')
    const started = await ok(rpc('forge_supply_count_start', { ...actor, p_data: { supply_location_id: room, blind: true } }), 'start count')

    assert.match(started.count_number, /^CNT-\d{6}$/)
    await fails(
      rpc('forge_supply_count_start', { ...actor, p_data: { supply_location_id: room } }),
      new RegExp(started.count_number + ' is already open'),
      'one open count per room'
    )
    let cLines = await countLines(started.id)
    const lineFor = (item, lot) => cLines.find(line => line.item_id === item && (lot === undefined || line.lot_id === lot))

    assert.equal((await row('forge_supply_counts', started.id)).blind, true)
    assert.ok(!cLines.some(line => line.item_id === harness), 'units are inspected, not counted')
    assert.equal(cLines.filter(line => line.item_id === wash).length, 2, 'one line per lot')
    assert.equal(lineFor(gloves).expected, 40)
    await fails(count('submit', started.id), /to go/, 'every line is counted first')
    // Gloves: 38 counted of 40 expected. Meanwhile 5 are issued: stock goes 40 -> 35 -> 33, not 38.
    await ok(
      rpc('forge_supply_issue', {
        ...actor,
        p_data: { personnel_id: PERSON, signature_data_url: SIGNATURE, supply_location_id: room, lines: [{ item_id: gloves, quantity: '5' }] }
      }),
      'issue during the count'
    )
    const washA = cLines.find(line => line.item_id === wash && line.expected === 4)
    const washB = cLines.find(line => line.item_id === wash && line.expected === 6)

    await ok(
      count('record', started.id, {
        lines: cLines.map(line => ({
          line_id: line.id,
          counted: line.id === lineFor(gloves).id ? '38' : line.id === washB.id ? '7' : String(line.expected)
        }))
      }),
      'record'
    )
    await fails(count('record', started.id, { lines: [{ line_id: washA.id, counted: '-1' }] }), /below zero/, 'not below zero')
    await settings({ require_count_approval: true })
    assert.deepEqual(await ok(count('submit', started.id), 'submit'), { status: 'submitted', adjusted: 0 })
    assert.equal((await stock(gloves, room)).on_hand, 35, 'nothing posts before approval')
    await fails(count('reopen', started.id, {}), /recounting/, 'sending back needs a note')
    await ok(count('reopen', started.id, { note: 'Recount eyewash' }), 'send back')
    assert.equal((await row('forge_supply_counts', started.id)).status, 'in_progress')
    await ok(count('submit', started.id), 'submit again')
    assert.deepEqual(await ok(count('approve', started.id, { note: 'Checked' }, USER), 'approve'), { status: 'completed', adjusted: 2 })
    assert.equal((await stock(gloves, room)).on_hand, 33, 'the difference is applied to stock as it is now')
    assert.equal((await stock(wash, room)).on_hand, 11)
    assert.equal(num((await row('forge_supply_lots', washB.lot_id)).quantity), 7)
    assert.ok((await stock(gloves, room)).last_counted_at, 'counted')
    const countMoves = await rows('forge_supply_movements', `count_id=eq.${started.id}&select=kind,quantity`)

    assert.deepEqual(countMoves.map(move => [move.kind, num(move.quantity)]).sort(), [['adjust', -2], ['adjust', 1]])
    cLines = await countLines(started.id)
    assert.equal(cLines.filter(line => line.adjusted).length, 2)
    await settings({ require_count_approval: false })
    const quick = await ok(rpc('forge_supply_count_start', { ...actor, p_data: { supply_location_id: room, count_type: 'spot' } }), 'quick count')
    const quickLines = await countLines(quick.id)

    await ok(count('record', quick.id, { lines: quickLines.map(line => ({ line_id: line.id, counted: String(line.expected) })) }), 'record quick')
    assert.deepEqual(await ok(count('submit', quick.id), 'submit quick'), { status: 'completed', adjusted: 0 }, 'no approval when off')
    const cancelled = await ok(rpc('forge_supply_count_start', { ...actor, p_data: { supply_location_id: room } }), 'third count')

    await ok(count('cancel', cancelled.id, { reason: 'Wrong room' }), 'cancel count')
    assert.equal((await row('forge_supply_counts', cancelled.id)).status, 'cancelled')
    console.log('ok - cycle counts: per lot, stock moving during the count, approval, send back, one open count')

    // -----------------------------------------------------------------------
    // Unit inspections
    // -----------------------------------------------------------------------
    const units = await rows('forge_supply_serials', `item_id=eq.${harness}&select=*&order=asset_number`)
    const [unit, other] = units

    assert.equal(unit.next_inspection_on, addDays(day, 180), 'due from the item interval on receipt')
    await fails(inspect(unit.id, { result: 'maybe' }), /pass or fail/, 'result')
    await fails(inspect(unit.id, { result: 'fail' }), /what failed/, 'failing needs the deficiencies')
    await fails(inspect(unit.id, { result: 'pass', condition: 'unsafe' }), /can't pass/, 'unsafe cannot pass')
    await fails(inspect(unit.id, { result: 'pass', inspected_on: addDays(day, 2) }), /future/, 'not in the future')
    const passed = await ok(inspect(unit.id, { result: 'pass', inspected_on: addDays(day, -10), checklist: [{ label: 'Webbing', ok: true }] }), 'pass')

    assert.equal((await row('forge_supply_serials', unit.id)).next_inspection_on, addDays(day, 170), 'next date from the interval')
    assert.equal((await row('forge_supply_inspections', passed)).checklist[0].label, 'Webbing')
    await ok(inspect(unit.id, { result: 'fail', deficiencies: 'Frayed lanyard', corrective_action: 'Replace lanyard' }), 'fail')
    let unitRow = await row('forge_supply_serials', unit.id)

    assert.equal(unitRow.status, 'out_of_service', 'a failed unit on the shelf goes out of service')
    assert.equal(unitRow.condition, 'damaged')
    assert.equal(unitRow.last_inspected_on, day)
    assert.equal((await stock(harness, room)).on_hand, 1, 'and leaves stock')
    await ok(inspect(unit.id, { result: 'pass', condition: 'good', next_inspection_on: addDays(day, 30) }), 'pass without returning')
    assert.equal((await row('forge_supply_serials', unit.id)).status, 'out_of_service', 'stays out until put back')
    await ok(inspect(unit.id, { result: 'pass', condition: 'good', return_to_service: true }), 'pass and return')
    unitRow = await row('forge_supply_serials', unit.id)
    assert.equal(unitRow.status, 'available')
    assert.equal((await stock(harness, room)).on_hand, 2)
    const history = await rows('forge_supply_inspections', `serial_id=eq.${unit.id}&select=result,status_before,status_after&order=created_at`)

    assert.deepEqual(
      history.map(item => [item.result, item.status_before, item.status_after]),
      [
        ['pass', 'available', 'available'],
        ['fail', 'available', 'out_of_service'],
        ['pass', 'out_of_service', 'out_of_service'],
        ['pass', 'out_of_service', 'available']
      ]
    )
    assert.ok(asPostgres(`delete from public.forge_supply_inspections where id = '${passed}'`, true).includes('kept'), 'inspections are kept')
    console.log('ok - inspections: next date, failing takes a unit out, passing puts it back')

    // -----------------------------------------------------------------------
    // Kits
    // -----------------------------------------------------------------------
    await fails(kit('save', null, { name: 'Bad', supply_location_id: room, contents: [{ item_id: harness, expected_quantity: 1 }] }), /Serialized/, 'no units in kits')
    await fails(kit('save', null, { name: 'Bad', supply_location_id: null }), /restocked from/, 'kit room')
    const firstAid = await ok(
      kit('save', null, {
        name: `${TAG} Line 3 first aid`,
        supply_location_id: room,
        placement: 'Line 3 wall',
        check_interval_days: '30',
        contents: [
          { item_id: wash, expected_quantity: '2' },
          { item_id: gloves, expected_quantity: '4' }
        ]
      }),
      'kit'
    )
    let kitRow = await row('forge_supply_kits', firstAid)

    assert.match(kitRow.kit_number, /^KIT-\d{6}$/)
    assert.equal(kitRow.status, 'needs_restock', 'a new kit is empty')
    assert.equal(kitRow.next_check_on, day)
    let kitContents = await contents(firstAid)
    const washContent = kitContents.find(line => line.item_id === wash)
    const gloveContent = kitContents.find(line => line.item_id === gloves)

    assert.equal(
      await ok(kit('restock', firstAid, { lines: [{ content_id: washContent.id, quantity: '2' }, { content_id: gloveContent.id, quantity: '4' }] }), 'restock'),
      'ready'
    )
    assert.equal(num((await row('forge_supply_lots', washA.lot_id)).quantity), 2, 'first-expiring lot first')
    assert.equal((await stock(gloves, room)).on_hand, 29)
    kitContents = await contents(firstAid)
    assert.equal(kitContents.find(line => line.item_id === wash).expires_on, addDays(day, 200), 'expiry from the lot')
    assert.equal(
      (await rows('forge_supply_movements', `kit_id=eq.${firstAid}&select=kind`)).filter(move => move.kind === 'kit_restock').length,
      2
    )
    assert.equal(
      await ok(kit('check', firstAid, { lines: [{ content_id: gloveContent.id, found: '1' }, { content_id: washContent.id, found: '2' }] }), 'check'),
      'needs_restock'
    )
    kitRow = await row('forge_supply_kits', firstAid)
    assert.equal(kitRow.last_checked_on, day)
    assert.equal(kitRow.next_check_on, addDays(day, 30))
    await ok(kit('restock', firstAid, { lines: [{ content_id: gloveContent.id, quantity: '3' }] }), 'top up')
    assert.equal(
      await ok(kit('check', firstAid, { lines: [{ content_id: washContent.id, found: '2', expires_on: addDays(day, -1) }] }), 'expired'),
      'expired',
      'expired contents'
    )
    await fails(kit('status', firstAid, { status: 'out_of_service' }), /reason/, 'out of service needs a reason')
    assert.equal(await ok(kit('status', firstAid, { status: 'out_of_service', note: 'Cabinet broken' }), 'out'), 'out_of_service')
    await ok(kit('check', firstAid, { lines: [{ content_id: washContent.id, found: '2', expires_on: addDays(day, 60) }] }), 'check out of service')
    assert.equal((await row('forge_supply_kits', firstAid)).status, 'out_of_service', 'stays out of service')
    assert.equal(await ok(kit('status', firstAid, { status: 'in_service' }), 'back'), 'ready')
    assert.equal((await rows('forge_supply_kit_checks', `kit_id=eq.${firstAid}&select=kind`)).length, 5, 'two restocks and three checks')
    console.log('ok - kits: restock from lots, checks, expiry, out of service')

    // -----------------------------------------------------------------------
    // Recalls
    // -----------------------------------------------------------------------
    // Eyewash from lot A is issued to a person (kept as PPE) so the recall finds them.
    await ok(
      rpc('forge_supply_issue', {
        ...actor,
        p_data: {
          personnel_id: PERSON,
          signature_data_url: SIGNATURE,
          supply_location_id: room,
          lines: [{ item_id: wash, quantity: '1', lot_id: washA.lot_id, assign: true }]
        }
      }),
      'issue eyewash'
    )
    await fails(recall('save', null, { title: 'x' }), /recalled item/, 'a recall names the item')
    const washRecall = await ok(
      recall('save', null, { title: `${TAG} Eyewash contamination`, item_id: wash, manufacturer: 'Acme', lot_numbers: [`l${RUN}a`, ' '] }),
      'recall'
    )
    const recallRow = await row('forge_supply_recalls', washRecall)

    assert.match(recallRow.recall_number, /^RCL-\d{6}$/)
    assert.deepEqual(recallRow.lot_numbers, [`l${RUN}a`])
    assert.equal(await ok(recall('scan', washRecall), 'scan'), 2, 'the lot (any case) and the person holding it')
    assert.equal(await ok(recall('scan', washRecall), 'scan again'), 0, 'found once')
    const matches = await rows('forge_supply_recall_matches', `recall_id=eq.${washRecall}&select=*`)
    const lotMatch = matches.find(match => match.match_kind === 'lot')
    const heldMatch = matches.find(match => match.match_kind === 'assignment')

    assert.equal(lotMatch.lot_id, washA.lot_id)
    assert.equal(heldMatch.personnel_id, PERSON)
    await fails(recall('act', washRecall, { action: 'quarantine', match_ids: [heldMatch.id] }), /still with a person/, 'held PPE comes back first')
    await fails(recall('act', washRecall, { action: 'clear', match_ids: [heldMatch.id] }), /why/, 'clearing needs a note')
    await ok(recall('act', washRecall, { action: 'quarantine', match_ids: [lotMatch.id] }), 'quarantine lot')
    assert.equal((await row('forge_supply_lots', washA.lot_id)).status, 'quarantined')
    await fails(recall('close', washRecall, {}), /still open/, 'everything is dealt with first')
    await ok(recall('act', washRecall, { action: 'remove', match_ids: [lotMatch.id], note: 'Destroyed' }), 'remove lot')
    const removedLot = await row('forge_supply_lots', washA.lot_id)

    assert.equal(num(removedLot.quantity), 0)
    assert.equal(removedLot.status, 'quarantined', 'a removed lot stays quarantined')
    assert.equal((await rows('forge_supply_movements', `recall_id=eq.${washRecall}&select=id`)).length, 1)
    await ok(recall('act', washRecall, { action: 'clear', match_ids: [heldMatch.id], note: 'Bottle checked, from a good batch' }), 'clear')
    await ok(recall('close', washRecall, { note: 'Done' }), 'close')
    await fails(recall('scan', washRecall), /Open recall not found/, 'a closed recall is done')

    const unitRecall = await ok(recall('save', null, { title: `${TAG} Harness buckle`, item_id: harness, serial_numbers: [`SN-${RUN}-1`, other.asset_number] }), 'unit recall')

    assert.equal(await ok(recall('scan', unitRecall), 'scan units'), 2, 'by manufacturer serial or asset number')
    const unitMatches = await rows('forge_supply_recall_matches', `recall_id=eq.${unitRecall}&select=id,serial_id`)

    await ok(recall('act', unitRecall, { action: 'quarantine', match_ids: [unitMatches[0].id] }), 'unit out of service')
    await ok(recall('act', unitRecall, { action: 'remove', match_ids: [unitMatches[1].id] }), 'unit retired')
    const recalledUnits = await rows('forge_supply_serials', `item_id=eq.${harness}&select=id,status`)

    assert.deepEqual(recalledUnits.map(item => item.status).sort(), ['out_of_service', 'retired'])
    assert.equal((await stock(harness, room)).on_hand, 0)
    const stockRecall = await ok(recall('save', null, { title: `${TAG} Mask straps`, item_id: masks }), 'stock recall')

    assert.equal(await ok(recall('scan', stockRecall), 'scan stock'), 1)
    const [stockMatch] = await rows('forge_supply_recall_matches', `recall_id=eq.${stockRecall}&select=id,match_kind`)

    assert.equal(stockMatch.match_kind, 'stock')
    await fails(recall('act', stockRecall, { action: 'quarantine', match_ids: [stockMatch.id] }), /can't be quarantined/, 'plain stock is removed')
    await ok(recall('act', stockRecall, { action: 'remove', match_ids: [stockMatch.id] }), 'remove stock')
    assert.equal((await stock(masks, room)).on_hand, 0)
    console.log('ok - recalls: lots, units, stock and people found; quarantine, remove, clear; closing')

    // -----------------------------------------------------------------------
    // Guards and access
    // -----------------------------------------------------------------------
    assert.ok(
      asPostgres(`insert into public.forge_supply_vendors (organization_id, vendor_number, name) values ('${ORG}', 'X', 'x')`).includes('Safety Supplies workflow'),
      'workflow only'
    )
    assert.ok(
      asPostgres(
        `insert into public.forge_supply_purchase_orders (organization_id, po_number, vendor_id, supply_location_id, location_id) values ('${OTHER_ORG}', 'X', '${acme}', '${room}', '${LOCATION}')`,
        true
      ).includes('same company'),
      'one company'
    )
    await fails(
      rpc('forge_supply_po_order', { p_organization_id: OTHER_ORG, p_actor_user_id: ADMIN, p_po_id: short, p_data: {} }),
      /not found/,
      'another company cannot touch the order'
    )
    for (const table of [
      'forge_supply_vendors',
      'forge_supply_vendor_items',
      'forge_supply_purchase_requests',
      'forge_supply_purchase_orders',
      'forge_supply_receipts',
      'forge_supply_counts',
      'forge_supply_inspections',
      'forge_supply_kits',
      'forge_supply_recalls',
      'forge_supply_recall_matches'
    ]) {
      const anon = await rest(table, 'select=id&limit=1', { token: ANON_KEY })
      const signed = await rest(table, 'select=id&limit=1', { token: user.access_token })

      assert.ok(anon.status >= 400 || (Array.isArray(anon.data) && anon.data.length === 0), table + ' anon')
      assert.ok(signed.status >= 400 || (Array.isArray(signed.data) && signed.data.length === 0), table + ' signed in')
    }
    const signedRpc = await rpc('forge_supply_vendor_save', { ...actor, p_vendor_id: null, p_data: { name: 'x' } }, { token: user.access_token })

    assert.ok(signedRpc.status >= 400, 'signed-in users cannot call the functions')
    console.log('ok - guards: workflow only, records kept, one company; no direct access')

    // -----------------------------------------------------------------------
    // Permissions
    // -----------------------------------------------------------------------
    const permissions = await ok(
      rest('forge_permission_registry', 'permission_key=in.(supplies.purchase,supplies.inspect)&select=id,permission_key'),
      'permissions'
    )
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')

    assert.equal(permissions.length, 2)
    for (const permission of permissions) {
      const grants = await ok(rest('forge_tenant_role_permissions', `permission_id=eq.${permission.id}&select=role_id`), 'grants')
      const granted = new Set(grants.map(grant => roles.find(role => role.id === grant.role_id)?.role_key))
      const expected =
        permission.permission_key === 'supplies.inspect'
          ? ['supervisor', 'location-administrator', 'company-administrator', 'company-owner']
          : ['location-administrator', 'company-administrator', 'company-owner']

      for (const key of expected) assert.ok(granted.has(key), `${key} has ${permission.permission_key}`)
      assert.ok(!granted.has('employee'), 'not employees')
    }
    console.log('ok - permissions and grants')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s28_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s28_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s28_vendors on commit drop as select id from public.forge_supply_vendors where organization_id = '${ORG}' and name like '${TAG}%';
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
       delete from public.forge_supply_assignments where item_id in (select id from s28_items);
       delete from public.forge_supply_issues where supply_location_id in (select id from s28_rooms);
       delete from public.forge_supply_activity where subject_id in (select id from public.forge_supply_serials where item_id in (select id from s28_items)
         union all select id from public.forge_supply_lots where item_id in (select id from s28_items));
       delete from public.forge_supply_serials where item_id in (select id from s28_items);
       delete from public.forge_supply_lots where item_id in (select id from s28_items);
       delete from public.forge_supply_stock where item_id in (select id from s28_items);
       delete from public.forge_supply_activity where subject_id in (select id from s28_items union all select id from s28_rooms);
       delete from public.forge_supply_items where id in (select id from s28_items);
       delete from public.forge_supply_locations where id in (select id from s28_rooms);
       ${
         hadSettings
           ? `update public.forge_supply_settings s set allow_negative_stock = o.allow_negative_stock, require_signature = o.require_signature, allow_training_override = o.allow_training_override, expiry_warning_days = o.expiry_warning_days, require_count_approval = o.require_count_approval, blind_counts = o.blind_counts, require_po_approval = o.require_po_approval, enable_purchase_requests = o.enable_purchase_requests, inspection_warning_days = o.inspection_warning_days from json_populate_record(null::public.forge_supply_settings, '${originalSettings.replace(/'/g, "''")}') o where s.organization_id = '${ORG}';`
           : `delete from public.forge_supply_settings where organization_id = '${ORG}';`
       }
       delete from public.forge_supply_activity where organization_id = '${ORG}' and subject_kind = 'settings' and created_at > now() - interval '1 hour' and actor_user_id = '${ADMIN}';
       commit;`
    )
  }

  console.log('\nport-s28c supply purchasing database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
