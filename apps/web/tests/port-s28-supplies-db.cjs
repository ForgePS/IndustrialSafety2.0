/**
 * Port slice 28 (safety supplies): database contract checks.
 * System categories seeded once; supply rooms (codes, location, archive refused with stock); items (tracking rules, sizes);
 * receive with weighted average cost; issue with a signature, refused past what's available; lots first-expiring-first,
 * expired and quarantined lots skipped; serialized units numbered per unit and assigned to a person; training required
 * before issue, and the override; PPE returns (only good or fair back to stock); unit status changes; transfers moving only
 * the quantity sent; adjustments; reservations (taking reserved stock needs it only once); negative stock setting; low
 * stock; guards (workflow only, ledger and issues append-only, one company); no access for anon or signed-in users;
 * permissions, grants and menu.
 * Run: node apps/web/tests/port-s28-supplies-db.cjs   (needs Docker for the local database)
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
const TAG = `DB-S28 ${RUN}`
const CODE = `S28${RUN}`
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
const addDays = (iso, days) => new Date(Date.parse(iso + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY)
    throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const today = psql(`select public.forge_supply_today('${ORG}');`).trim()
  const hadSettings =
    psql(`select count(*) from public.forge_supply_settings where organization_id = '${ORG}';`).trim() === '1'
  const originalSettings = psql(`select row_to_json(s) from public.forge_supply_settings_for('${ORG}') s;`).trim()

  try {
    // -----------------------------------------------------------------------
    // Categories, supply rooms, items
    // -----------------------------------------------------------------------
    await ok(rpc('forge_supply_ensure_categories', { p_organization_id: ORG }), 'categories')
    await ok(rpc('forge_supply_ensure_categories', { p_organization_id: ORG }), 'categories again')
    assert.equal(
      psql(
        `select count(*) from public.forge_supply_categories where organization_id = '${ORG}' and is_system and archived_at is null;`
      ).trim(),
      '11'
    )
    const ppe = psql(
      `select id from public.forge_supply_categories where organization_id = '${ORG}' and code = 'PPE' and archived_at is null;`
    ).trim()

    const roomA = await ok(roomSave({ name: 'Main crib', code: `${CODE}-A` }), 'room A')
    const roomB = await ok(roomSave({ name: 'Truck 7', code: `${CODE}-B`, kind: 'vehicle' }), 'room B')

    await fails(roomSave({ name: 'Dup', code: `${CODE}-a` }), /already uses the code/, 'duplicate room code')
    await fails(
      roomSave({ name: 'Elsewhere', code: `${CODE}-X`, location_id: OTHER_LOCATION }),
      /Choose the location/,
      'room at another company location'
    )
    await fails(
      rpc('forge_supply_location_save', {
        ...actor,
        p_supply_location_id: null,
        p_data: { location_id: LOCATION, name: '' }
      }),
      /name/,
      'room name'
    )

    await fails(itemSave({ name: 'Bad', serial_tracking: true, lot_tracking: true }), /not both/, 'serial and lot')
    await fails(itemSave({ name: 'Bad', expiration_tracking: true }), /lot tracking/, 'expiry without lots')
    const gloves = await ok(
      itemSave({
        name: 'Nitrile gloves',
        category_id: ppe,
        unit_of_measure: 'bx',
        reorder_point: '5',
        reorder_quantity: '20'
      }),
      'gloves'
    )
    const glovesRow = (
      await ok(
        rest('forge_supply_items', `id=eq.${gloves}&select=item_number,unit_of_measure,inventory_type`),
        'gloves row'
      )
    )[0]

    assert.match(glovesRow.item_number, /^SSI-\d{6}$/)
    assert.equal(glovesRow.unit_of_measure, 'BX')
    const sizeM = await ok(
      rpc('forge_supply_variant_save', {
        ...actor,
        p_item_id: gloves,
        p_variant_id: null,
        p_data: { name: 'Medium', code: 'm' }
      }),
      'size M'
    )

    await ok(
      rpc('forge_supply_variant_save', {
        ...actor,
        p_item_id: gloves,
        p_variant_id: null,
        p_data: { name: 'Large', code: 'L' }
      }),
      'size L'
    )
    await fails(
      rpc('forge_supply_variant_save', {
        ...actor,
        p_item_id: gloves,
        p_variant_id: null,
        p_data: { name: 'Medium again', code: 'M' }
      }),
      /already has a size/,
      'duplicate size'
    )
    const eyewash = await ok(
      itemSave({ name: 'Eyewash bottle', inventory_type: 'lot_controlled', expiration_tracking: true }),
      'eyewash'
    )
    const harness = await ok(
      itemSave({
        name: 'Full body harness',
        inventory_type: 'serialized',
        assign_to_employee: true,
        inspection_interval_days: '180'
      }),
      'harness'
    )
    console.log('ok - categories seeded once, supply rooms, items, tracking rules and sizes')

    // -----------------------------------------------------------------------
    // Receive and weighted average cost
    // -----------------------------------------------------------------------
    await fails(
      receive({ item_id: gloves, supply_location_id: roomA, quantity: '10' }),
      /Choose a size/,
      'size required'
    )
    await fails(
      receive({ item_id: gloves, variant_id: sizeM, supply_location_id: roomA, quantity: '0' }),
      /over zero/,
      'zero quantity'
    )
    await ok(
      receive({ item_id: gloves, variant_id: sizeM, supply_location_id: roomA, quantity: '10', unit_cost: '2' }),
      'receive 10 @ 2'
    )
    await ok(
      receive({ item_id: gloves, variant_id: sizeM, supply_location_id: roomA, quantity: '10', unit_cost: '4' }),
      'receive 10 @ 4'
    )
    let s = await stock(gloves, roomA, sizeM)

    assert.deepEqual([s.on_hand, s.available, s.average_cost], [20, 20, 3])
    assert.equal(Number(psql(`select average_cost from public.forge_supply_items where id = '${gloves}';`).trim()), 3)
    assert.equal(Number(psql(`select last_cost from public.forge_supply_items where id = '${gloves}';`).trim()), 4)
    console.log('ok - receive needs a size and a quantity; average cost weighted by quantity')

    // -----------------------------------------------------------------------
    // Issue
    // -----------------------------------------------------------------------
    await fails(
      issue({
        supply_location_id: roomA,
        signature_data_url: null,
        lines: [{ item_id: gloves, variant_id: sizeM, quantity: '1' }]
      }),
      /must sign/,
      'signature'
    )
    await fails(issue({ supply_location_id: roomA, lines: [] }), /at least one item/, 'no lines')
    await fails(issue({ supply_location_id: roomA }), /at least one item/, 'lines missing')
    const issue1 = await ok(
      issue({ supply_location_id: roomA, lines: [{ item_id: gloves, variant_id: sizeM, quantity: '4' }] }),
      'issue 4'
    )
    const issueRow = (
      await ok(
        rest('forge_supply_issues', `id=eq.${issue1}&select=issue_number,recipient_name,department_id,signed_at`),
        'issue row'
      )
    )[0]

    assert.match(issueRow.issue_number, /^ISS-\d{6}$/)
    assert.equal(issueRow.recipient_name, 'Marcus Bell')
    assert.ok(issueRow.signed_at)
    assert.equal((await stock(gloves, roomA, sizeM)).on_hand, 16)
    const move = (
      await ok(
        rest(
          'forge_supply_movements',
          `issue_id=eq.${issue1}&select=kind,quantity,on_hand_before,on_hand_after,personnel_id`
        ),
        'movement'
      )
    )[0]

    assert.deepEqual(
      [move.kind, Number(move.quantity), Number(move.on_hand_before), Number(move.on_hand_after), move.personnel_id],
      ['issue', -4, 20, 16, PERSON]
    )
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: gloves, variant_id: sizeM, quantity: '17' }] }),
      /Not enough .* 16 available/,
      'over-issue'
    )
    assert.equal((await stock(gloves, roomA, sizeM)).on_hand, 16, 'a refused issue changes nothing')
    assert.equal(
      psql(`select count(*) from public.forge_supply_issues where supply_location_id = '${roomA}';`).trim(),
      '1',
      'a refused issue leaves no record'
    )
    console.log('ok - issue with signature to a person, refused past what is available, ledger before and after')

    // -----------------------------------------------------------------------
    // Lots: first-expiring-first, expired and quarantined skipped
    // -----------------------------------------------------------------------
    await fails(
      receive({ item_id: eyewash, supply_location_id: roomA, quantity: '3', lot_number: 'A' }),
      /expiration date/,
      'expiry required'
    )
    await fails(
      receive({
        item_id: eyewash,
        supply_location_id: roomA,
        quantity: '3',
        lot_number: 'A',
        expires_on: addDays(today, -1)
      }),
      /already expired/,
      'expired stock'
    )
    const lotA = (
      await ok(
        receive({
          item_id: eyewash,
          supply_location_id: roomA,
          quantity: '3',
          lot_number: 'A',
          expires_on: addDays(today, 100)
        }),
        'lot A'
      )
    ).lot_id
    const lotB = (
      await ok(
        receive({
          item_id: eyewash,
          supply_location_id: roomA,
          quantity: '2',
          lot_number: 'B',
          expires_on: addDays(today, 30)
        }),
        'lot B'
      )
    ).lot_id

    await ok(issue({ supply_location_id: roomA, lines: [{ item_id: eyewash, quantity: '4' }] }), 'issue 4 eyewash')
    assert.deepEqual([Number((await lot(lotB)).quantity), (await lot(lotB)).status], [0, 'depleted'])
    assert.equal(Number((await lot(lotA)).quantity), 1)
    assert.equal((await stock(eyewash, roomA)).on_hand, 1)
    await ok(
      rpc('forge_supply_lot_quarantine', {
        ...actor,
        p_lot_id: lotA,
        p_data: { quarantined: true, reason: 'Recall notice' }
      }),
      'quarantine'
    )
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: eyewash, quantity: '1' }] }),
      /Not enough in-date/,
      'quarantined lot skipped'
    )
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: eyewash, quantity: '1', lot_id: lotA }] }),
      /quarantined/,
      'quarantined lot named'
    )
    await ok(
      rpc('forge_supply_lot_quarantine', { ...actor, p_lot_id: lotA, p_data: { quarantined: false } }),
      'release'
    )
    // An expired lot is skipped (expiry moved back directly, as time would).
    psql(
      `begin; set local session_replication_role = replica; update public.forge_supply_lots set expires_on = '${addDays(today, -1)}' where id = '${lotA}'; commit;`
    )
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: eyewash, quantity: '1' }] }),
      /Not enough in-date/,
      'expired lot skipped'
    )
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: eyewash, quantity: '1', lot_id: lotA }] }),
      /expired on/,
      'expired lot named'
    )
    psql(
      `begin; set local session_replication_role = replica; update public.forge_supply_lots set expires_on = '${addDays(today, 100)}' where id = '${lotA}'; commit;`
    )
    console.log('ok - lots: expiry required, first-expiring-first, depleted, quarantined and expired lots skipped')

    // -----------------------------------------------------------------------
    // Serialized units, assignment, training
    // -----------------------------------------------------------------------
    await fails(
      receive({ item_id: harness, supply_location_id: roomA, quantity: '2', serials: ['H1'] }),
      /serial number for each/,
      'serial count'
    )
    const units = (
      await ok(
        receive({ item_id: harness, supply_location_id: roomA, quantity: '2', serials: [`H1-${RUN}`, ''] }),
        'receive harnesses'
      )
    ).serial_ids
    const unit1 = await serial(units[0])

    assert.match(unit1.asset_number, /^FAS-\d{6}$/)
    assert.equal(unit1.manufacturer_serial, `H1-${RUN}`)
    assert.equal(unit1.next_inspection_on, addDays(today, 180))
    await fails(
      receive({ item_id: harness, supply_location_id: roomA, quantity: '1', serials: [`H1-${RUN}`] }),
      /already recorded/,
      'duplicate serial'
    )
    assert.equal((await stock(harness, roomA)).on_hand, 2)
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: harness, quantity: '1', serial_ids: [] }] }),
      /Choose the 1 unit/,
      'units to issue'
    )
    await fails(
      issue({
        supply_location_id: roomA,
        personnel_id: null,
        recipient_name: 'Visitor',
        lines: [{ item_id: harness, quantity: '1', serial_ids: [units[0]] }]
      }),
      /assigned to a person/,
      'assign needs a person'
    )

    await ok(
      itemSave(
        {
          name: 'Full body harness',
          inventory_type: 'serialized',
          assign_to_employee: true,
          inspection_interval_days: '180',
          required_course_ids: [COURSE]
        },
        harness
      ),
      'require training'
    )
    assert.equal(
      psql(
        `select count(*) from public.forge_training_completions where personnel_id = '${PERSON}' and course_id = '${COURSE}';`
      ).trim(),
      '0',
      'test person lacks the course'
    )
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: harness, quantity: '1', serial_ids: [units[0]] }] }),
      /needs current training .* Combustible Grain Dust/,
      'training required'
    )
    await fails(
      issue({
        supply_location_id: roomA,
        training_override_reason: 'Trained on paper',
        lines: [{ item_id: harness, quantity: '1', serial_ids: [units[0]] }]
      }),
      /doesn't allow issuing without/,
      'override off'
    )
    await settings({ allow_training_override: true })
    const issue2 = await ok(
      issue({
        supply_location_id: roomA,
        training_override_reason: 'Trained on paper',
        lines: [{ item_id: harness, quantity: '1', serial_ids: [units[0]] }]
      }),
      'issue with override'
    )

    assert.equal(
      (await ok(rest('forge_supply_issues', `id=eq.${issue2}&select=training_override_reason`), 'override'))[0]
        .training_override_reason,
      'Trained on paper'
    )
    await settings({ allow_training_override: false })
    await ok(
      itemSave(
        {
          name: 'Full body harness',
          inventory_type: 'serialized',
          assign_to_employee: true,
          inspection_interval_days: '180'
        },
        harness
      ),
      'drop training'
    )
    const issued = await serial(units[0])

    assert.deepEqual(
      [issued.status, issued.assigned_personnel_id, issued.supply_location_id],
      ['assigned', PERSON, null]
    )
    const assignment = (
      await ok(
        rest('forge_supply_assignments', `serial_id=eq.${units[0]}&select=id,status,quantity,personnel_id`),
        'assignment'
      )
    )[0]

    assert.deepEqual([assignment.status, Number(assignment.quantity), assignment.personnel_id], ['assigned', 1, PERSON])
    assert.equal((await stock(harness, roomA)).on_hand, 1)
    await fails(
      issue({ supply_location_id: roomA, lines: [{ item_id: harness, quantity: '1', serial_ids: [units[0]] }] }),
      /isn't available/,
      'unit already out'
    )
    await fails(
      itemSave({ name: 'Full body harness', inventory_type: 'consumable', serial_tracking: false }, harness),
      /can't be changed once/,
      'tracking fixed after movements'
    )
    console.log(
      'ok - serialized units numbered per unit, issued by unit and assigned, training required unless overridden with a reason'
    )

    // -----------------------------------------------------------------------
    // PPE return and unit status
    // -----------------------------------------------------------------------
    await fails(
      rpc('forge_supply_assignment_return', { ...actor, p_assignment_id: assignment.id, p_data: {} }),
      /condition/,
      'condition required'
    )
    await ok(
      rpc('forge_supply_assignment_return', {
        ...actor,
        p_assignment_id: assignment.id,
        p_data: { condition: 'damaged', disposition: 'return_to_stock', note: 'Webbing cut' }
      }),
      'return damaged'
    )
    const back = await serial(units[0])

    assert.deepEqual([back.status, back.condition], ['out_of_service', 'damaged'])
    assert.equal(
      (await ok(rest('forge_supply_assignments', `id=eq.${assignment.id}&select=return_disposition`), 'disposition'))[0]
        .return_disposition,
      'scrap',
      'damaged PPE never goes back to stock'
    )
    assert.equal((await stock(harness, roomA)).on_hand, 1, 'no stock for damaged PPE')
    await fails(
      rpc('forge_supply_assignment_return', {
        ...actor,
        p_assignment_id: assignment.id,
        p_data: { condition: 'good' }
      }),
      /already been returned/,
      'returned twice'
    )
    await fails(
      rpc('forge_supply_serial_status', { ...actor, p_serial_id: units[0], p_data: { status: 'available' } }),
      /no supply room/,
      'no room to go back to'
    )
    await fails(
      rpc('forge_supply_serial_status', { ...actor, p_serial_id: units[1], p_data: { status: 'lost' } }),
      /reason/,
      'lost needs a reason'
    )
    await ok(
      rpc('forge_supply_serial_status', {
        ...actor,
        p_serial_id: units[1],
        p_data: { status: 'out_of_service', note: 'Failed inspection' }
      }),
      'out of service'
    )
    assert.equal((await stock(harness, roomA)).on_hand, 0, 'out of service leaves stock')
    await ok(
      rpc('forge_supply_serial_status', {
        ...actor,
        p_serial_id: units[1],
        p_data: { status: 'available', note: 'Repaired' }
      }),
      'back in service'
    )
    assert.equal((await stock(harness, roomA)).on_hand, 1)

    // A good assignment goes back to stock.
    const vest = await ok(
      itemSave({
        name: 'Hi-vis vest',
        assign_to_employee: true,
        replace_after_days: '365',
        primary_supply_location_id: roomA
      }),
      'vest'
    )

    await ok(receive({ item_id: vest, supply_location_id: roomA, quantity: '3' }), 'receive vests')
    await ok(issue({ supply_location_id: roomA, lines: [{ item_id: vest, quantity: '1' }] }), 'issue vest')
    const vestAssignment = (
      await ok(rest('forge_supply_assignments', `item_id=eq.${vest}&select=id,replacement_due_on`), 'vest assignment')
    )[0]

    assert.equal(vestAssignment.replacement_due_on, addDays(today, 365))
    await ok(
      rpc('forge_supply_assignment_return', {
        ...actor,
        p_assignment_id: vestAssignment.id,
        p_data: { condition: 'good' }
      }),
      'return vest'
    )
    assert.equal((await stock(vest, roomA)).on_hand, 3, 'good PPE back in its primary room')
    console.log('ok - PPE returns: damaged out of service, good back to stock; unit status changes move stock')

    // -----------------------------------------------------------------------
    // Transfers and adjustments
    // -----------------------------------------------------------------------
    await fails(
      rpc('forge_supply_transfer', {
        ...actor,
        p_data: {
          from_supply_location_id: roomA,
          to_supply_location_id: roomA,
          lines: [{ item_id: gloves, variant_id: sizeM, quantity: '1' }]
        }
      }),
      /different supply room/,
      'same room'
    )
    const transfer = await ok(
      rpc('forge_supply_transfer', {
        ...actor,
        p_data: {
          from_supply_location_id: roomA,
          to_supply_location_id: roomB,
          lines: [
            { item_id: gloves, variant_id: sizeM, quantity: '2' },
            { item_id: eyewash, quantity: '1' }
          ]
        }
      }),
      'transfer'
    )

    assert.match(
      (await ok(rest('forge_supply_transfers', `id=eq.${transfer}&select=transfer_number`), 'transfer row'))[0]
        .transfer_number,
      /^TRF-\d{6}$/
    )
    assert.equal((await stock(gloves, roomA, sizeM)).on_hand, 14)
    assert.equal((await stock(gloves, roomB, sizeM)).on_hand, 2)
    assert.equal(Number((await lot(lotA)).quantity), 0, 'source lot reduced by the quantity sent')
    const movedLot = (
      await ok(
        rest(
          'forge_supply_lots',
          `item_id=eq.${eyewash}&supply_location_id=eq.${roomB}&select=lot_number,quantity,expires_on`
        ),
        'moved lot'
      )
    )[0]

    assert.deepEqual(
      [movedLot.lot_number, Number(movedLot.quantity), movedLot.expires_on],
      ['A', 1, addDays(today, 100)]
    )

    await fails(
      rpc('forge_supply_adjust', {
        ...actor,
        p_data: { item_id: gloves, variant_id: sizeM, supply_location_id: roomA, quantity: '13' }
      }),
      /reason/,
      'adjust reason'
    )
    await fails(
      rpc('forge_supply_adjust', {
        ...actor,
        p_data: { item_id: harness, supply_location_id: roomA, quantity: '5', reason: 'x' }
      }),
      /Serialized items/,
      'serial adjust'
    )
    await fails(
      rpc('forge_supply_adjust', {
        ...actor,
        p_data: { item_id: eyewash, supply_location_id: roomB, quantity: '5', reason: 'x' }
      }),
      /Choose the lot/,
      'lot adjust needs the lot'
    )
    await ok(
      rpc('forge_supply_adjust', {
        ...actor,
        p_data: {
          item_id: gloves,
          variant_id: sizeM,
          supply_location_id: roomA,
          quantity: '13',
          reason: 'Count',
          counted: true
        }
      }),
      'adjust'
    )
    assert.equal((await stock(gloves, roomA, sizeM)).on_hand, 13)
    assert.ok(
      psql(
        `select last_counted_at from public.forge_supply_stock where item_id = '${gloves}' and supply_location_id = '${roomA}' and variant_id = '${sizeM}';`
      ).trim()
    )
    console.log('ok - transfers move only the quantity sent (lots split with their expiry); adjustments need a reason')

    // -----------------------------------------------------------------------
    // Reservations and negative stock
    // -----------------------------------------------------------------------
    const apply = (kind, quantity, reserved) =>
      rpc('forge_supply_apply', {
        ...actor,
        p_kind: kind,
        p_item_id: gloves,
        p_variant_id: sizeM,
        p_supply_location_id: roomB,
        p_quantity: quantity,
        p_reserved_change: reserved,
        p_extra: {}
      })

    await ok(apply('reserve', 0, 2), 'reserve 2')
    s = await stock(gloves, roomB, sizeM)
    assert.deepEqual([s.on_hand, s.reserved, s.available], [2, 2, 0])
    await fails(apply('reserve', 0, 1), /Not enough/, 'reserve past available')
    await fails(
      issue({ supply_location_id: roomB, lines: [{ item_id: gloves, variant_id: sizeM, quantity: '1' }] }),
      /0 available/,
      'reserved stock not issued to others'
    )
    await ok(apply('issue', -2, -2), 'take the reserved 2')
    s = await stock(gloves, roomB, sizeM)
    assert.deepEqual([s.on_hand, s.reserved, s.available], [0, 0, 0])

    await settings({ allow_negative_stock: true })
    await ok(
      issue({ supply_location_id: roomB, lines: [{ item_id: gloves, variant_id: sizeM, quantity: '1' }] }),
      'negative allowed'
    )
    assert.equal((await stock(gloves, roomB, sizeM)).on_hand, -1)
    await settings({ allow_negative_stock: false })
    await ok(
      rpc('forge_supply_adjust', {
        ...actor,
        p_data: { item_id: gloves, variant_id: sizeM, supply_location_id: roomB, quantity: '0', reason: 'Correct' }
      }),
      'back to zero'
    )
    console.log('ok - reservations: taking reserved stock needs it once; negative stock only when allowed')

    // -----------------------------------------------------------------------
    // Low stock, archive refusals
    // -----------------------------------------------------------------------
    const low = await ok(
      rpc('forge_supply_low_stock', { p_organization_id: ORG, p_location_ids: [LOCATION] }),
      'low stock'
    )
    const lowB = low.find(row => row.item_id === gloves && row.supply_location_id === roomB)

    assert.ok(lowB, 'room B gloves at or under the reorder point')
    assert.equal(Number(lowB.suggested), 20, 'suggested = reorder quantity')
    assert.ok(
      !low.some(row => row.item_id === gloves && row.supply_location_id === roomA),
      'room A gloves above the reorder point'
    )
    await ok(
      rpc('forge_supply_stock_levels', {
        ...actor,
        p_item_id: gloves,
        p_variant_id: sizeM,
        p_supply_location_id: roomA,
        p_data: { reorder_point: '15' }
      }),
      'room level'
    )
    assert.ok(
      (await ok(rpc('forge_supply_low_stock', { p_organization_id: ORG, p_location_ids: null }), 'low 2')).some(
        row => row.item_id === gloves && row.supply_location_id === roomA
      ),
      'room reorder point wins'
    )
    await fails(
      rpc('forge_supply_item_archive', { ...actor, p_item_id: gloves, p_restore: false }),
      /before archiving/,
      'archive item with stock'
    )
    await fails(
      rpc('forge_supply_location_archive', { ...actor, p_supply_location_id: roomA }),
      /before archiving/,
      'archive room with stock'
    )
    console.log('ok - low stock by the room or item reorder point; archive refused while stock is left')

    // -----------------------------------------------------------------------
    // Guards
    // -----------------------------------------------------------------------
    assert.match(
      asPostgres(`update public.forge_supply_stock set on_hand = 99 where item_id = '${gloves}'`, false),
      /only through the Safety Supplies workflow/
    )
    assert.match(
      asPostgres(`update public.forge_supply_movements set quantity = 1 where issue_id = '${issue1}'`, true),
      /can't be changed/
    )
    assert.match(asPostgres(`delete from public.forge_supply_issues where id = '${issue1}'`, true), /kept/)
    assert.match(
      asPostgres(`update public.forge_supply_assignments set quantity = 5 where id = '${vestAssignment.id}'`, true),
      /returned assignment/
    )
    assert.match(
      asPostgres(
        `insert into public.forge_supply_stock (organization_id, item_id, supply_location_id, location_id) values ('${OTHER_ORG}', '${gloves}', '${roomA}', '${OTHER_LOCATION}')`,
        true
      ),
      /same company/
    )
    assert.match(
      asPostgres(
        `update public.forge_supply_locations set location_id = '${OTHER_LOCATION}' where id = '${roomA}'`,
        true
      ),
      /same company/
    )
    console.log('ok - guards: workflow only, ledger, issues and returned assignments kept as recorded, one company')

    // -----------------------------------------------------------------------
    // No direct access for anon or signed-in users
    // -----------------------------------------------------------------------
    for (const table of [
      'forge_supply_settings',
      'forge_supply_items',
      'forge_supply_stock',
      'forge_supply_lots',
      'forge_supply_serials',
      'forge_supply_issues',
      'forge_supply_assignments',
      'forge_supply_movements'
    ]) {
      const asUser = await rest(table, 'select=organization_id&limit=1', { token: user.access_token })
      const asAnon = await rest(table, 'select=organization_id&limit=1', { token: ANON_KEY })

      assert.ok(
        asUser.status >= 400 || (Array.isArray(asUser.data) && asUser.data.length === 0),
        table + ' is closed to signed-in users'
      )
      assert.ok(
        asAnon.status >= 400 || (Array.isArray(asAnon.data) && asAnon.data.length === 0),
        table + ' is closed to anon'
      )
    }
    await fails(
      rpc('forge_supply_issue', { ...actor, p_actor_user_id: USER, p_data: {} }, { token: user.access_token }),
      /permission denied|not find/,
      'rpc as user'
    )
    await fails(
      rpc('forge_supply_low_stock', { p_organization_id: ORG, p_location_ids: null }, { token: ANON_KEY }),
      /permission denied|not find/,
      'rpc as anon'
    )
    console.log('ok - no direct access for anon or signed-in users')

    // -----------------------------------------------------------------------
    // Permissions, grants, menu
    // -----------------------------------------------------------------------
    const permissions = await ok(
      // supplies.request (slice 28b), supplies.purchase and supplies.inspect (slice 28c) are checked by their own tests.
      rest(
        'forge_permission_registry',
        'feature_key=eq.safety_supplies&permission_key=not.in.(supplies.request,supplies.purchase,supplies.inspect)&select=id,permission_key'
      ),
      'permissions'
    )

    assert.deepEqual(permissions.map(row => row.permission_key).sort(), [
      'supplies.issue',
      'supplies.manage',
      'supplies.stock',
      'supplies.view'
    ])
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(
      rest(
        'forge_tenant_role_permissions',
        `select=role_id,permission_id,scope&permission_id=in.(${permissions.map(row => row.id).join(',')})`
      ),
      'grants'
    )
    const grantsFor = roleKey => {
      const role = roles.find(row => row.role_key === roleKey)

      return Object.fromEntries(
        (role ? grants.filter(row => row.role_id === role.id) : []).map(row => [
          permissions.find(p => p.id === row.permission_id).permission_key,
          row.scope
        ])
      )
    }

    assert.deepEqual(grantsFor('read-only'), { 'supplies.view': 'organization' })
    assert.deepEqual(grantsFor('employee'), {})
    assert.deepEqual(grantsFor('supervisor'), { 'supplies.view': 'location', 'supplies.issue': 'location' })
    assert.equal(grantsFor('location-administrator')['supplies.manage'], 'location')
    assert.equal(grantsFor('company-administrator')['supplies.stock'], 'organization')
    const menu = await ok(
      rest('forge_experience_elements', 'element_key=eq.nav.supplies&select=route,category'),
      'menu'
    )

    assert.deepEqual(menu, [{ route: '/supplies', category: 'Equipment & Operations' }])
    console.log('ok - permissions, grants and menu')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s28_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s28_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name like '${TAG}%';
       delete from public.forge_supply_movements where item_id in (select id from s28_items);
       delete from public.forge_supply_assignments where item_id in (select id from s28_items);
       delete from public.forge_supply_issues where supply_location_id in (select id from s28_rooms);
       delete from public.forge_supply_transfers where from_supply_location_id in (select id from s28_rooms);
       delete from public.forge_supply_serials where item_id in (select id from s28_items);
       delete from public.forge_supply_lots where item_id in (select id from s28_items);
       delete from public.forge_supply_stock where item_id in (select id from s28_items);
       delete from public.forge_supply_variants where item_id in (select id from s28_items);
       delete from public.forge_supply_activity where subject_id in (select id from s28_items union all select id from s28_rooms union all select id from public.forge_supply_assignments where item_id in (select id from s28_items));
       delete from public.forge_supply_items where id in (select id from s28_items);
       delete from public.forge_supply_locations where id in (select id from s28_rooms);
       ${hadSettings ? `update public.forge_supply_settings s set allow_negative_stock = o.allow_negative_stock, require_signature = o.require_signature, allow_training_override = o.allow_training_override, expiry_warning_days = o.expiry_warning_days from json_populate_record(null::public.forge_supply_settings, '${originalSettings.replace(/'/g, "''")}') o where s.organization_id = '${ORG}';` : `delete from public.forge_supply_settings where organization_id = '${ORG}';`}
       delete from public.forge_supply_activity where organization_id = '${ORG}' and subject_kind = 'settings' and created_at > now() - interval '1 hour' and actor_user_id = '${ADMIN}';
       commit;`
    )
  }

  console.log('\nport-s28 safety supplies database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
