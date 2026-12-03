/**
 * Port slice 20 (cranes & rigging): database contract checks.
 * Cranes as assets with a profile; shift and periodic inspections (every item once, groups, N/A, notes, third-party
 * periodic, periodic date kept by inspections only); critical defects take the crane out of service and keep it there
 * until closed; rigging register (tags, status and inspection date only through the workflow, a fail removes from service,
 * return only after repair, destroy); crew qualifications (certification for mobile / tower operators, 5-year limit,
 * employer evaluation, employer expiry, self, suspend / reinstate / revoke, role and crane type); lift plans (draft save,
 * gross load, % of capacity, critical triggers, rigging capacity by hitch and angle, crew, crane and rigging status,
 * submit / approve / return / complete / cancel, critical lifts not self-approved, shift inspection before completion);
 * guards, one company for every link, no direct access for signed-in users, permissions, grants and menu.
 * Run: node apps/web/tests/port-s20-cranes-db.cjs   (needs Docker for the local database)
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
const USER_PERSONNEL = '20000000-0000-4000-8000-000000000600'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S20 ${RUN}`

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

const insert = (table, body, label) => ok(rest(table, '', { method: 'POST', body }), label).then(rows => rows[0])
const patch = (table, query, body) => rest(table, query, { method: 'PATCH', body })

/** Run SQL as supabase_admin (only it may switch triggers off) in the local database (test setup and clean-up only). */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10)
const dbToday = () => psql(`select public.forge_crane_today('${ORG}');`).trim()

const createCrane = (org, data, actor = ADMIN) => ok(rpc('forge_crane_create', { p_organization_id: org, p_actor_user_id: actor, p_data: data }), 'create crane ' + (data.name || data.asset_id))

async function itemsFor(kind, group) {
  const rows = await ok(rest('forge_crane_inspection_items', `or=(organization_id.is.null,organization_id.eq.${ORG})&archived_at=is.null&kind=eq.${kind}&select=id,label,crane_groups,critical,allow_na,organization_id`), 'items')

  return rows.filter(row => !row.crane_groups || row.crane_groups.includes(group))
}

/** Answers for every item: all OK, with overrides by label fragment. */
const answersFor = (items, overrides = {}) =>
  items.map(item => {
    const key = Object.keys(overrides).find(fragment => item.label.includes(fragment))

    return key ? { item_id: item.id, ...overrides[key] } : { item_id: item.id, answer: 'ok' }
  })

const inspect = (craneId, kind, inspectorId, answers, extra = {}) =>
  rpc('forge_crane_record_inspection', {
    p_organization_id: ORG,
    p_crane_id: craneId,
    p_kind: kind,
    p_actor_user_id: ADMIN,
    p_inspector_personnel_id: inspectorId,
    p_inspector_name: null,
    p_inspected_on: null,
    p_answers: answers,
    p_notes: null,
    p_inspector_company: null,
    p_certificate_number: null,
    p_source: 'app',
    p_qr_code_id: null,
    ...extra
  })

const qualify = (personnelId, role, extra = {}) =>
  rpc('forge_crane_qualify', {
    p_organization_id: ORG,
    p_actor_user_id: ADMIN,
    p_personnel_id: personnelId,
    p_role: role,
    p_crane_types: role === 'operator' ? ['overhead_bridge'] : null,
    p_basis: 'employer',
    p_certifying_body: null,
    p_certificate_number: null,
    p_issued_on: null,
    p_expires_on: null,
    p_evaluated_on: isoDay(-5),
    p_evaluator_name: 'Eval Uator',
    p_evaluator_personnel_id: null,
    p_notes: null,
    p_restrictions: null,
    ...extra
  })

const problem = (personnelId, role, craneType = null) =>
  ok(rpc('forge_crane_qualification_problem', { p_organization_id: ORG, p_personnel_id: personnelId, p_role: role, p_crane_type: craneType, p_on: null }), 'qualification problem')

const inspectRigging = (itemId, result, extra = {}) =>
  rpc('forge_rigging_record_inspection', {
    p_organization_id: ORG,
    p_rigging_item_id: itemId,
    p_actor_user_id: ADMIN,
    p_inspector_personnel_id: null,
    p_inspector_name: 'Rig Inspector',
    p_inspected_on: null,
    p_result: result,
    p_findings: [],
    p_notes: null,
    p_return_to_service: false,
    ...extra
  })

const savePlan = (planId, data, rigging, actor = ADMIN) =>
  rpc('forge_lift_plan_save', { p_organization_id: ORG, p_actor_user_id: actor, p_lift_plan_id: planId, p_data: data, p_rigging: rigging })

const transition = (planId, action, note = null, actor = ADMIN) =>
  rpc('forge_lift_plan_transition', { p_organization_id: ORG, p_lift_plan_id: planId, p_actor_user_id: actor, p_action: action, p_note: note })

const evaluate = planId => ok(rpc('forge_lift_plan_evaluate', { p_organization_id: ORG, p_lift_plan_id: planId }), 'evaluate')

const assetOf = async craneId => (await ok(rest('forge_cranes', `id=eq.${craneId}&select=asset_id,periodic_inspected_on,forge_assets(status)`), 'crane'))[0]

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const incident = (await ok(rest('forge_incidents', `organization_id=eq.${ORG}&select=id&limit=1`), 'incident'))[0]
  const today = dbToday()
  // The test needs default settings; keep any the company has and put them back at the end.
  const savedSettings = psql(`select row_to_json(s) from public.forge_crane_settings s where organization_id = '${ORG}';`).trim()

  psql(`delete from public.forge_crane_settings where organization_id = '${ORG}';`)

  const person = async first =>
    insert('forge_personnel', { organization_id: ORG, first_name: first, last_name: TAG, employment_status: 'active', location_id: LOCATION }, 'personnel ' + first)

  const [opA, rigger, signal, director, evaluator, opM] = [await person('Ana'), await person('Rigo'), await person('Sig'), await person('Dee'), await person('Eve'), await person('Mo')]

  try {
    // -----------------------------------------------------------------------
    // Cranes
    // -----------------------------------------------------------------------
    const bridgeId = await createCrane(ORG, { name: `${TAG} Bay 1 bridge`, location_id: LOCATION, crane_type: 'overhead_bridge', rated_capacity_lb: 20000, span_ft: 60, periodic_inspected_on: isoDay(-100) })
    const bridge = (await ok(rest('forge_cranes', `id=eq.${bridgeId}&select=*,forge_assets(asset_type,status,location_id,criticality)`), 'crane'))[0]

    assert.equal(bridge.forge_assets.asset_type, 'crane')
    assert.equal(bridge.forge_assets.status, 'active')
    assert.equal(bridge.forge_assets.criticality, 'critical')
    await fails(rpc('forge_crane_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { name: '', location_id: LOCATION, crane_type: 'jib', rated_capacity_lb: 1000 } }), /name or unit number/, 'no name')
    await fails(rpc('forge_crane_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { name: `${TAG} x`, location_id: OTHER_LOCATION, crane_type: 'jib', rated_capacity_lb: 1000 } }), /location/, 'other company location')
    await fails(rpc('forge_crane_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { name: `${TAG} x`, location_id: LOCATION, crane_type: 'jib', rated_capacity_lb: 1000, periodic_inspected_on: isoDay(2) } }), /future/, 'future inspection date')
    await fails(rpc('forge_crane_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { name: `${TAG} x`, location_id: LOCATION, crane_type: 'skyhook', rated_capacity_lb: 1000 } }), /check constraint|crane_type/, 'bad type')

    const equipment = await insert('forge_assets', { organization_id: ORG, asset_number: `${TAG}-EQ`, asset_type: 'equipment', name: `${TAG} Yard crane`, location_id: LOCATION, status: 'active' }, 'asset')
    const mobileId = await createCrane(ORG, { asset_id: equipment.id, crane_type: 'rough_terrain', rated_capacity_lb: 60000, max_radius_ft: 100, boom_length_ft: 110 })

    await fails(rpc('forge_crane_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { asset_id: equipment.id, crane_type: 'crawler', rated_capacity_lb: 1000 } }), /already a crane/, 'twice')
    await fails(patch('forge_cranes', `id=eq.${mobileId}`, { asset_id: bridge.asset_id }), /can't move/, 'profile moves asset')
    await fails(patch('forge_cranes', `id=eq.${bridgeId}`, { periodic_inspected_on: today }), /Record a periodic inspection/, 'periodic date edited directly')
    await ok(patch('forge_cranes', `id=eq.${bridgeId}`, { span_ft: 62, notes: 'Bay 1' }), 'descriptive edit')
    await fails(rest('forge_cranes', `id=eq.${bridgeId}`, { method: 'DELETE' }), /Retire/, 'delete crane')
    console.log('ok - cranes: new, from existing equipment, checks, periodic date kept by inspections')

    // -----------------------------------------------------------------------
    // Inspections and defects
    // -----------------------------------------------------------------------
    const overheadShift = await itemsFor('frequent', 'overhead')
    const mobileShift = await itemsFor('frequent', 'mobile')
    const allOk = answersFor(overheadShift, { 'Hook safety latch': { answer: 'ok' } })

    assert.ok(overheadShift.some(item => item.label.startsWith('Pendant')), 'pendant item applies to overhead cranes')
    assert.ok(!overheadShift.some(item => item.label.startsWith('Outriggers')), 'outrigger item does not')
    assert.ok(mobileShift.some(item => item.label.startsWith('Load moment indicator')), 'RCL item applies to mobile cranes')

    await fails(inspect(bridgeId, 'frequent', null, allOk), /Name the person/, 'shift inspection without a person')
    await fails(inspect(bridgeId, 'frequent', opA.id, allOk.slice(1)), /Answer every item/, 'missing item')
    await fails(inspect(bridgeId, 'frequent', opA.id, [...allOk, allOk[0]]), /more than once/, 'duplicate')
    await fails(inspect(bridgeId, 'frequent', opA.id, answersFor(overheadShift, { 'Upper limit switch': { answer: 'na' } })), /can't be marked N\/A/, 'N/A not allowed')
    await fails(inspect(bridgeId, 'frequent', opA.id, answersFor(overheadShift, { 'Upper limit switch': { answer: 'defect' } })), /Describe the defect/, 'defect without note')
    await fails(inspect(bridgeId, 'frequent', opA.id, answersFor(mobileShift)), /checklist changed|missing/, 'mobile checklist on an overhead crane')
    await fails(inspect(bridgeId, 'annual', opA.id, allOk), /frequent or periodic/, 'bad kind')

    const pass = await ok(inspect(bridgeId, 'frequent', opA.id, answersFor(overheadShift, { 'Load chain': { answer: 'na', note: 'Wire rope hoist' } })), 'shift pass')

    assert.equal(pass.result, 'pass')
    const minor = await ok(inspect(bridgeId, 'frequent', opA.id, answersFor(overheadShift, { 'Warning horn': { answer: 'defect', note: 'Horn weak' } })), 'minor defect')

    assert.equal(minor.result, 'fail')
    assert.equal(minor.out_of_service, false)
    assert.equal((await assetOf(bridgeId)).forge_assets.status, 'active')

    const major = await ok(inspect(bridgeId, 'frequent', opA.id, answersFor(overheadShift, { 'Upper limit switch': { answer: 'defect', note: 'Does not trip' } })), 'critical defect')

    assert.equal(major.out_of_service, true)
    assert.equal((await assetOf(bridgeId)).forge_assets.status, 'out_of_service')
    const history = await ok(rest('forge_asset_status_history', `asset_id=eq.${bridge.asset_id}&select=source,reason,related_record_id&order=changed_at.desc&limit=1`), 'history')

    assert.equal(history[0].source, 'crane_inspection')
    assert.equal(history[0].related_record_id, major.inspection_id)
    assert.match(history[0].reason, /Shift inspection failed: Upper limit switch/)
    await fails(inspect(bridgeId, 'frequent', opA.id, allOk), /out of service/, 'shift inspection while out of service')
    await fails(rpc('forge_crane_return_to_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_notes: null }), /open critical defect/, 'return with open defect')
    await fails(patch('forge_assets', `id=eq.${bridge.asset_id}`, { status: 'active' }), /open critical defect/, 'asset edit with open defect')

    // Periodic: third-party report entered afterwards, allowed while out of service; updates the periodic date.
    const overheadPeriodic = await itemsFor('periodic', 'overhead')

    await fails(inspect(bridgeId, 'periodic', null, answersFor(overheadPeriodic)), /Name the inspector/, 'periodic without inspector')
    await fails(inspect(bridgeId, 'periodic', null, answersFor(overheadPeriodic), { p_inspector_name: 'Acme Crane', p_inspected_on: isoDay(-120) }), /90 days/, 'periodic too old')
    await fails(inspect(bridgeId, 'periodic', null, answersFor(overheadPeriodic), { p_inspector_name: 'Acme Crane', p_inspected_on: isoDay(3) }), /future/, 'periodic in the future')
    const periodicOn = isoDay(-2)

    await ok(inspect(bridgeId, 'periodic', null, answersFor(overheadPeriodic), { p_inspector_name: 'Acme Crane Inspections', p_inspector_company: 'Acme', p_certificate_number: 'AC-77', p_inspected_on: periodicOn }), 'periodic')
    assert.equal((await assetOf(bridgeId)).periodic_inspected_on, periodicOn)

    const defects = await ok(rest('forge_crane_defects', `crane_id=eq.${bridgeId}&status=eq.open&select=id,item_label,critical&order=reported_at`), 'defects')

    assert.equal(defects.length, 2)
    const resolve = (defect, status, note, record = false) => rpc('forge_crane_resolve_defect', { p_organization_id: ORG, p_defect_id: defect.id, p_actor_user_id: ADMIN, p_status: status, p_note: note, p_record_repair: record })

    await fails(resolve(defects[1], 'repaired', ''), /what was repaired/, 'repair without note')
    await ok(resolve(defects[1], 'repaired', 'Replaced limit switch', true), 'repair limit switch')
    await ok(rpc('forge_crane_return_to_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_notes: 'Tested' }), 'return')
    assert.equal((await assetOf(bridgeId)).forge_assets.status, 'active')
    await fails(rpc('forge_crane_return_to_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_notes: null }), /not out of service/, 'return twice')
    await ok(rpc('forge_crane_take_out_of_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_reason: 'Runway work' }), 'manual out of service')
    await fails(rpc('forge_crane_take_out_of_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_reason: 'again' }), /Only a crane in service/, 'out twice')
    await ok(rpc('forge_crane_return_to_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_notes: null }), 'back')
    const reported = await ok(rpc('forge_crane_report_defect', { p_organization_id: ORG, p_crane_id: mobileId, p_actor_user_id: ADMIN, p_actor_personnel_id: null, p_actor_name: 'Admin', p_label: 'Outrigger', p_description: 'Jack drifts', p_critical: true }), 'report')

    assert.equal((await assetOf(mobileId)).forge_assets.status, 'out_of_service')
    await ok(resolve({ id: reported }, 'repaired', 'Holding valve replaced'), 'repair outrigger')
    await ok(rpc('forge_crane_return_to_service', { p_organization_id: ORG, p_crane_id: mobileId, p_actor_user_id: ADMIN, p_notes: null }), 'mobile back')
    const maintenance = await ok(rest('forge_asset_maintenance', `asset_id=eq.${bridge.asset_id}&select=maintenance_type,description`), 'maintenance')

    assert.equal(maintenance.length, 1)
    assert.match(maintenance[0].description, /Crane defect: Upper limit switch/)
    console.log('ok - inspections: shift and periodic, groups, answers, minor vs critical, out of service until closed, third-party periodic')

    // -----------------------------------------------------------------------
    // Rigging
    // -----------------------------------------------------------------------
    const rig = (tag, type, wll, extra = {}) =>
      insert('forge_rigging_items', { organization_id: ORG, location_id: LOCATION, tag_number: `${TAG}-${tag}`, item_type: type, category: 'sling', wll_lb: wll, last_inspected_on: isoDay(-30), ...extra }, 'rigging ' + tag)

    const slingA = await rig('WR1', 'wire_rope_sling', 4000)
    const slingB = await rig('WR2', 'wire_rope_sling', 4000)
    const shackle = await rig('SH1', 'shackle', 6500)
    const beam = await rig('SB1', 'spreader_beam', 10000)
    const oldSling = await rig('WEB9', 'web_sling', 3000, { last_inspected_on: isoDay(-400) })

    assert.equal(shackle.category, 'hardware', 'category is set from the type')
    assert.equal(beam.category, 'below_hook')
    await fails(rest('forge_rigging_items', '', { method: 'POST', body: { organization_id: ORG, tag_number: `${TAG}-wr1`, item_type: 'shackle', category: 'hardware', wll_lb: 1 } }), /duplicate|unique/, 'tag unique, any case')
    await fails(rest('forge_rigging_items', '', { method: 'POST', body: { organization_id: ORG, tag_number: `${TAG}-X`, item_type: 'shackle', category: 'hardware', wll_lb: 1, status: 'removed' } }), /start in service/, 'insert removed')
    await fails(patch('forge_rigging_items', `id=eq.${slingA.id}`, { status: 'removed' }), /inspection or the remove/, 'status edited directly')
    await fails(patch('forge_rigging_items', `id=eq.${slingA.id}`, { last_inspected_on: today }), /inspection or the remove/, 'inspection date edited directly')
    await ok(patch('forge_rigging_items', `id=eq.${slingA.id}`, { description: '1/2" x 10 ft EIPS', length_ft: 10 }), 'descriptive edit')
    await fails(rest('forge_rigging_items', `id=eq.${slingA.id}`, { method: 'DELETE' }), /can't be deleted/, 'delete rigging')

    await fails(inspectRigging(slingB.id, 'fail'), /Say what failed/, 'fail without findings')
    await fails(inspectRigging(slingB.id, 'pass', { p_findings: ['kinking'] }), /removal findings fails/, 'pass with findings')
    await ok(inspectRigging(slingB.id, 'pass'), 'rigging pass')
    assert.equal((await ok(rest('forge_rigging_items', `id=eq.${slingB.id}&select=last_inspected_on,status`), 'b'))[0].last_inspected_on, today)
    await ok(inspectRigging(oldSling.id, 'fail', { p_findings: ['cuts', 'red_core'], p_notes: 'Cut at the eye' }), 'rigging fail')
    let old = (await ok(rest('forge_rigging_items', `id=eq.${oldSling.id}&select=status,status_reason,last_inspected_on`), 'old'))[0]

    assert.equal(old.status, 'removed')
    assert.match(old.status_reason, /cuts, red_core; Cut at the eye/)
    assert.equal(old.last_inspected_on, isoDay(-400), 'a failed inspection does not renew the date')
    await fails(inspectRigging(oldSling.id, 'pass'), /return to service/, 'pass a removed item without returning it')
    await fails(inspectRigging(oldSling.id, 'pass', { p_return_to_service: true }), /repaired and tested/, 'return without a note')
    await ok(inspectRigging(oldSling.id, 'pass', { p_return_to_service: true, p_notes: 'Re-sewn and proof tested by manufacturer' }), 'return after repair')
    old = (await ok(rest('forge_rigging_items', `id=eq.${oldSling.id}&select=status,last_inspected_on`), 'old'))[0]
    assert.equal(old.status, 'in_service')
    await ok(rpc('forge_rigging_set_status', { p_organization_id: ORG, p_rigging_item_id: oldSling.id, p_actor_user_id: ADMIN, p_action: 'remove', p_reason: 'Spare' }), 'remove')
    await fails(rpc('forge_rigging_set_status', { p_organization_id: ORG, p_rigging_item_id: oldSling.id, p_actor_user_id: ADMIN, p_action: 'remove', p_reason: 'again' }), /Only an item in service/, 'remove twice')
    await ok(rpc('forge_rigging_set_status', { p_organization_id: ORG, p_rigging_item_id: oldSling.id, p_actor_user_id: ADMIN, p_action: 'destroy', p_reason: 'Cut up' }), 'destroy')
    await fails(inspectRigging(oldSling.id, 'pass'), /destroyed/, 'inspect destroyed')
    await fails(patch('forge_rigging_items', `id=eq.${oldSling.id}`, { description: 'x' }), /destroyed rigging item can't be changed/, 'edit destroyed')
    console.log('ok - rigging: tags, category, status and dates only through the workflow, fail removes, return after repair, destroy')

    // -----------------------------------------------------------------------
    // Qualifications
    // -----------------------------------------------------------------------
    await fails(qualify(opA.id, 'operator', { p_crane_types: [] }), /crane types/, 'operator without types')
    await fails(qualify(opA.id, 'operator', { p_crane_types: ['rough_terrain'] }), /accredited body/, 'mobile operator without certification')
    await fails(qualify(opA.id, 'operator', { p_evaluated_on: null }), /employer's evaluation/, 'operator without evaluation')
    await fails(
      qualify(opM.id, 'operator', { p_crane_types: ['rough_terrain'], p_basis: 'certification', p_certifying_body: 'NCCCO', p_certificate_number: 'C-1', p_issued_on: isoDay(-10), p_expires_on: isoDay(365 * 6) }),
      /at most 5 years/,
      'certification over 5 years'
    )
    await fails(qualify(opM.id, 'operator', { p_crane_types: ['rough_terrain'], p_basis: 'certification', p_certifying_body: '', p_certificate_number: 'C-1', p_issued_on: isoDay(-10), p_expires_on: isoDay(300) }), /certifying body/, 'no body')
    await fails(qualify(USER_PERSONNEL, 'rigger', { p_actor_user_id: USER }), /qualify yourself/, 'self')
    await fails(qualify(rigger.id, 'rigger', { p_evaluator_personnel_id: rigger.id }), /evaluate themselves/, 'self evaluation')
    await fails(qualify(rigger.id, 'rigger', { p_evaluated_on: isoDay(2) }), /future/, 'future evaluation')
    await fails(qualify(rigger.id, 'rigger', { p_expires_on: isoDay(365 * 4) }), /at most 36 months/, 'employer expiry too long')

    const opQual = await ok(qualify(opA.id, 'operator', { p_crane_types: ['overhead_bridge', 'jib'], p_evaluator_personnel_id: evaluator.id }), 'operator')
    const mobileQual = await ok(
      qualify(opM.id, 'operator', { p_crane_types: ['rough_terrain'], p_basis: 'certification', p_certifying_body: 'NCCCO', p_certificate_number: 'C-1', p_issued_on: isoDay(-10), p_expires_on: isoDay(1500) }),
      'mobile operator'
    )
    const riggerQual = await ok(qualify(rigger.id, 'rigger'), 'rigger')

    await ok(qualify(signal.id, 'signal_person'), 'signal person')
    const riggerRow = (await ok(rest('forge_crane_qualifications', `id=eq.${riggerQual}&select=expires_on,crane_types`), 'rigger row'))[0]
    const expected = new Date(isoDay(-5) + 'T00:00:00Z')

    expected.setUTCMonth(expected.getUTCMonth() + 36)
    assert.equal(riggerRow.expires_on, expected.toISOString().slice(0, 10), 'employer qualification lasts 36 months by default')
    assert.equal(riggerRow.crane_types, null)
    assert.equal(await problem(opA.id, 'operator', 'jib'), null)
    assert.match(await problem(opA.id, 'operator', 'tower'), /not qualified to operate a tower crane/)
    assert.match(await problem(opA.id, 'rigger'), /not a qualified rigger./)
    assert.equal(await problem(opM.id, 'operator', 'rough_terrain'), null)

    await fails(rpc('forge_crane_set_qualification_status', { p_organization_id: ORG, p_qualification_id: riggerQual, p_actor_user_id: ADMIN, p_action: 'suspend', p_reason: '' }), /reason/, 'suspend without reason')
    await ok(rpc('forge_crane_set_qualification_status', { p_organization_id: ORG, p_qualification_id: riggerQual, p_actor_user_id: ADMIN, p_action: 'suspend', p_reason: 'Rigged unsafely' }), 'suspend')
    assert.match(await problem(rigger.id, 'rigger'), /suspended/)
    await ok(rpc('forge_crane_set_qualification_status', { p_organization_id: ORG, p_qualification_id: riggerQual, p_actor_user_id: ADMIN, p_action: 'reinstate', p_reason: null }), 'reinstate')
    assert.equal(await problem(rigger.id, 'rigger'), null)
    console.log('ok - qualifications: certification for mobile / tower, 5-year limit, evaluation, employer expiry, self, roles and types, suspend / reinstate')

    // -----------------------------------------------------------------------
    // Lift plans
    // -----------------------------------------------------------------------
    const base = {
      title: `${TAG} Set press frame`,
      crane_id: bridgeId,
      lift_date: today,
      load_description: 'Press frame',
      load_weight_lb: 6000,
      weight_source: 'manufacturer',
      rigging_weight_lb: 200,
      deductions_lb: 300,
      capacity_at_radius_lb: 20000,
      operator_personnel_id: opA.id,
      rigger_personnel_id: rigger.id
    }
    const twoLegs = [
      { rigging_item_id: slingA.id, hitch: 'vertical', sling_angle_deg: 60 },
      { rigging_item_id: slingB.id, hitch: 'vertical', sling_angle_deg: 60 },
      { rigging_item_id: shackle.id, share: 'full' }
    ]

    await fails(savePlan(null, { ...base, title: ' ' }, []), /title/, 'no title')
    await fails(savePlan(null, { ...base, lift_date: isoDay(-3) }, []), /past/, 'past date')
    await fails(savePlan(null, { ...base, operator_personnel_id: '40000000-0000-4000-8000-000000000600' }, []), /crew member/, 'other company person')

    const draftId = await ok(savePlan(null, { title: base.title }, null), 'empty draft')
    const draft = (await ok(rest('forge_lift_plans', `id=eq.${draftId}&select=plan_number,status`), 'draft'))[0]

    assert.match(draft.plan_number, new RegExp(`^LP-${today.slice(0, 4)}-\\d{4}$`))
    assert.equal(draft.status, 'draft')
    let verdict = await evaluate(draftId)

    assert.ok(verdict.problems.includes('Choose the crane.'))
    assert.ok(verdict.problems.includes('List the rigging gear for the lift.'))
    await fails(transition(draftId, 'submit'), /Describe the load|Choose the crane|Enter the lift date/, 'submit empty draft')

    // Rigging capacity: two vertical legs at 60° carry 6,200 / 2 = 3,100 each; 4,000 x sin 60° = 3,464 is enough.
    await ok(savePlan(draftId, base, twoLegs), 'full draft')
    verdict = await evaluate(draftId)
    assert.deepEqual(verdict.problems, [])
    assert.equal(Number(verdict.gross_load_lb), 6500)
    assert.equal(Number(verdict.percent_capacity), 32.5)
    assert.equal(verdict.category, 'standard')
    assert.equal(verdict.legs, 2)
    assert.deepEqual(
      verdict.rigging.map(line => [line.tag_number.split('-').pop(), Number(line.effective_wll_lb), Number(line.required_lb)]),
      [
        ['WR1', 3464, 3100],
        ['WR2', 3464, 3100],
        ['SH1', 6500, 6200]
      ]
    )

    // A choker at 45° is too weak: 4,000 x 0.75 x sin 45° = 2,121.
    await ok(savePlan(draftId, base, [{ ...twoLegs[0], hitch: 'choker', sling_angle_deg: 45 }, twoLegs[1], twoLegs[2]]), 'weak choker')
    verdict = await evaluate(draftId)
    assert.ok(verdict.problems.some(text => /WR1: rated 2,121 lb in a choker hitch at 45°, less than its share of the load \(3,100 lb\)/.test(text)), JSON.stringify(verdict.problems))
    await ok(savePlan(draftId, base, [{ ...twoLegs[0], sling_angle_deg: 25 }, twoLegs[1], twoLegs[2]]), 'flat angle')
    verdict = await evaluate(draftId)
    assert.ok(verdict.problems.some(text => /under 30° are not allowed/.test(text)))

    // Crane and rigging status, overload, crew.
    await ok(savePlan(draftId, { ...base, load_weight_lb: 21000 }, twoLegs), 'overload')
    verdict = await evaluate(draftId)
    assert.ok(verdict.problems.some(text => /More than 100% is never allowed/.test(text)))
    await ok(savePlan(draftId, { ...base, rigger_personnel_id: opA.id }, twoLegs), 'unqualified rigger')
    verdict = await evaluate(draftId)
    assert.ok(verdict.problems.some(text => /Ana .* is not a qualified/.test(text)), JSON.stringify(verdict.problems))
    await ok(savePlan(draftId, { ...base, crane_id: mobileId, capacity_at_radius_lb: 30000 }, twoLegs), 'mobile crane, no radius, operator not qualified, no periodic')
    verdict = await evaluate(draftId)
    assert.ok(verdict.problems.includes('Enter the lift radius.'))
    assert.ok(verdict.problems.some(text => /not qualified to operate a rough-terrain crane/.test(text)))
    assert.ok(verdict.problems.some(text => /no periodic \(annual\) inspection on record/.test(text)))
    await ok(savePlan(draftId, base, [...twoLegs, { rigging_item_id: oldSling.id, hitch: 'basket' }]), 'destroyed rigging')
    verdict = await evaluate(draftId)
    assert.ok(verdict.problems.some(text => /WEB9 is destroyed/.test(text)))
    await fails(savePlan(draftId, base, [twoLegs[0], twoLegs[0]]), /listed more than once/, 'same item twice')

    // Critical lift: 80% of capacity, near power lines, blind.
    await ok(savePlan(draftId, { ...base, load_weight_lb: 15500, weight_source: 'estimate', blind_lift: true, power_line_distance_ft: 12 }, [{ rigging_item_id: beam.id }, { rigging_item_id: shackle.id }]), 'critical')
    verdict = await evaluate(draftId)
    assert.equal(verdict.category, 'critical')
    assert.ok(verdict.critical_reasons.some(text => /^80% of capacity/.test(text)), JSON.stringify(verdict.critical_reasons))
    assert.ok(verdict.critical_reasons.includes('Blind lift'))
    assert.ok(verdict.critical_reasons.includes('Within 20 ft of power lines'))
    for (const expectedProblem of [/verified load weight/, /lift director/, /lift steps/, /blind lift needs a signal person/, /power line precautions/, /SB1: rated 10,000 lb, less than its share of the load \(15,700 lb\)/])
      assert.ok(verdict.problems.some(text => expectedProblem.test(text)), expectedProblem + ' in ' + JSON.stringify(verdict.problems))

    const critical = {
      ...base,
      load_weight_lb: 9500,
      rigging_weight_lb: 500,
      deductions_lb: 6000,
      weight_source: 'scale',
      blind_lift: true,
      power_line_distance_ft: 12,
      power_line_measures: 'Line de-energized by the utility; spotter posted',
      signal_personnel_id: signal.id,
      director_personnel_id: director.id,
      steps: '1. Rig\n2. Test lift 6 in\n3. Set'
    }

    await ok(savePlan(draftId, critical, [{ rigging_item_id: beam.id }, { rigging_item_id: shackle.id, share: 'full' }, twoLegs[0], twoLegs[1]]), 'critical, complete')
    verdict = await evaluate(draftId)
    assert.equal(verdict.category, 'critical')
    assert.equal(Number(verdict.percent_capacity), 80)
    assert.ok(verdict.problems.some(text => /SH1: rated 6,500 lb, less than its share of the load \(10,000 lb\)/.test(text)), JSON.stringify(verdict.problems))
    const strongShackle = await rig('SH2', 'shackle', 17000)
    const strongSlings = [await rig('CH1', 'chain_sling', 8800), await rig('CH2', 'chain_sling', 8800)]

    await ok(
      savePlan(draftId, { ...critical, signal_personnel_id: opA.id }, [
        { rigging_item_id: beam.id },
        { rigging_item_id: strongShackle.id, share: 'full' },
        ...strongSlings.map(item => ({ rigging_item_id: item.id, hitch: 'vertical', sling_angle_deg: 60 }))
      ]),
      'operator as signal'
    )
    assert.ok((await evaluate(draftId)).problems.includes("The operator can't also be the signal person."))
    await ok(
      savePlan(draftId, critical, [{ rigging_item_id: beam.id }, { rigging_item_id: strongShackle.id, share: 'full' }, ...strongSlings.map(item => ({ rigging_item_id: item.id, hitch: 'vertical', sling_angle_deg: 60 }))]),
      'critical, rigged'
    )
    assert.deepEqual((await evaluate(draftId)).problems, [])

    // Workflow: submit, self-approval of a critical lift refused, approve by someone else, complete after a shift inspection.
    await fails(transition(draftId, 'approve'), /Only a submitted plan/, 'approve a draft')
    const submitted = await ok(transition(draftId, 'submit'), 'submit')

    assert.equal(submitted.status, 'submitted')
    assert.equal(submitted.category, 'critical')
    await fails(savePlan(draftId, critical, null), /Only a draft/, 'edit submitted')
    await fails(transition(draftId, 'approve'), /someone other than its planner/, 'self-approve critical')
    await fails(transition(draftId, 'return', ' ', USER), /Say why/, 'return without reason')
    await ok(transition(draftId, 'return', 'Add the mat layout', USER), 'return')
    await ok(transition(draftId, 'submit'), 'resubmit')
    await ok(transition(draftId, 'approve', null, USER), 'approve by another person')
    await fails(rpc('forge_rigging_set_status', { p_organization_id: ORG, p_rigging_item_id: strongShackle.id, p_actor_user_id: ADMIN, p_action: 'destroy', p_reason: 'x' }), /approved lift plan/, 'destroy rigging on an approved plan')
    await fails(patch('forge_rigging_items', `id=eq.${strongShackle.id}`, { wll_lb: 1 }), /approved lift plan/, 'lower WLL on an approved plan')
    await fails(transition(draftId, 'complete'), /shift inspection of the crane today/, 'complete without a shift inspection today')
    await ok(inspect(bridgeId, 'frequent', opA.id, allOk), 'shift inspection today')
    const done = await ok(transition(draftId, 'complete', 'Set without issue'), 'complete')

    assert.equal(done.status, 'completed')
    await fails(transition(draftId, 'cancel', 'late'), /already completed/, 'cancel completed')

    // A standard lift may be approved by its planner (default), not when the setting is off; cancel needs a reason.
    const standardId = await ok(savePlan(null, base, twoLegs), 'standard plan')

    await ok(transition(standardId, 'submit'), 'submit standard')
    await insert('forge_crane_settings', { organization_id: ORG, allow_self_approve_standard: false }, 'settings')
    await fails(transition(standardId, 'approve'), /someone other than their planner/, 'self-approve with setting off')
    psql(`delete from public.forge_crane_settings where organization_id = '${ORG}';`)
    await ok(transition(standardId, 'approve'), 'self-approve standard')
    await fails(transition(standardId, 'cancel', ''), /Say why/, 'cancel without reason')
    await ok(transition(standardId, 'cancel', 'Job moved'), 'cancel')

    // Out of service crane blocks approval and completion.
    const blockedId = await ok(savePlan(null, base, twoLegs), 'blocked plan')

    await ok(transition(blockedId, 'submit'), 'submit blocked')
    await ok(rpc('forge_crane_take_out_of_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_reason: 'Brake work' }), 'crane out')
    await fails(transition(blockedId, 'approve', null, USER), /crane is out of service/, 'approve with crane out of service')
    await ok(rpc('forge_crane_return_to_service', { p_organization_id: ORG, p_crane_id: bridgeId, p_actor_user_id: ADMIN, p_notes: null }), 'crane back')
    console.log('ok - lift plans: draft, numbers, load and capacity math, hitch and angle, critical triggers, crew, workflow, self-approval, completion')

    // -----------------------------------------------------------------------
    // Company checklist items, guards and company boundaries
    // -----------------------------------------------------------------------
    const builtIn = overheadShift.find(item => item.organization_id === null)

    await fails(patch('forge_crane_inspection_items', `id=eq.${builtIn.id}`, { label: 'Changed' }), /Built-in/, 'edit built-in')
    const own = await insert('forge_crane_inspection_items', { organization_id: ORG, kind: 'frequent', label: `${TAG} Festoon cable OK`, crane_groups: ['overhead'], critical: false, sort_order: 500 }, 'company item')

    await fails(inspect(bridgeId, 'frequent', opA.id, allOk), /Festoon cable/, 'company item must be answered')
    await ok(inspect(bridgeId, 'frequent', opA.id, [...allOk, { item_id: own.id, answer: 'ok' }]), 'with company item')
    await ok(patch('forge_crane_inspection_items', `id=eq.${own.id}`, { archived_at: new Date().toISOString() }), 'archive')

    const anInspection = (await ok(rest('forge_crane_inspections', `crane_id=eq.${bridgeId}&select=id&limit=1`), 'an inspection'))[0]

    await fails(patch('forge_crane_inspections', `id=eq.${anInspection.id}`, { result: 'pass' }), /can't be changed/, 'edit inspection')
    await fails(rest('forge_crane_inspections', `id=eq.${anInspection.id}`, { method: 'DELETE' }), /can't be deleted/, 'delete inspection')
    await fails(rest('forge_rigging_inspections', '', { method: 'POST', body: { organization_id: ORG, rigging_item_id: slingA.id, inspected_on: today, inspector_name: 'x', result: 'pass' } }), /workflow/, 'insert rigging inspection directly')
    await fails(rest('forge_crane_defects', '', { method: 'POST', body: { organization_id: ORG, crane_id: bridgeId, item_label: 'x', description: 'y' } }), /workflow/, 'insert defect directly')
    await fails(patch('forge_crane_qualifications', `id=eq.${opQual}`, { status: 'revoked' }), /workflow/, 'qualification directly')
    await fails(patch('forge_lift_plans', `id=eq.${standardId}`, { status: 'approved' }), /workflow/, 'plan status directly')
    await fails(rest('forge_lift_plan_rigging', `lift_plan_id=eq.${draftId}`, { method: 'DELETE' }), /can't be deleted/, 'plan rigging deleted directly')
    await fails(patch('forge_crane_activity', `lift_plan_id=eq.${draftId}`, { message: 'x' }), /history can't be changed/, 'edit history')

    const otherCrane = await createCrane(OTHER_ORG, { name: `${TAG} Other`, location_id: OTHER_LOCATION, crane_type: 'jib', rated_capacity_lb: 2000 })

    await fails(savePlan(null, { ...base, crane_id: otherCrane }, []), /not in this company/, 'plan with another company crane')
    await fails(inspect(otherCrane, 'frequent', opA.id, allOk), /not found/, 'inspect another company crane')
    const otherRig = await insert('forge_rigging_items', { organization_id: OTHER_ORG, tag_number: `${TAG}-OTHER`, item_type: 'shackle', category: 'hardware', wll_lb: 1000 }, 'other rigging')

    await fails(savePlan(standardId, base, [{ rigging_item_id: otherRig.id }]), /Only a draft|not in this company/, 'other company rigging')
    if (incident) {
      await insert('forge_crane_incident_links', { organization_id: ORG, incident_id: incident.id, lift_plan_id: draftId, note: TAG }, 'incident link')
      await fails(rest('forge_crane_incident_links', '', { method: 'POST', body: { organization_id: ORG, incident_id: incident.id, crane_id: otherCrane } }), /one company/, 'link another company crane')
      await fails(rest('forge_crane_incident_links', '', { method: 'POST', body: { organization_id: ORG, incident_id: incident.id, crane_id: bridgeId, lift_plan_id: draftId } }), /check constraint|num_nonnulls/, 'link two things at once')
    }

    const planActivity = await ok(rest('forge_crane_activity', `lift_plan_id=eq.${draftId}&select=action&order=created_at`), 'plan activity')

    assert.deepEqual(planActivity.map(row => row.action), ['created', 'submitted', 'returned', 'submitted', 'approved', 'completed'])
    const qualActivity = await ok(rest('forge_crane_activity', `qualification_id=eq.${riggerQual}&select=action&order=created_at`), 'qualification activity')

    assert.deepEqual(qualActivity.map(row => row.action), ['qualified', 'suspended', 'reinstated'])
    await ok(rpc('forge_crane_set_qualification_status', { p_organization_id: ORG, p_qualification_id: mobileQual, p_actor_user_id: ADMIN, p_action: 'revoke', p_reason: 'Left' }), 'revoke')
    assert.match(await problem(opM.id, 'operator', 'rough_terrain'), /revoked/)
    console.log('ok - checklist, guards: append-only inspections and history, workflow-only tables, one company')

    // -----------------------------------------------------------------------
    // No direct access for signed-in users
    // -----------------------------------------------------------------------
    for (const table of ['forge_cranes', 'forge_crane_inspections', 'forge_crane_defects', 'forge_rigging_items', 'forge_crane_qualifications', 'forge_lift_plans', 'forge_crane_settings']) {
      const result = await rest(table, 'select=id&limit=1', { token: user.access_token })

      assert.ok(result.status >= 400 || (Array.isArray(result.data) && result.data.length === 0), table + ' is closed to signed-in users')
    }
    await fails(rpc('forge_lift_plan_transition', { p_organization_id: ORG, p_lift_plan_id: standardId, p_actor_user_id: USER, p_action: 'cancel', p_note: 'x' }, { token: user.access_token }), /permission denied|not find/, 'rpc as user')
    console.log('ok - no direct access for signed-in users')

    // -----------------------------------------------------------------------
    // Permissions, grants and menu
    // -----------------------------------------------------------------------
    const permissions = await ok(rest('forge_permission_registry', 'feature_key=eq.cranes_rigging&select=id,permission_key'), 'permissions')

    assert.deepEqual(permissions.map(row => row.permission_key).sort(), ['cranes.approve', 'cranes.inspect', 'cranes.manage', 'cranes.plan', 'cranes.qualify', 'cranes.view'])
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(rest('forge_tenant_role_permissions', `select=role_id,permission_id,scope&permission_id=in.(${permissions.map(row => row.id).join(',')})`), 'grants')
    const grantsFor = roleKey => {
      const role = roles.find(row => row.role_key === roleKey)

      return Object.fromEntries((role ? grants.filter(row => row.role_id === role.id) : []).map(row => [permissions.find(p => p.id === row.permission_id).permission_key, row.scope]))
    }

    assert.equal(grantsFor('company-administrator')['cranes.approve'], 'organization')
    assert.equal(grantsFor('location-administrator')['cranes.qualify'], 'location')
    assert.equal(grantsFor('supervisor')['cranes.plan'], 'location')
    assert.equal(grantsFor('supervisor')['cranes.approve'], undefined)
    assert.equal(grantsFor('employee')['cranes.inspect'], 'location')
    assert.equal(grantsFor('employee')['cranes.plan'], undefined)
    assert.equal(grantsFor('read-only')['cranes.view'], 'organization')
    assert.equal(grantsFor('read-only')['cranes.inspect'], undefined)
    const menu = await ok(rest('forge_experience_elements', 'element_key=eq.nav.cranes&select=route,category'), 'menu')

    assert.deepEqual(menu, [{ route: '/cranes', category: 'Equipment & Operations' }])
    console.log('ok - permissions, grants and menu')
  } finally {
    psql(
      // Replica mode skips the guards and also the cascades, so children go first.
      `begin; set local session_replication_role = replica;
       create temp table s20_cranes on commit drop as
         select c.id, c.asset_id from public.forge_cranes c join public.forge_assets a on a.id = c.asset_id where a.name like '${TAG}%';
       create temp table s20_rigging on commit drop as select id from public.forge_rigging_items where tag_number like '${TAG}%';
       create temp table s20_people on commit drop as select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}';
       create temp table s20_quals on commit drop as select id from public.forge_crane_qualifications where personnel_id in (select id from s20_people);
       create temp table s20_plans on commit drop as select id from public.forge_lift_plans where title like '${TAG}%';
       delete from public.forge_crane_incident_links where crane_id in (select id from s20_cranes) or lift_plan_id in (select id from s20_plans)
         or rigging_item_id in (select id from s20_rigging) or qualification_id in (select id from s20_quals);
       delete from public.forge_lift_plan_rigging where lift_plan_id in (select id from s20_plans) or rigging_item_id in (select id from s20_rigging);
       delete from public.forge_crane_activity where crane_id in (select id from s20_cranes) or lift_plan_id in (select id from s20_plans)
         or rigging_item_id in (select id from s20_rigging) or qualification_id in (select id from s20_quals);
       delete from public.forge_crane_notice_log where subject_id in (select id from s20_cranes union select id from s20_rigging union select id from s20_quals);
       delete from public.forge_lift_plans where id in (select id from s20_plans);
       delete from public.forge_rigging_inspections where rigging_item_id in (select id from s20_rigging);
       delete from public.forge_rigging_items where id in (select id from s20_rigging);
       delete from public.forge_crane_qualifications where id in (select id from s20_quals);
       delete from public.forge_crane_defects where crane_id in (select id from s20_cranes);
       delete from public.forge_crane_inspections where crane_id in (select id from s20_cranes);
       delete from public.forge_cranes where id in (select id from s20_cranes);
       delete from public.forge_asset_maintenance where asset_id in (select asset_id from s20_cranes);
       delete from public.forge_asset_status_history where asset_id in (select asset_id from s20_cranes);
       delete from public.forge_asset_activity where asset_id in (select asset_id from s20_cranes);
       delete from public.forge_assets where id in (select asset_id from s20_cranes);
       delete from public.forge_crane_inspection_items where organization_id = '${ORG}' and label like '${TAG}%';
       delete from public.forge_crane_settings where organization_id = '${ORG}';
       ${savedSettings ? `insert into public.forge_crane_settings select * from json_populate_record(null::public.forge_crane_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
       delete from public.forge_personnel_employment_events where personnel_id in (select id from s20_people);
       delete from public.forge_personnel where id in (select id from s20_people);
       commit;`
    )
  }

  console.log('\nport-s20 cranes & rigging database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
