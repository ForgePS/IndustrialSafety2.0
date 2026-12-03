/**
 * Port slice 24 (warehouse safety): database contract checks.
 * Damage grades from measurements and the "only worse" rule; rack status from open damage; red offloaded before repair,
 * amber repair date; an inspection with a failed item needs damage; expert inspections need the inspector's name and
 * also count as internal; zone problems and the aisle / sprinkler math; rack set-up refusals; dock check results and
 * refusals (out-of-service dock, unanswered items), release; corrective actions linked once; walkthrough templates seeded
 * once; guards (workflow only on real rows, recorded damage fixed, inspections and activity append-only, dock check
 * answers fixed, one company, photos inside the company); no access for anon or signed-in users; permissions, grants,
 * menu and the photo bucket.
 * Run: node apps/web/tests/port-s24-warehouse-db.cjs   (needs Docker for the local database)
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
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S24 ${RUN}`

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'return=representation' },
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

  assert.ok(result.status >= 400, label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data))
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

/** Run SQL as supabase_admin in the local database (test setup and clean-up only). */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

/** Run SQL as postgres (triggers fire); `workflow` turns the warehouse workflow flag on first. Returns 'ok' or the error. */
const asPostgres = (sql, workflow) => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: `begin; ${workflow ? "select set_config('forge.warehouse_workflow', 'on', true);" : ''} ${sql}; rollback;`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const zoneSave = (data, id = null) => rpc('forge_warehouse_zone_save', { ...actor, p_zone_id: id, p_data: { location_id: LOCATION, ...data, name: data.name === '' ? '' : `${TAG} ${data.name}` } })
const rackSave = (data, id = null) => rpc('forge_warehouse_rack_save', { ...actor, p_rack_id: id, p_data: { location_id: LOCATION, load_plaque_posted: true, anchored: true, beam_capacity_lb: '4000', ...data, label: data.label === '' ? '' : `${TAG} ${data.label}` } })
const report = (rackId, item, extra = {}) =>
  rpc('forge_warehouse_report_damage', { ...actor, p_actor_user_id: extra.actor === undefined ? ADMIN : extra.actor, p_rack_id: rackId, p_via: extra.via || 'report', p_item: { component: 'upright', description: 'Bent', ...item } })
const inspect = (rackId, data, damage = []) => rpc('forge_warehouse_rack_inspect', { ...actor, p_rack_id: rackId, p_data: data, p_damage: damage })
const dockSave = (data, id = null) => rpc('forge_warehouse_dock_save', { ...actor, p_dock_id: id, p_data: { location_id: LOCATION, leveler_type: 'hydraulic', plate_capacity_lb: '20000', restraint: 'vehicle_restraint', has_lights: true, ...data, door_number: `${TAG} ${data.door_number}` } })
const dockCheck = (dockId, data) => rpc('forge_warehouse_dock_check', { ...actor, p_dock_id: dockId, p_data: { operation: 'unloading', trailer_number: 'TR-1', tractor_attached: true, ...data } })
const rack = async id => (await ok(rest('forge_warehouse_racks', `id=eq.${id}&select=*`), 'rack'))[0]
const damageRow = async id => (await ok(rest('forge_warehouse_rack_damage', `id=eq.${id}&select=*`), 'damage'))[0]
const standing = async id => (await ok(rpc('forge_warehouse_rack_standing', { p_organization_id: ORG, p_rack_id: id }), 'standing'))[0]
const ALL_YES = { plaque: 'yes', plumb: 'yes', beams: 'yes', locks: 'yes', anchors: 'yes', braces: 'yes', decking: 'yes', loads: 'yes', flue: 'yes', protection: 'yes' }
const DOCK_YES = { restraint: 'yes', trailer_floor: 'yes', plate_secured: 'yes', leveler_ok: 'yes', lights: 'yes', area_clear: 'yes' }

/** A corrective action row made directly (test setup), returning its id. */
const capa = (org, title) =>
  psql(
    `begin; set local session_replication_role = replica;
     insert into public.forge_corrective_actions (organization_id, action_number, title, source_type) values ('${org}', '${TAG}-' || substr(md5(random()::text), 1, 6), '${title}', 'warehouse_rack_damage') returning id;
     commit;`
  )
    .trim()
    .split(/\s+/)[0]

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const today = psql(`select public.forge_warehouse_today('${ORG}');`).trim()
  const amberDays = Number(psql(`select amber_repair_days from public.forge_warehouse_settings_for('${ORG}');`).trim())
  const addDays = (iso, days) => new Date(Date.parse(iso + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)

  try {
    // -----------------------------------------------------------------------
    // Zones: refusals, problems, aisle and sprinkler math
    // -----------------------------------------------------------------------
    assert.equal(Number(await ok(rpc('forge_warehouse_aisle_needed', { p_traffic: 'one_way', p_widest_in: 48 }), 'aisle one way')), 84)
    assert.equal(Number(await ok(rpc('forge_warehouse_aisle_needed', { p_traffic: 'two_way', p_widest_in: 48 }), 'aisle two way')), 132)
    assert.equal(await ok(rpc('forge_warehouse_aisle_needed', { p_traffic: 'none', p_widest_in: 48 }), 'aisle none'), null)
    await fails(zoneSave({ name: '' }), /Name the zone/, 'zone without a name')
    await fails(zoneSave({ name: 'x', location_id: '' }), /Choose the location/, 'zone without a location')
    await fails(zoneSave({ name: 'x', traffic: 'two_way', aisle_width_in: '100' }), /widest vehicle/, 'aisle without the vehicle')
    await fails(zoneSave({ name: 'x', location_id: OTHER_LOCATION }), /location/i, 'zone at another company location')

    const badZone = await ok(
      zoneSave({ name: 'Aisles 1-4', traffic: 'two_way', aisle_width_in: '100', widest_vehicle_in: '48', pedestrian_separation: 'none', sprinkler_type: 'standard', sprinkler_deflector_in: '300', max_stack_height_in: '290' }),
      'zone with problems'
    )
    const problems = await ok(rpc('forge_warehouse_zone_problems', { p_organization_id: ORG, p_zone_id: badZone }), 'zone problems')

    assert.deepEqual(problems.map(p => p.code), ['aisle_width', 'pedestrian_separation', 'speed_limit', 'mirrors', 'sprinkler_clearance'])
    assert.equal(problems[0].message, 'Aisle is 100 in wide; two-way traffic with a 48 in vehicle needs 132 in.')
    assert.equal(problems[4].message, 'Storage up to 290 in leaves 10 in below the sprinklers; at least 18 in is needed.')
    const esfr = await ok(zoneSave({ name: 'ESFR bay', sprinkler_type: 'esfr', sprinkler_deflector_in: '400', max_stack_height_in: '370' }), 'esfr zone')

    assert.match((await ok(rpc('forge_warehouse_zone_problems', { p_organization_id: ORG, p_zone_id: esfr }), 'esfr'))[0].message, /30 in below the sprinklers; at least 36 in/)
    const mezz = await ok(zoneSave({ name: 'Mezzanine', zone_type: 'mezzanine' }), 'mezzanine')

    assert.deepEqual((await ok(rpc('forge_warehouse_zone_problems', { p_organization_id: ORG, p_zone_id: mezz }), 'mezz')).map(p => p.code), ['load_rating'])
    const goodZone = await ok(
      zoneSave({ name: 'Good aisle', traffic: 'one_way', aisle_width_in: '84', widest_vehicle_in: '48', pedestrian_separation: 'marked', speed_limit_mph: '5', sprinkler_type: 'standard', sprinkler_deflector_in: '300', max_stack_height_in: '282' }),
      'good zone'
    )

    assert.equal((await ok(rpc('forge_warehouse_zone_problems', { p_organization_id: ORG, p_zone_id: goodZone }), 'good')).length, 0)
    await fails(zoneSave({ name: 'Good aisle' }), /duplicate|unique|already/i, 'duplicate zone name')
    console.log('ok - zones: refusals, problems, aisle and sprinkler clearance math')

    // -----------------------------------------------------------------------
    // Racks: numbering, set-up refusals, standing
    // -----------------------------------------------------------------------
    await fails(rackSave({ label: '' }), /Say where the rack is/, 'rack without a label')
    await fails(rackSave({ label: 'x', beam_capacity_lb: '5000', bay_capacity_lb: '4000' }), /bay capacity/, 'bay under beam')
    await fails(rackSave({ label: 'x', last_internal_on: addDays(today, 3) }), /future/, 'future inspection date')
    const otherZone = psql(
      `begin; set local session_replication_role = replica; insert into public.forge_warehouse_zones (organization_id, location_id, name) select '${ORG}', id, '${TAG} elsewhere' from public.locations where organization_id = '${ORG}' and id <> '${LOCATION}' limit 1 returning id; commit;`
    )
      .trim()
      .split(/\s+/)[0]

    if (otherZone) await fails(rackSave({ label: 'x', zone_id: otherZone }), /zone isn't at this location/, 'zone at another location')
    const rackA = await ok(rackSave({ label: 'Row A', zone_id: badZone, top_of_storage_in: '290', bays: '10', levels: '4', bay_capacity_lb: '16000' }), 'rack A')
    const a = await rack(rackA)

    assert.match(a.rack_number, /^RK-\d{4}$/)
    assert.equal(a.status, 'in_service')
    const rackB = await ok(rackSave({ label: 'Row B', load_plaque_posted: false, anchored: false, beam_capacity_lb: '', flue_space_in: '2' }), 'rack B')
    const b = await rack(rackB)

    assert.notEqual(a.rack_number, b.rack_number)
    const sb = await standing(rackB)

    assert.ok(sb.problems.includes('No load capacity plaque posted.'))
    assert.ok(sb.problems.includes('Uprights are not anchored to the floor.'))
    assert.ok(sb.problems.includes('Beam capacity is not recorded.'))
    assert.ok(sb.problems.includes('Flue space is under 3 in.'))
    assert.ok((await standing(rackA)).problems.some(p => /Top of storage is 10 in below the sprinklers/.test(p)))
    await fails(rpc('forge_warehouse_zone_archive', { ...actor, p_zone_id: badZone }), /Move or remove the racks and docks/, 'archive a zone with racks')
    await ok(rpc('forge_warehouse_zone_archive', { ...actor, p_zone_id: mezz }), 'archive an empty zone')
    await fails(rpc('forge_warehouse_rack_remove', { ...actor, p_rack_id: rackB, p_note: ' ' }), /Say why the rack is removed/, 'remove without a note')
    console.log('ok - racks: numbering, set-up refusals, standing problems, zone archive and rack removal refusals')

    // -----------------------------------------------------------------------
    // Grades and the "only worse" rule
    // -----------------------------------------------------------------------
    const grade = async (kind, mm, span) => ok(rpc('forge_warehouse_damage_grade', { p_kind: kind, p_mm: mm, p_span_mm: span }), 'grade ' + kind)

    assert.equal(await grade('upright_front', 5, null), 'green')
    assert.equal(await grade('upright_front', 7, null), 'amber')
    assert.equal(await grade('upright_front', 11, null), 'red')
    assert.equal(await grade('upright_side', 4, null), 'amber')
    assert.equal(await grade('beam_loaded', 20, 2700), 'red')
    assert.equal(await grade('beam_loaded', 10, 2700), 'green')
    assert.equal(await grade('beam_residual', 4, 2700), 'amber')
    assert.equal(await grade('none', 4, null), null)

    const green = await ok(report(rackB, { measurement_kind: 'upright_front', measurement_mm: '3' }), 'green damage')
    const measuredWorse = await ok(report(rackB, { measurement_kind: 'upright_front', measurement_mm: '7', severity: 'green' }), 'measured amber chosen green')
    const chosenWorse = await ok(report(rackB, { measurement_kind: 'upright_front', measurement_mm: '3', severity: 'amber' }), 'measured green chosen amber')

    assert.equal((await damageRow(green)).severity, 'green')
    assert.equal((await damageRow(green)).status, 'accepted')
    assert.equal((await damageRow(green)).repair_due_on, null)
    assert.equal((await damageRow(measuredWorse)).severity, 'amber')
    assert.equal((await damageRow(chosenWorse)).severity, 'amber')
    await fails(report(rackB, { measurement_kind: 'upright_front' }), /measurement in mm/, 'measurement without mm')
    await fails(report(rackB, { measurement_kind: 'beam_loaded', measurement_mm: '10' }), /beam span/, 'beam without span')
    await fails(report(rackB, {}), /Grade the damage/, 'no grade')
    await fails(report(rackB, { severity: 'red', description: ' ' }), /Describe the damage/, 'no description')
    await fails(report(rackB, { severity: 'red' }, { actor: null }), /Give your name/, 'anonymous report without a name')
    await fails(report(rackB, { severity: 'red' }, { via: 'inspection' }), /Unknown report source/, 'bad source')
    await fails(report(rackB, { severity: 'red', photo_paths: [`${OTHER_ORG}/racks/x/y`] }), /doesn't belong to this company/, 'photo path outside the company')
    console.log('ok - grades and the "only worse" rule; report refusals; photos inside the company')

    // -----------------------------------------------------------------------
    // Rack status from damage, offload before repair, amber repair date
    // -----------------------------------------------------------------------
    assert.equal((await rack(rackB)).status, 'restricted')
    assert.equal((await damageRow(measuredWorse)).repair_due_on, addDays(today, amberDays))
    const red = await ok(report(rackB, { severity: 'red', bay: '3', level: '1' }), 'red damage')
    const redRow = await damageRow(red)

    assert.equal((await rack(rackB)).status, 'out_of_service')
    assert.equal(redRow.repair_due_on, today)
    assert.equal((await standing(rackB)).red_not_offloaded, 1)
    await fails(rpc('forge_warehouse_damage_repair', { ...actor, p_damage_id: red, p_note: 'Replaced' }), /offloaded before it is repaired/, 'repair before offload')
    await fails(rpc('forge_warehouse_damage_offload', { ...actor, p_damage_id: green, p_note: null }), /Only open amber or red/, 'offload green')
    await ok(rpc('forge_warehouse_damage_offload', { ...actor, p_damage_id: red, p_note: 'Bays 3 taped off' }), 'offload')
    await ok(rpc('forge_warehouse_damage_offload', { ...actor, p_damage_id: red, p_note: 'again' }), 'offload twice is a no-op')
    assert.equal((await damageRow(red)).offload_note, 'Bays 3 taped off')
    await fails(rpc('forge_warehouse_damage_repair', { ...actor, p_damage_id: red, p_note: ' ' }), /Say what was replaced/, 'repair without note')
    assert.equal(await ok(rpc('forge_warehouse_damage_repair', { ...actor, p_damage_id: red, p_note: 'Upright replaced' }), 'repair red'), 'restricted')
    await fails(rpc('forge_warehouse_damage_repair', { ...actor, p_damage_id: red, p_note: 'again' }), /already closed/, 'repair twice')
    await ok(rpc('forge_warehouse_damage_repair', { ...actor, p_damage_id: measuredWorse, p_note: 'Replaced' }), 'repair amber 1')
    assert.equal(await ok(rpc('forge_warehouse_damage_repair', { ...actor, p_damage_id: chosenWorse, p_note: 'Replaced' }), 'repair amber 2'), 'in_service')
    assert.equal((await rack(rackB)).status, 'in_service')
    const late = await ok(report(rackA, { severity: 'amber' }), 'amber on A')

    psql(`begin; set local session_replication_role = replica; update public.forge_warehouse_rack_damage set repair_due_on = '${addDays(today, -1)}' where id = '${late}'; commit;`)
    assert.equal((await standing(rackA)).amber_overdue, 1)
    assert.ok((await standing(rackA)).problems.some(p => /past the repair date/.test(p)))
    console.log('ok - rack status from damage, red offloaded before repair, amber repair date')

    // -----------------------------------------------------------------------
    // Inspections
    // -----------------------------------------------------------------------
    await fails(inspect(rackA, { kind: 'internal', checklist: { ...ALL_YES, plumb: 'no' } }), /checklist item failed/, 'failed item without damage')
    await fails(inspect(rackA, { kind: 'expert', checklist: ALL_YES }), /Name the rack expert/, 'expert without a name')
    await fails(inspect(rackA, { kind: 'internal', inspected_on: addDays(today, 1), checklist: ALL_YES }), /future/, 'future inspection')
    await fails(inspect(rackA, { kind: 'monthly', checklist: ALL_YES }), /internal or expert/, 'unknown kind')
    const inspection = await ok(
      inspect(rackA, { kind: 'internal', checklist: { ...ALL_YES, plumb: 'no' } }, [{ component: 'upright', bay: '2', measurement_kind: 'upright_front', measurement_mm: '12', description: 'Hit by a truck' }]),
      'internal with red'
    )

    assert.equal((await rack(rackA)).status, 'out_of_service')
    assert.equal((await rack(rackA)).last_internal_on, today)
    const found = await ok(rest('forge_warehouse_rack_damage', `inspection_id=eq.${inspection}&select=severity,reported_via`), 'found')

    assert.deepEqual(found, [{ severity: 'red', reported_via: 'inspection' }])
    assert.equal((await ok(rest('forge_warehouse_rack_inspections', `id=eq.${inspection}&select=result`), 'insp'))[0].result, 'damage_found')
    await ok(inspect(rackB, { kind: 'expert', inspector_name: 'R. Expert', inspected_on: addDays(today, -2), checklist: ALL_YES }), 'expert')
    const bAfter = await rack(rackB)

    assert.equal(bAfter.last_expert_on, addDays(today, -2))
    assert.equal(bAfter.last_internal_on, addDays(today, -2), 'an expert inspection also counts as internal')
    console.log('ok - inspections: failed items need damage, expert needs a name and counts as internal')

    // -----------------------------------------------------------------------
    // Docks and dock checks
    // -----------------------------------------------------------------------
    await fails(dockSave({ door_number: 'D0', plate_capacity_lb: '' }), /rated capacity/, 'leveler without rating')
    const dock = await ok(dockSave({ door_number: 'D1' }), 'dock')
    const dockOut = await ok(dockSave({ door_number: 'D2', status: 'out_of_service' }), 'dock out of service')

    await fails(dockCheck(dockOut, { answers: DOCK_YES }), /out of service/, 'check at an out-of-service dock')
    await fails(dockCheck(dock, { answers: { ...DOCK_YES, lights: undefined } }), /Answer every check/, 'unanswered item')
    await fails(dockCheck(dock, { answers: DOCK_YES, tractor_attached: false }), /Answer every check/, 'uncoupled trailer without the jack answer')
    await fails(dockCheck(dock, { answers: DOCK_YES, trailer_number: ' ' }), /trailer number/, 'no trailer number')
    await fails(dockCheck(dock, { answers: DOCK_YES, operation: 'x' }), /loading or unloading/, 'bad operation')
    const safe = await ok(dockCheck(dock, { answers: DOCK_YES }), 'safe check')
    const unsafe = await ok(dockCheck(dock, { answers: { ...DOCK_YES, restraint: 'no', trailer_jack: 'no' }, tractor_attached: false, heaviest_load_lb: '25000', trailer_number: 'TR-2' }), 'unsafe check')
    const checks = await ok(rest('forge_warehouse_dock_checks', `id=in.(${safe},${unsafe})&select=id,check_number,result,problems`), 'checks')
    const unsafeRow = checks.find(row => row.id === unsafe)

    assert.equal(checks.find(row => row.id === safe).result, 'safe')
    assert.match(checks[0].check_number, /^DC-\d{4}-\d{5}$/)
    assert.equal(unsafeRow.result, 'unsafe')
    assert.deepEqual(unsafeRow.problems, [
      "The vehicle restraint isn't engaged.",
      'An uncoupled trailer has no jack or stand under its nose.',
      'The truck and load (25000 lb) exceed the dock plate rating (20000 lb).'
    ])
    await ok(rpc('forge_warehouse_dock_release', { ...actor, p_check_id: unsafe }), 'release')
    const released = (await ok(rest('forge_warehouse_dock_checks', `id=eq.${unsafe}&select=released_at,released_by`), 'released'))[0]

    assert.ok(released.released_at)
    assert.equal(released.released_by, ADMIN)
    await ok(rpc('forge_warehouse_dock_release', { ...actor, p_check_id: unsafe }), 'release twice is a no-op')
    assert.equal((await ok(rest('forge_warehouse_dock_checks', `id=eq.${unsafe}&select=released_at`), 'again'))[0].released_at, released.released_at)
    console.log('ok - docks: dock check results, refusals (out of service, unanswered), release')

    // -----------------------------------------------------------------------
    // Corrective actions linked once; templates seeded once
    // -----------------------------------------------------------------------
    const capa1 = capa(ORG, `${TAG} rack`)
    const capa2 = capa(ORG, `${TAG} rack 2`)
    const capaDock = capa(ORG, `${TAG} dock`)
    const otherCapa = capa(OTHER_ORG, `${TAG} other`)
    const [redOnA] = await ok(rest('forge_warehouse_rack_damage', `inspection_id=eq.${inspection}&select=id`), 'red on A')

    await ok(rpc('forge_warehouse_link_capa', { ...actor, p_kind: 'damage', p_subject_id: redOnA.id, p_capa_id: capa1 }), 'link damage')
    await fails(rpc('forge_warehouse_link_capa', { ...actor, p_kind: 'damage', p_subject_id: redOnA.id, p_capa_id: capa2 }), /already linked/, 'link twice')
    await fails(rpc('forge_warehouse_link_capa', { ...actor, p_kind: 'damage', p_subject_id: green, p_capa_id: capa2 }), /doesn't need one/, 'link green')
    await fails(rpc('forge_warehouse_link_capa', { ...actor, p_kind: 'dock_check', p_subject_id: safe, p_capa_id: capaDock }), /doesn't need one/, 'link a safe check')
    await fails(rpc('forge_warehouse_link_capa', { ...actor, p_kind: 'damage', p_subject_id: late, p_capa_id: otherCapa }), /Corrective action not found/, 'link another company CAPA')
    await ok(rpc('forge_warehouse_link_capa', { ...actor, p_kind: 'dock_check', p_subject_id: unsafe, p_capa_id: capaDock }), 'link dock check')
    assert.equal((await damageRow(redOnA.id)).capa_id, capa1)
    const seeded = psql(
      `begin; select public.forge_warehouse_ensure_templates('${OTHER_ORG}', null); select public.forge_warehouse_ensure_templates('${OTHER_ORG}', null);
       select count(*) from public.forge_inspection_templates where organization_id = '${OTHER_ORG}' and template_key in ('warehouse_housekeeping','warehouse_traffic'); rollback;`
    )
      .trim()
      .split(/\s+/)
    const existing = Number(psql(`select count(*) from public.forge_inspection_templates where organization_id = '${OTHER_ORG}' and template_key like 'warehouse_%';`).trim())

    assert.equal(Number(seeded[0]), 2 - existing, 'first run adds the missing templates')
    assert.equal(Number(seeded[1]), 0, 'second run adds nothing')
    assert.equal(Number(seeded[2]), 2)
    console.log('ok - corrective actions linked once, walkthrough templates seeded once')

    // -----------------------------------------------------------------------
    // Guards
    // -----------------------------------------------------------------------
    await fails(rest('forge_warehouse_racks', `id=eq.${rackA}`, { method: 'PATCH', body: { status: 'in_service' } }), /Warehouse Safety workflow/, 'direct rack edit')
    await fails(rest('forge_warehouse_rack_damage', `id=eq.${late}`, { method: 'PATCH', body: { status: 'repaired' } }), /Warehouse Safety workflow/, 'direct damage edit')
    await fails(rest('forge_warehouse_zones', '', { method: 'POST', body: { organization_id: ORG, location_id: LOCATION, name: `${TAG} direct` } }), /Warehouse Safety workflow/, 'direct zone insert')
    assert.match(asPostgres(`update public.forge_warehouse_racks set status = 'in_service' where id = '${rackA}'`, false), /Warehouse Safety workflow/, 'real rack outside the workflow')
    assert.match(asPostgres(`update public.forge_warehouse_dock_checks set released_at = null where id = '${unsafe}'`, false), /Warehouse Safety workflow/, 'real dock check outside the workflow')
    assert.match(asPostgres(`update public.forge_warehouse_rack_damage set severity = 'green' where id = '${late}'`, true), /Recorded damage can't be changed/)
    assert.match(asPostgres(`update public.forge_warehouse_rack_damage set description = 'x' where id = '${late}'`, true), /Recorded damage can't be changed/)
    assert.match(asPostgres(`update public.forge_warehouse_rack_damage set status = 'open' where id = '${red}'`, true), /Closed damage stays closed/)
    assert.equal(asPostgres(`update public.forge_warehouse_rack_damage set offload_note = 'ok' where id = '${late}'`, true), 'ok', 'follow-up fields may change')
    assert.match(asPostgres(`delete from public.forge_warehouse_rack_damage where id = '${late}'`, true), /records are kept/)
    assert.match(asPostgres(`update public.forge_warehouse_rack_inspections set notes = 'x' where id = '${inspection}'`, true), /can't be changed/)
    assert.match(asPostgres(`delete from public.forge_warehouse_rack_inspections where id = '${inspection}'`, true), /records are kept/)
    assert.match(asPostgres(`update public.forge_warehouse_activity set message = 'x' where rack_id = '${rackA}'`, true), /can't be changed/)
    assert.match(asPostgres(`delete from public.forge_warehouse_activity where rack_id = '${rackA}'`, true), /records are kept/)
    assert.match(asPostgres(`update public.forge_warehouse_dock_checks set answers = '{}'::jsonb where id = '${safe}'`, true), /dock check can't be changed/)
    assert.match(asPostgres(`update public.forge_warehouse_dock_checks set result = 'safe' where id = '${unsafe}'`, true), /dock check can't be changed/)
    assert.match(asPostgres(`insert into public.forge_warehouse_racks (organization_id, rack_number, location_id, label) values ('${OTHER_ORG}', 'RK-9999', '${LOCATION}', 'x')`, true), /same company/)
    assert.match(asPostgres(`insert into public.forge_warehouse_rack_damage (organization_id, rack_id, component, severity, description, reported_on) values ('${OTHER_ORG}', '${rackA}', 'beam', 'red', 'x', current_date)`, true), /same company/)
    assert.match(asPostgres(`update public.forge_warehouse_dock_checks set capa_id = '${otherCapa}' where id = '${safe}'`, true), /same company/)
    console.log('ok - guards: workflow only, recorded damage fixed, inspections and activity append-only, dock check answers fixed, one company')

    // -----------------------------------------------------------------------
    // No direct access for anon or signed-in users
    // -----------------------------------------------------------------------
    const tables = ['forge_warehouse_settings', 'forge_warehouse_zones', 'forge_warehouse_racks', 'forge_warehouse_rack_inspections', 'forge_warehouse_rack_damage', 'forge_warehouse_docks', 'forge_warehouse_dock_checks', 'forge_warehouse_activity', 'forge_warehouse_notice_log']

    for (const table of tables) {
      const asUser = await rest(table, 'select=id&limit=1', { token: user.access_token })
      const asAnon = await rest(table, 'select=id&limit=1', { token: ANON_KEY })

      assert.ok(asUser.status >= 400 || (Array.isArray(asUser.data) && asUser.data.length === 0), table + ' is closed to signed-in users')
      assert.ok(asAnon.status >= 400 || (Array.isArray(asAnon.data) && asAnon.data.length === 0), table + ' is closed to anon')
    }
    await fails(rpc('forge_warehouse_report_damage', { ...actor, p_actor_user_id: USER, p_rack_id: rackA, p_via: 'report', p_item: { severity: 'red', description: 'x' } }, { token: user.access_token }), /permission denied|not find/, 'rpc as user')
    await fails(rpc('forge_warehouse_rack_standing', { p_organization_id: ORG, p_rack_id: null }, { token: ANON_KEY }), /permission denied|not find/, 'rpc as anon')
    console.log('ok - no direct access for anon or signed-in users')

    // -----------------------------------------------------------------------
    // Permissions, grants, menu, bucket
    // -----------------------------------------------------------------------
    const permissions = await ok(rest('forge_permission_registry', 'feature_key=eq.warehouse_safety&select=id,permission_key'), 'permissions')

    assert.deepEqual(permissions.map(row => row.permission_key).sort(), ['warehouse.inspect', 'warehouse.manage', 'warehouse.report', 'warehouse.view'])
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(rest('forge_tenant_role_permissions', `select=role_id,permission_id,scope&permission_id=in.(${permissions.map(row => row.id).join(',')})`), 'grants')
    const grantsFor = roleKey => {
      const role = roles.find(row => row.role_key === roleKey)

      return Object.fromEntries((role ? grants.filter(row => row.role_id === role.id) : []).map(row => [permissions.find(p => p.id === row.permission_id).permission_key, row.scope]))
    }

    assert.deepEqual(grantsFor('read-only'), { 'warehouse.view': 'organization' })
    assert.deepEqual(grantsFor('employee'), { 'warehouse.view': 'location', 'warehouse.report': 'location' })
    assert.deepEqual(grantsFor('supervisor'), { 'warehouse.view': 'location', 'warehouse.report': 'location', 'warehouse.inspect': 'location' })
    assert.deepEqual(grantsFor('location-administrator'), { 'warehouse.view': 'location', 'warehouse.report': 'location', 'warehouse.inspect': 'location', 'warehouse.manage': 'location' })
    assert.equal(grantsFor('company-administrator')['warehouse.manage'], 'organization')
        const menu = await ok(rest('forge_experience_elements', 'element_key=eq.nav.warehouse&select=route,category'), 'menu')

    assert.deepEqual(menu, [{ route: '/warehouse', category: 'Compliance Programs' }])
    assert.equal(psql(`select public from storage.buckets where id = 'forge-warehouse';`).trim(), 'f')
    console.log('ok - permissions, grants, menu and photo bucket')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s24_racks on commit drop as select id from public.forge_warehouse_racks where organization_id = '${ORG}' and label like '${TAG}%';
       create temp table s24_docks on commit drop as select id from public.forge_warehouse_docks where organization_id = '${ORG}' and door_number like '${TAG}%';
       create temp table s24_zones on commit drop as select id from public.forge_warehouse_zones where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s24_damage on commit drop as select id from public.forge_warehouse_rack_damage where rack_id in (select id from s24_racks);
       create temp table s24_checks on commit drop as select id from public.forge_warehouse_dock_checks where dock_id in (select id from s24_docks);
       delete from public.forge_warehouse_activity where rack_id in (select id from s24_racks) or subject_id in (select id from s24_racks union all select id from s24_docks union all select id from s24_zones union all select id from s24_damage union all select id from s24_checks);
       delete from public.forge_warehouse_notice_log where subject_id in (select id from s24_racks union all select id from s24_damage union all select id from s24_checks);
       delete from public.forge_warehouse_rack_damage where id in (select id from s24_damage);
       delete from public.forge_warehouse_rack_inspections where rack_id in (select id from s24_racks);
       delete from public.forge_warehouse_dock_checks where id in (select id from s24_checks);
       delete from public.forge_record_links where source_resource_type = 'warehouse_rack' and source_resource_id in (select id from s24_racks);
       delete from public.forge_warehouse_racks where id in (select id from s24_racks);
       delete from public.forge_warehouse_docks where id in (select id from s24_docks);
       delete from public.forge_warehouse_zones where id in (select id from s24_zones);
       delete from public.forge_corrective_actions where organization_id in ('${ORG}', '${OTHER_ORG}') and action_number like '${TAG}%';
       commit;`
    )
  }

  console.log('\nport-s24 warehouse safety database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
