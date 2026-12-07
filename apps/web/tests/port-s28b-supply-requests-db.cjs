/**
 * Port slice 28b database checks: Safety Supply requests and request stations.
 *
 * Stations (validation, the QR target, what each catalog mode offers); submitting from a station (employees, contractors
 * and visitors, urgent, custom items, notes, most per request, sizes, out of stock) and from the app; review, assign,
 * approve (stock reserved, never more than requested or available), backorder, deny, ready; fulfilling through the
 * slice 28 issue (partly, then closing; reservations used up or released; custom lines); cancelling releases what was
 * reserved; guards (workflow only, events kept, one company); no direct access; permission, grants and menu.
 * Run: node apps/web/tests/port-s28b-supply-requests-db.cjs   (needs Docker for the local database)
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
const OTHER_LOCATION = '40000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const PERSON = '60000000-0000-4000-8000-000000003002'
const COURSE = '64000000-0000-4000-8000-000000001002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S28B ${RUN}`
const CODE = `S8B${RUN}`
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

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const roomSave = (data, id = null) =>
  rpc('forge_supply_location_save', {
    ...actor,
    p_supply_location_id: id,
    p_data: { location_id: LOCATION, ...data, name: `${TAG} ${data.name}` }
  })
const itemSave = (data, id = null) =>
  rpc('forge_supply_item_save', { ...actor, p_item_id: id, p_data: { ...data, name: `${TAG} ${data.name}` } })
const receive = data => rpc('forge_supply_receive', { ...actor, p_data: data })
const issue = data =>
  rpc('forge_supply_issue', { ...actor, p_data: { personnel_id: PERSON, signature_data_url: SIGNATURE, ...data } })
const settings = data => ok(rpc('forge_supply_save_settings', { ...actor, p_data: data }), 'settings')
const stock = async (itemId, roomId, variantId = null) => {
  const rows = await ok(
    rest(
      'forge_supply_stock',
      `item_id=eq.${itemId}&supply_location_id=eq.${roomId}&variant_id=${variantId ? 'eq.' + variantId : 'is.null'}&select=on_hand,reserved,available,average_cost`
    ),
    'stock'
  )

  return rows[0]
    ? {
        on_hand: Number(rows[0].on_hand),
        reserved: Number(rows[0].reserved),
        available: Number(rows[0].available),
        average_cost: rows[0].average_cost === null ? null : Number(rows[0].average_cost)
      }
    : null
}
const lot = async id => (await ok(rest('forge_supply_lots', `id=eq.${id}&select=*`), 'lot'))[0]
const serial = async id => (await ok(rest('forge_supply_serials', `id=eq.${id}&select=*`), 'serial'))[0]

const stationSave = (data, id = null) =>
  rpc('forge_supply_station_save', { ...actor, p_station_id: id, p_data: { ...data, name: `${TAG} ${data.name}` } })
const submit = data => rpc('forge_supply_request_submit', { p_organization_id: ORG, p_actor_user_id: null, p_data: data })
const step = (fn, requestId, data) =>
  rpc('forge_supply_request_' + fn, { ...actor, p_request_id: requestId, ...(data === undefined ? {} : { p_data: data }) })
const requestRow = async id => (await ok(rest('forge_supply_requests', `id=eq.${id}&select=*`), 'request'))[0]
const linesOf = async id =>
  (await ok(rest('forge_supply_request_lines', `request_id=eq.${id}&select=*&order=line_number`), 'lines')).map(line => ({
    ...line,
    quantity_requested: Number(line.quantity_requested),
    quantity_approved: Number(line.quantity_approved),
    quantity_reserved: Number(line.quantity_reserved),
    quantity_issued: Number(line.quantity_issued)
  }))
const eventsOf = async id =>
  (await ok(rest('forge_supply_request_events', `request_id=eq.${id}&select=kind,from_status,to_status,issue_id&order=created_at`), 'events'))

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY)
    throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const hadSettings =
    psql(`select count(*) from public.forge_supply_settings where organization_id = '${ORG}';`).trim() === '1'
  const originalSettings = psql(`select row_to_json(s) from public.forge_supply_settings_for('${ORG}') s;`).trim()

  try {
    // -----------------------------------------------------------------------
    // Setup: a room, items and stock
    // -----------------------------------------------------------------------
    await settings({ allow_negative_stock: false, require_signature: true, allow_training_override: false })
    await ok(rpc('forge_supply_ensure_categories', { p_organization_id: ORG }), 'categories')
    const ppe = psql(
      `select id from public.forge_supply_categories where organization_id = '${ORG}' and code = 'PPE' and archived_at is null;`
    ).trim()
    const firstAid = psql(
      `select id from public.forge_supply_categories where organization_id = '${ORG}' and code = 'FIRST_AID' and archived_at is null;`
    ).trim()
    const room = await ok(roomSave({ name: 'Request crib', code: `${CODE}-R` }), 'room')
    const gloves = await ok(
      itemSave({ name: 'Gloves', category_id: ppe, max_per_request: '10', unit_of_measure: 'PR' }),
      'gloves'
    )
    const boots = await ok(itemSave({ name: 'Boots', category_id: ppe }), 'boots')
    const bootsS = await ok(
      rpc('forge_supply_variant_save', { ...actor, p_item_id: boots, p_variant_id: null, p_data: { name: 'Size 9', code: '9' } }),
      'boots 9'
    )
    const bandages = await ok(itemSave({ name: 'Bandages', category_id: firstAid }), 'bandages')
    const hidden = await ok(itemSave({ name: 'Hidden', category_id: ppe, allow_requests: false }), 'hidden')

    await ok(receive({ supply_location_id: room, item_id: gloves, quantity: '16' }), 'receive gloves')
    await ok(receive({ supply_location_id: room, item_id: boots, variant_id: bootsS, quantity: '2' }), 'receive boots')

    // -----------------------------------------------------------------------
    // Stations
    // -----------------------------------------------------------------------
    await fails(
      rpc('forge_supply_station_save', { ...actor, p_station_id: null, p_data: { name: ' ', supply_location_id: room } }),
      /name/,
      'station name'
    )
    await fails(
      rpc('forge_supply_station_save', { ...actor, p_station_id: null, p_data: { name: 'x', supply_location_id: null } }),
      /supply room/,
      'station room'
    )
    await fails(
      stationSave({ name: 'Cats', supply_location_id: room, catalog_mode: 'categories' }),
      /categories/,
      'categories mode needs categories'
    )
    await fails(
      stationSave({ name: 'Notify', supply_location_id: room, notify_user_ids: ['00000000-0000-4000-8000-00000000dead'] }),
      /active members/,
      'notify only members'
    )
    const station = await ok(stationSave({ name: 'Front desk', supply_location_id: room, work_area: 'Shop floor' }), 'station')
    const stationRow = (await ok(rest('forge_supply_stations', `id=eq.${station}&select=*`), 'station row'))[0]

    assert.equal(stationRow.location_id, LOCATION, 'location from the room')
    assert.equal(stationRow.allow_contractors, false)
    assert.equal(stationRow.catalog_mode, 'requestable')

    const offered = async id =>
      (
        await ok(
          rpc('forge_supply_requestable_items', { p_organization_id: ORG, p_supply_location_id: room, p_station_id: id }),
          'offered'
        )
      )
        .filter(row => row.name.startsWith(TAG))
        .map(row => row.name.slice(TAG.length + 1))
        .sort()

    assert.deepEqual(await offered(station), ['Bandages', 'Boots', 'Gloves'], 'requestable items, not hidden')
    const ppeOnly = await ok(
      stationSave({ name: 'PPE only', supply_location_id: room, catalog_mode: 'categories', category_ids: [ppe] }),
      'ppe station'
    )

    assert.deepEqual(await offered(ppeOnly), ['Boots', 'Gloves'])
    const inStock = await ok(stationSave({ name: 'In stock', supply_location_id: room, catalog_mode: 'in_stock' }), 'stock station')

    assert.deepEqual(await offered(inStock), ['Boots', 'Gloves'])
    await ok(stationSave({ name: 'In stock', supply_location_id: room, catalog_mode: 'items', item_ids: [bandages] }, inStock), 'items mode')
    assert.deepEqual(await offered(inStock), ['Bandages'])
    const bootRow = (
      await ok(rpc('forge_supply_requestable_items', { p_organization_id: ORG, p_supply_location_id: room, p_station_id: station }), 'rows')
    ).find(row => row.item_id === boots)

    assert.equal(Number(bootRow.available), 2)
    assert.deepEqual(bootRow.variants, [{ id: bootsS, name: 'Size 9' }])

    assert.match(
      asPostgres(
        `insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action) values ('${ORG}', 'X', 'x', 'supply_station', '${OTHER_ORG}', 'scan_menu')`
      ),
      /does not belong/
    )
    assert.equal(
      asPostgres(
        `insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action) values ('${ORG}', 'X-${RUN}', 'x', 'supply_station', '${station}', 'scan_menu')`
      ),
      'ok'
    )
    console.log('ok - stations: validation, location from the room, catalog modes, QR target')

    // -----------------------------------------------------------------------
    // Submitting
    // -----------------------------------------------------------------------
    const fromStation = data =>
      submit({ source: 'qr', station_id: station, requester_kind: 'employee', personnel_id: PERSON, ...data })

    await fails(fromStation({ lines: [] }), /at least one item/, 'no lines')
    await fails(fromStation({ personnel_id: null, lines: [{ item_id: gloves, quantity: 1 }] }), /Person not found/, 'employee needed')
    await fails(
      fromStation({ requester_kind: 'contractor', personnel_id: null, requester_name: 'Pat', lines: [{ item_id: gloves, quantity: 1 }] }),
      /employees only/,
      'contractors off'
    )
    await fails(fromStation({ lines: [{ item_id: hidden, quantity: 1 }] }), /can't be requested/, 'not requestable')
    await fails(fromStation({ lines: [{ item_id: gloves, quantity: 11 }] }), /at most 10/, 'most per request')
    await fails(fromStation({ lines: [{ item_id: boots, quantity: 1 }] }), /size/, 'size needed')
    await fails(fromStation({ lines: [{ custom_name: 'Ear muffs', quantity: 1 }] }), /listed items only/, 'custom off')
    await ok(
      stationSave(
        { name: 'Front desk', supply_location_id: room, allow_urgent: false, allow_notes: false, allow_out_of_stock: false },
        station
      ),
      'station change'
    )
    await fails(fromStation({ priority: 'urgent', lines: [{ item_id: gloves, quantity: 1 }] }), /Urgent/, 'urgent off')
    await fails(fromStation({ lines: [{ item_id: bandages, quantity: 1 }] }), /out of stock/, 'out of stock off')
    const quiet = await ok(fromStation({ notes: 'hello', lines: [{ item_id: gloves, quantity: 1 }] }), 'notes dropped')

    assert.equal((await requestRow(quiet.id)).notes, null, 'notes off at this station')
    await ok(step('cancel', quiet.id, { reason: 'test' }), 'cancel quiet')
    await ok(
      stationSave(
        {
          name: 'Front desk',
          supply_location_id: room,
          work_area: 'Shop floor',
          allow_contractors: true,
          allow_custom_items: true,
          allow_urgent: true,
          allow_notes: true,
          allow_out_of_stock: true
        },
        station
      ),
      'station open'
    )
    const contractor = await ok(
      fromStation({
        requester_kind: 'contractor',
        personnel_id: PERSON,
        requester_name: 'Pat Jones',
        requester_company: 'Acme',
        lines: [{ custom_name: 'Ear muffs', quantity: 2 }]
      }),
      'contractor request'
    )
    const contractorRow = await requestRow(contractor.id)

    assert.equal(contractorRow.personnel_id, null, 'a contractor is never linked to a person')
    assert.equal(contractorRow.requester_name, 'Pat Jones')
    assert.equal(contractorRow.work_area, 'Shop floor', 'work area from the station')
    assert.equal(contractorRow.source, 'qr')

    const token = 'a'.repeat(64)
    const main = await ok(
      fromStation({
        priority: 'urgent',
        notes: 'Need for the night shift',
        status_token_hash: token,
        lines: [
          { item_id: gloves, quantity: 6 },
          { item_id: boots, variant_id: bootsS, quantity: 1 },
          { custom_name: 'Cooling towel', quantity: 1 }
        ]
      }),
      'request'
    )

    assert.match(main.request_number, /^SSR-\d{6}$/)
    const mainRow = await requestRow(main.id)

    assert.equal(mainRow.status, 'submitted')
    assert.equal(mainRow.requester_name, 'Marcus Bell', 'name from personnel')
    assert.equal(mainRow.priority, 'urgent')
    assert.equal(mainRow.status_token_hash, token)
    assert.equal((await linesOf(main.id)).length, 3)
    assert.deepEqual(await eventsOf(main.id), [{ kind: 'submitted', from_status: null, to_status: 'submitted', issue_id: null }])

    await fails(
      submit({ source: 'app', requester_kind: 'employee', personnel_id: PERSON, lines: [{ item_id: gloves, quantity: 1 }] }),
      /supply room/,
      'app request needs a room'
    )
    const app = await ok(
      submit({ source: 'app', supply_location_id: room, requester_kind: 'employee', personnel_id: PERSON, lines: [{ item_id: bandages, quantity: 1 }] }),
      'app request'
    )

    assert.equal((await requestRow(app.id)).station_id, null)
    console.log('ok - submitting: employees, contractors, urgent, custom items, notes, limits, sizes, out of stock; from the app')

    // -----------------------------------------------------------------------
    // Review, approve (reserve), backorder, deny
    // -----------------------------------------------------------------------
    await ok(step('review', main.id), 'review')
    assert.equal((await requestRow(main.id)).assigned_user_id, ADMIN, 'the reviewer takes it')
    await fails(step('review', main.id), /in review/, 'review twice')
    await fails(step('assign', main.id, { assigned_user_id: '00000000-0000-4000-8000-00000000dead' }), /active members/, 'assign outsider')
    await ok(step('assign', main.id, { assigned_user_id: USER }), 'assign')
    assert.equal((await requestRow(main.id)).assigned_user_id, USER)

    let [glovesLine, bootsLine, towelLine] = await linesOf(main.id)

    await fails(step('approve', main.id, { lines: [{ line_id: glovesLine.id, quantity: 7 }] }), /between 0 and the 6/, 'more than requested')
    await fails(
      step('approve', main.id, {
        lines: [
          { line_id: glovesLine.id, quantity: 0 },
          { line_id: bootsLine.id, quantity: 0 },
          { line_id: towelLine.id, quantity: 0 }
        ]
      }),
      /deny the request/,
      'nothing approved'
    )
    await ok(
      step('backorder', main.id, { lines: [{ line_id: bootsLine.id, expected_on: '2027-01-15', note: 'On order' }], message: 'Boots soon' }),
      'backorder'
    )
    assert.equal((await requestRow(main.id)).status, 'backordered')
    assert.equal((await linesOf(main.id))[1].status, 'backordered')

    // Someone else takes most of the gloves first: approving more than is available is refused, nothing is reserved.
    const other = await ok(
      submit({ source: 'app', supply_location_id: room, requester_kind: 'employee', personnel_id: PERSON, lines: [{ item_id: gloves, quantity: 10 }] }),
      'other'
    )

    await ok(step('approve', other.id, {}), 'approve other')
    const third = await ok(
      submit({ source: 'app', supply_location_id: room, requester_kind: 'employee', personnel_id: PERSON, lines: [{ item_id: gloves, quantity: 10 }] }),
      'third'
    )

    await fails(step('approve', third.id, {}), /Not enough .* 6 available/, 'gloves reserved by the other request')
    // 6 left: main's 4 fit.
    await ok(
      step('approve', main.id, {
        lines: [
          { line_id: glovesLine.id, quantity: 4, note: 'Four for now' },
          { line_id: bootsLine.id, quantity: 1 },
          { line_id: towelLine.id, quantity: 1 }
        ],
        message: 'Approved'
      }),
      'approve main'
    )
    ;[glovesLine, bootsLine, towelLine] = await linesOf(main.id)
    assert.deepEqual(
      [glovesLine.status, glovesLine.quantity_approved, glovesLine.quantity_reserved],
      ['approved', 4, 4],
      'gloves approved and reserved'
    )
    assert.deepEqual([bootsLine.status, bootsLine.quantity_reserved, bootsLine.expected_on], ['approved', 1, null])
    assert.deepEqual([towelLine.status, towelLine.quantity_reserved], ['approved', 0], 'custom lines reserve nothing')
    assert.deepEqual(await stock(gloves, room), { on_hand: 16, reserved: 14, available: 2, average_cost: null })
    assert.equal((await stock(boots, room, bootsS)).reserved, 1)
    assert.equal((await requestRow(main.id)).employee_message, 'Approved')

    await fails(step('deny', third.id, {}), /reason/, 'deny needs a reason')
    await ok(step('deny', third.id, { reason: 'Already given out' }), 'deny third')
    assert.equal((await requestRow(third.id)).status, 'denied')
    await fails(step('deny', main.id, { reason: 'late' }), /approved/, 'no deny after approval')
    console.log('ok - review, assign, approve reserves stock (never more than requested or available), backorder, deny')

    // -----------------------------------------------------------------------
    // Ready, fulfil, close; cancel
    // -----------------------------------------------------------------------
    await ok(step('ready', main.id, { message: 'At the front desk' }), 'ready')
    assert.equal((await requestRow(main.id)).status, 'ready')
    await fails(step('fulfil', main.id, { lines: [{ line_id: glovesLine.id, quantity: 5 }] }), /at most 4/, 'more than approved')
    await fails(step('fulfil', main.id, { lines: [{ line_id: glovesLine.id, quantity: 2 }] }), /must sign/, 'signature from the issue')
    const issue1 = await ok(
      step('fulfil', main.id, {
        signature_data_url: SIGNATURE,
        lines: [
          { line_id: glovesLine.id, quantity: 2 },
          { line_id: towelLine.id, quantity: 1 }
        ]
      }),
      'fulfil part'
    )

    assert.ok(issue1, 'an issue was made')
    const issueRow = (await ok(rest('forge_supply_issues', `id=eq.${issue1}&select=*`), 'issue'))[0]

    assert.equal(issueRow.personnel_id, PERSON)
    assert.equal(issueRow.note, `Request ${main.request_number}`)
    assert.equal((await requestRow(main.id)).status, 'partially_fulfilled')
    ;[glovesLine, bootsLine, towelLine] = await linesOf(main.id)
    assert.deepEqual([glovesLine.quantity_issued, glovesLine.quantity_reserved, glovesLine.status], [2, 2, 'approved'])
    assert.deepEqual([towelLine.quantity_issued, towelLine.status], [1, 'fulfilled'])
    assert.deepEqual(await stock(gloves, room), { on_hand: 14, reserved: 12, available: 2, average_cost: null })

    const issue2 = await ok(
      step('fulfil', main.id, { signature_data_url: SIGNATURE, close: true, lines: [{ line_id: bootsLine.id, quantity: 1 }] }),
      'fulfil and close'
    )

    assert.notEqual(issue2, issue1)
    const closed = await requestRow(main.id)

    assert.equal(closed.status, 'fulfilled')
    assert.ok(closed.closed_at)
    ;[glovesLine, bootsLine] = await linesOf(main.id)
    assert.deepEqual([glovesLine.quantity_issued, glovesLine.quantity_reserved, glovesLine.status], [2, 0, 'fulfilled'], 'rest released')
    assert.deepEqual(await stock(gloves, room), { on_hand: 14, reserved: 10, available: 4, average_cost: null })
    assert.deepEqual((await stock(boots, room, bootsS)).reserved, 0)
    assert.equal((await stock(boots, room, bootsS)).on_hand, 1)
    assert.deepEqual(
      (await eventsOf(main.id)).map(event => event.kind),
      ['submitted', 'in_review', 'assigned', 'backordered', 'approved', 'ready', 'fulfilled', 'fulfilled']
    )
    assert.deepEqual(
      (await eventsOf(main.id)).filter(event => event.issue_id).map(event => event.issue_id),
      [issue1, issue2]
    )
    await fails(step('fulfil', main.id, { lines: [] }), /fulfilled/, 'nothing after fulfilled')

    await fails(step('cancel', other.id, {}), /reason/, 'cancel needs a reason')
    await ok(step('cancel', other.id, { reason: 'Not needed' }), 'cancel other')
    assert.equal((await requestRow(other.id)).status, 'cancelled')
    assert.equal((await linesOf(other.id))[0].status, 'cancelled')
    assert.deepEqual(await stock(gloves, room), { on_hand: 14, reserved: 0, available: 14, average_cost: null }, 'cancel released')

    await ok(step('note', contractor.id, { message: 'We have ear muffs' }), 'message')
    assert.equal((await requestRow(contractor.id)).employee_message, 'We have ear muffs')
    await fails(step('note', contractor.id, {}), /note or a message/, 'empty note')
    console.log('ok - ready, fulfil through the issue (partly, then closing), reservations used or released, cancel, notes')

    // -----------------------------------------------------------------------
    // Guards and access
    // -----------------------------------------------------------------------
    assert.match(asPostgres(`update public.forge_supply_requests set status = 'fulfilled' where id = '${contractor.id}'`), /Safety Supplies workflow/)
    assert.match(
      asPostgres(`update public.forge_supply_request_events set message = 'x' where request_id = '${main.id}'`, true),
      /can't be changed/
    )
    assert.match(asPostgres(`delete from public.forge_supply_request_events where request_id = '${main.id}'`, true), /kept/)
    assert.match(
      asPostgres(`update public.forge_supply_requests set personnel_id = '${OTHER_ORG}' where id = '${app.id}'`, true),
      /same company|foreign key/
    )
    await fails(
      rpc('forge_supply_station_save', {
        p_organization_id: OTHER_ORG,
        p_actor_user_id: ADMIN,
        p_station_id: null,
        p_data: { name: 'x', supply_location_id: room }
      }),
      /supply room/,
      'another company cannot use the room'
    )
    await fails(
      rpc('forge_supply_request_cancel', { p_organization_id: OTHER_ORG, p_actor_user_id: ADMIN, p_request_id: app.id, p_data: { reason: 'x' } }),
      /not found/,
      'another company cannot change the request'
    )

    for (const table of ['forge_supply_stations', 'forge_supply_requests', 'forge_supply_request_lines', 'forge_supply_request_events']) {
      const anon = await rest(table, 'select=id&limit=1', { token: ANON_KEY })
      const signed = await rest(table, 'select=id&limit=1', { token: user.access_token })

      assert.ok(anon.status >= 400 || (Array.isArray(anon.data) && anon.data.length === 0), table + ' anon')
      assert.ok(signed.status >= 400 || (Array.isArray(signed.data) && signed.data.length === 0), table + ' signed in')
    }
    const signedRpc = await rpc(
      'forge_supply_request_submit',
      { p_organization_id: ORG, p_actor_user_id: null, p_data: {} },
      { token: user.access_token }
    )

    assert.ok(signedRpc.status >= 400, 'signed-in users cannot call the functions')
    console.log('ok - guards: workflow only, events kept, one company; no direct access')

    // -----------------------------------------------------------------------
    // Permission, grants, menu
    // -----------------------------------------------------------------------
    const [permission] = await ok(rest('forge_permission_registry', 'permission_key=eq.supplies.request&select=id,default_scope'), 'permission')

    assert.equal(permission.default_scope, 'own')
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(rest('forge_tenant_role_permissions', `permission_id=eq.${permission.id}&select=role_id,scope`), 'grants')
    const granted = new Set(grants.map(row => roles.find(role => role.id === row.role_id)?.role_key))

    for (const key of ['employee', 'read-only', 'supervisor', 'location-administrator', 'company-administrator', 'company-owner'])
      assert.ok(granted.has(key), key + ' may request')
    assert.ok(grants.every(row => row.scope === 'own'))
    const menu = await ok(
      rest('forge_experience_elements', 'element_key=eq.nav.supply_requests_mine&select=route,settings'),
      'menu'
    )

    assert.equal(menu[0].route, '/supplies/my-requests')
    assert.equal(menu[0].settings.required_permission, 'supplies.request')
    console.log('ok - permission, grants and menu')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s28_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s28_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s28_requests on commit drop as select id from public.forge_supply_requests where supply_location_id in (select id from s28_rooms);
       delete from public.forge_supply_request_events where request_id in (select id from s28_requests);
       delete from public.forge_supply_request_lines where request_id in (select id from s28_requests);
       delete from public.forge_supply_requests where id in (select id from s28_requests);
       delete from public.forge_qr_codes where organization_id = '${ORG}' and qr_number = 'X-${RUN}';
       delete from public.forge_supply_activity where subject_id in (select id from public.forge_supply_stations where supply_location_id in (select id from s28_rooms));
       delete from public.forge_supply_stations where supply_location_id in (select id from s28_rooms);
       delete from public.forge_supply_movements where item_id in (select id from s28_items);
       delete from public.forge_supply_assignments where item_id in (select id from s28_items);
       delete from public.forge_supply_issues where supply_location_id in (select id from s28_rooms);
       delete from public.forge_supply_lots where item_id in (select id from s28_items);
       delete from public.forge_supply_stock where item_id in (select id from s28_items);
       delete from public.forge_supply_variants where item_id in (select id from s28_items);
       delete from public.forge_supply_activity where subject_id in (select id from s28_items union all select id from s28_rooms);
       delete from public.forge_supply_items where id in (select id from s28_items);
       delete from public.forge_supply_locations where id in (select id from s28_rooms);
       ${hadSettings ? `update public.forge_supply_settings s set allow_negative_stock = o.allow_negative_stock, require_signature = o.require_signature, allow_training_override = o.allow_training_override, expiry_warning_days = o.expiry_warning_days from json_populate_record(null::public.forge_supply_settings, '${originalSettings.replace(/'/g, "''")}') o where s.organization_id = '${ORG}';` : `delete from public.forge_supply_settings where organization_id = '${ORG}';`}
       delete from public.forge_supply_activity where organization_id = '${ORG}' and subject_kind = 'settings' and created_at > now() - interval '1 hour' and actor_user_id = '${ADMIN}';
       commit;`
    )
  }

  console.log('\nport-s28b supply request database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
