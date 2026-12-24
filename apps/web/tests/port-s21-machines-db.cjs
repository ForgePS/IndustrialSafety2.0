/**
 * Port slice 21 (machine safety): database contract checks.
 * Machines as assets with a profile (not also a forklift or crane); safeguards (archive, not delete; one machine);
 * pre-use and periodic inspections (every item and every safeguard once, groups, N/A, notes, power press 7-day limit,
 * periodic date kept by inspections only); critical defects and failed safeguards take the machine out of service and
 * keep it there until closed; reported defects; CAPA links; standing (LOTO, safety distance, assessment, periodic);
 * guarding risk assessments (ANSI B11.0 matrix, residual risk, medium needs CAPA, complete supersedes, cancel);
 * guards, one company for every link, no direct access for signed-in users, permissions, grants and menu.
 * Run: node apps/web/tests/port-s21-machines-db.cjs   (needs Docker for the local database)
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
const TAG = `DB-S21 ${RUN}`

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
const post = (table, body) => rest(table, '', { method: 'POST', body })
const patch = (table, query, body) => rest(table, query, { method: 'PATCH', body })

/** Run SQL as supabase_admin in the local database (test setup and clean-up only). */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

// The demo company's day, not UTC's: they differ every evening there.
const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400_000).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })

const createMachine = (org, data, actor = ADMIN) => ok(rpc('forge_machine_create', { p_organization_id: org, p_actor_user_id: actor, p_data: data }), 'create machine ' + (data.name || data.asset_id))

async function itemsFor(kind, group) {
  const rows = await ok(rest('forge_machine_inspection_items', `or=(organization_id.is.null,organization_id.eq.${ORG})&archived_at=is.null&kind=eq.${kind}&select=id,label,machine_groups,critical,allow_na`), 'items')

  return rows.filter(row => !row.machine_groups || row.machine_groups.includes(group))
}

const answersFor = (items, overrides = {}) =>
  items.map(item => {
    const key = Object.keys(overrides).find(fragment => item.label.includes(fragment))

    return key ? { item_id: item.id, ...overrides[key] } : { item_id: item.id, answer: 'ok' }
  })

const guardsOk = (guards, overrides = {}) => guards.map(guard => overrides[guard.id] ? { safeguard_id: guard.id, ...overrides[guard.id] } : { safeguard_id: guard.id, answer: 'ok' })

const inspect = (machineId, kind, inspectorId, answers, safeguardAnswers, extra = {}) =>
  rpc('forge_machine_record_inspection', {
    p_organization_id: ORG,
    p_machine_id: machineId,
    p_kind: kind,
    p_actor_user_id: ADMIN,
    p_inspector_personnel_id: inspectorId,
    p_inspector_name: null,
    p_inspected_on: null,
    p_answers: answers,
    p_safeguard_answers: safeguardAnswers,
    p_notes: null,
    p_source: 'app',
    p_qr_code_id: null,
    ...extra
  })

const standing = machineId => ok(rpc('forge_machine_standing', { p_organization_id: ORG, p_machine_id: machineId }), 'standing')
const statusOf = async machineId => (await ok(rest('forge_machines', `id=eq.${machineId}&select=asset_id,last_periodic_on,assessment_due_on,forge_assets(status)`), 'machine'))[0]

const saveAssessment = (id, machineId, data, hazards) =>
  rpc('forge_machine_assessment_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_assessment_id: id, p_machine_id: machineId, p_data: data, p_hazards: hazards })
const transition = (id, action, note = null) => rpc('forge_machine_assessment_transition', { p_organization_id: ORG, p_assessment_id: id, p_actor_user_id: ADMIN, p_action: action, p_note: note })

/** A Corrective Action row for linking (the app makes them through createCapaForSource). */
const capa = title =>
  psql(
    `begin; set local session_replication_role = replica;
     insert into public.forge_corrective_actions (organization_id, action_number, title, source_type) values ('${ORG}', '${TAG}-' || substr(md5(random()::text), 1, 6), '${title.replace(/'/g, "''")}', 'machine_safety') returning id;
     commit;`
  ).trim().split(/\s+/)[0]

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const savedSettings = psql(`select row_to_json(s) from public.forge_machine_settings s where organization_id = '${ORG}';`).trim()

  psql(`delete from public.forge_machine_settings where organization_id = '${ORG}';`)

  const person = async first => insert('forge_personnel', { organization_id: ORG, first_name: first, last_name: TAG, employment_status: 'active', location_id: LOCATION }, 'personnel ' + first)
  const [op, assessor] = [await person('Opal'), await person('Asa')]

  try {
    // -----------------------------------------------------------------------
    // Machines
    // -----------------------------------------------------------------------
    const pressId = await createMachine(ORG, {
      name: `${TAG} Press 1`,
      location_id: LOCATION,
      machine_type: 'mechanical_power_press',
      energy_sources: ['electrical', 'pneumatic'],
      hazards: ['point_of_operation'],
      inspection_interval_days: 30
    })
    const press = (await ok(rest('forge_machines', `id=eq.${pressId}&select=*,forge_assets(asset_type,status,criticality)`), 'machine'))[0]

    assert.equal(press.forge_assets.asset_type, 'machine')
    assert.equal(press.forge_assets.criticality, 'high')
    await fails(rpc('forge_machine_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { name: '', location_id: LOCATION, machine_type: 'lathe' } }), /name or number/, 'no name')
    await fails(rpc('forge_machine_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { name: `${TAG} x`, location_id: OTHER_LOCATION, machine_type: 'lathe' } }), /location/, 'other company location')
    await fails(rpc('forge_machine_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { name: `${TAG} x`, location_id: LOCATION, machine_type: 'lathe', hazards: ['lasers'] } }), /check constraint|hazards/, 'bad hazard')
    await fails(rpc('forge_machine_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { asset_id: press.asset_id, machine_type: 'lathe' } }), /already a machine/, 'twice')

    const equipment = await insert('forge_assets', { organization_id: ORG, asset_number: `${TAG}-EQ`, asset_type: 'equipment', name: `${TAG} Grinder`, location_id: LOCATION, status: 'active' }, 'asset')
    const grinderId = await createMachine(ORG, { asset_id: equipment.id, machine_type: 'abrasive_grinder', hazards: ['rotating_parts', 'flying_debris'], energy_sources: ['electrical'] })

    assert.equal((await ok(rest('forge_assets', `id=eq.${equipment.id}&select=asset_type`), 'asset'))[0].asset_type, 'machine')
    await fails(rpc('forge_crane_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: { asset_id: equipment.id, crane_type: 'jib', rated_capacity_lb: 1000 } }), /is a machine/, 'machine as crane')
    await fails(post('forge_machines', { organization_id: ORG, asset_id: equipment.id, machine_type: 'lathe' }), /workflow|duplicate/, 'direct machine insert')
    await fails(patch('forge_machines', `id=eq.${pressId}`, { last_periodic_on: isoDay(0) }), /Record an inspection/, 'periodic date direct')
    await ok(patch('forge_machines', `id=eq.${pressId}`, { notes: 'Die 4 only' }), 'notes edit')
    await fails(rest('forge_machines', `id=eq.${pressId}`, { method: 'DELETE' }), /Retire/, 'delete machine')

    assert.equal((await standing(pressId)).interval_days, 7, 'power press capped at 7 days')
    assert.equal((await standing(grinderId)).interval_days, 30)
    console.log('ok - machines')

    // -----------------------------------------------------------------------
    // Safeguards and safety distance
    // -----------------------------------------------------------------------
    const curtain = await insert('forge_machine_safeguards', { organization_id: ORG, machine_id: pressId, safeguard_type: 'light_curtain', description: 'Front light curtain', hazard: 'point_of_operation', stopping_time_ms: 200, safety_distance_in: 10 }, 'curtain')
    const fixed = await insert('forge_machine_safeguards', { organization_id: ORG, machine_id: pressId, safeguard_type: 'fixed_guard', description: 'Flywheel cover', hazard: 'rotating_parts' }, 'fixed')

    await fails(post('forge_machine_safeguards', { organization_id: OTHER_ORG, machine_id: pressId, safeguard_type: 'fixed_guard', description: 'x' }), /another company/, 'safeguard other company')
    await fails(rest('forge_machine_safeguards', `id=eq.${fixed.id}`, { method: 'DELETE' }), /Archive/, 'delete safeguard')
    let s = await standing(pressId)

    assert.ok(s.problems.some(p => /Front light curtain: mounted 10 in .* at least 12\.6 in/.test(p)), JSON.stringify(s.problems))
    assert.ok(s.problems.includes('No approved LOTO procedure for its hazardous energy.'))
    assert.ok(s.problems.includes('No periodic inspection on record.'))
    assert.ok(s.problems.includes('No guarding risk assessment.'))
    await ok(patch('forge_machine_safeguards', `id=eq.${curtain.id}`, { safety_distance_in: 14 }), 'move curtain')
    psql(
      `begin; set local session_replication_role = replica;
       insert into public.forge_loto_procedures (organization_id, procedure_number, asset_id, title, status) values ('${ORG}', '${TAG}-LOTO', '${press.asset_id}', '${TAG} press LOTO', 'approved');
       commit;`
    )
    s = await standing(pressId)
    assert.ok(!s.problems.some(p => /light curtain|LOTO/.test(p)), JSON.stringify(s.problems))
    assert.equal(s.approved_loto, 1)
    console.log('ok - safeguards, safety distance and LOTO')

    // -----------------------------------------------------------------------
    // Inspections
    // -----------------------------------------------------------------------
    const preUse = await itemsFor('pre_use', 'press')
    const periodic = await itemsFor('periodic', 'press')
    const guards = [curtain, fixed]

    assert.ok(preUse.some(item => /single-stroke/.test(item.label)), 'press item applies')
    assert.ok(!preUse.some(item => /Wheel free of cracks/.test(item.label)), 'grinder item does not')
    await fails(inspect(pressId, 'pre_use', op.id, answersFor(preUse).slice(1), guardsOk(guards)), /is missing/, 'missing item')
    await fails(inspect(pressId, 'pre_use', op.id, answersFor(preUse), guardsOk(guards).slice(1)), /Check every safeguard/, 'missing safeguard')
    await fails(inspect(pressId, 'pre_use', op.id, answersFor(preUse, { 'Guards in place': { answer: 'na' } }), guardsOk(guards)), /N\/A/, 'na not allowed')
    await fails(inspect(pressId, 'pre_use', op.id, answersFor(preUse, { 'Work area': { answer: 'defect' } }), guardsOk(guards)), /Describe the defect/, 'defect without note')
    await fails(inspect(pressId, 'pre_use', null, answersFor(preUse), guardsOk(guards)), /Name the person/, 'pre-use without person')

    let result = await ok(inspect(pressId, 'pre_use', op.id, answersFor(preUse, { 'Work area': { answer: 'defect', note: 'Oil on floor' } }), guardsOk(guards)), 'minor defect')

    assert.equal(result.result, 'fail')
    assert.equal(result.out_of_service, false)
    assert.equal((await statusOf(pressId)).forge_assets.status, 'active')

    result = await ok(inspect(pressId, 'periodic', null, answersFor(periodic), guardsOk(guards), { p_inspector_name: 'Mae Tech' }), 'periodic pass')
    assert.equal(result.result, 'pass')
    assert.ok((await statusOf(pressId)).last_periodic_on, 'periodic date set')
    await fails(inspect(pressId, 'periodic', null, answersFor(periodic), guardsOk(guards), { p_inspector_name: 'Mae', p_inspected_on: isoDay(-45) }), /30 days/, 'too late')

    // A failed safeguard is critical and takes the machine out of service.
    result = await ok(inspect(pressId, 'pre_use', op.id, answersFor(preUse), guardsOk(guards, { [fixed.id]: { answer: 'defect', note: 'Cover bolts missing' } })), 'guard fails')
    assert.equal(result.out_of_service, true)
    let machine = await statusOf(pressId)

    assert.equal(machine.forge_assets.status, 'out_of_service')
    const history = await ok(rest('forge_asset_status_history', `asset_id=eq.${machine.asset_id}&select=source,reason&order=changed_at.desc&limit=1`), 'history')

    assert.equal(history[0].source, 'machine_inspection')
    assert.match(history[0].reason, /Safeguard: Flywheel cover/)
    await fails(inspect(pressId, 'pre_use', op.id, answersFor(preUse), guardsOk(guards)), /out of service/, 'pre-use while out of service')
    await fails(rpc('forge_machine_return_to_service', { p_organization_id: ORG, p_machine_id: pressId, p_actor_user_id: ADMIN, p_notes: null }), /open critical defect \(Safeguard: Flywheel cover\)/, 'return with open defect')
    await fails(patch('forge_assets', `id=eq.${machine.asset_id}`, { status: 'active' }), /open critical defect/, 'asset edit return')

    const defects = await ok(rest('forge_machine_defects', `machine_id=eq.${pressId}&status=eq.open&select=id,critical,safeguard_id,item_label&order=reported_at`), 'defects')

    assert.equal(defects.length, 2)
    const guardDefect = defects.find(d => d.safeguard_id === fixed.id)

    assert.equal(guardDefect.critical, true)
    await fails(patch('forge_machine_defects', `id=eq.${guardDefect.id}`, { status: 'repaired' }), /workflow/, 'direct defect close')
    await fails(rpc('forge_machine_resolve_defect', { p_organization_id: ORG, p_defect_id: guardDefect.id, p_actor_user_id: ADMIN, p_status: 'repaired', p_note: '', p_record_repair: false }), /what was repaired/, 'repair without note')

    // CAPA link, once.
    const capaId = capa(`${TAG} flywheel cover`)

    await ok(rpc('forge_machine_link_capa', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_subject: 'defect', p_subject_id: guardDefect.id, p_capa_id: capaId }), 'link capa')
    await fails(rpc('forge_machine_link_capa', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_subject: 'defect', p_subject_id: guardDefect.id, p_capa_id: capaId }), /already has/, 'link twice')

    await ok(rpc('forge_machine_resolve_defect', { p_organization_id: ORG, p_defect_id: guardDefect.id, p_actor_user_id: ADMIN, p_status: 'repaired', p_note: 'Bolts replaced', p_record_repair: true }), 'repair')
    const repaired = (await ok(rest('forge_machine_defects', `id=eq.${guardDefect.id}&select=status,maintenance_id,capa_id`), 'defect'))[0]

    assert.equal(repaired.status, 'repaired')
    assert.ok(repaired.maintenance_id)
    assert.equal(repaired.capa_id, capaId)
    await ok(rpc('forge_machine_return_to_service', { p_organization_id: ORG, p_machine_id: pressId, p_actor_user_id: ADMIN, p_notes: null }), 'return')
    assert.equal((await statusOf(pressId)).forge_assets.status, 'active')
    await fails(patch('forge_machine_inspections', `machine_id=eq.${pressId}`, { notes: 'x' }), /can't be changed/, 'inspection edit')
    console.log('ok - inspections, defects, out of service and CAPA link')

    // Reported defect (operator notices), critical by default.
    result = await ok(rpc('forge_machine_report_defect', { p_organization_id: ORG, p_machine_id: grinderId, p_actor_user_id: null, p_reporter_personnel_id: op.id, p_reporter_name: null, p_label: 'Tongue guard gap', p_description: 'About 1/2 inch', p_critical: true, p_safeguard_id: null, p_qr_code_id: null }), 'report')
    assert.equal(result.out_of_service, true)
    await fails(rpc('forge_machine_report_defect', { p_organization_id: ORG, p_machine_id: grinderId, p_actor_user_id: ADMIN, p_reporter_personnel_id: null, p_reporter_name: 'X', p_label: 'x', p_description: 'y', p_critical: false, p_safeguard_id: curtain.id, p_qr_code_id: null }), /not on this machine/, 'other machine safeguard')
    await ok(rpc('forge_machine_resolve_defect', { p_organization_id: ORG, p_defect_id: result.defect_id, p_actor_user_id: ADMIN, p_status: 'not_a_defect', p_note: 'Measured 1/8 in', p_record_repair: false }), 'not a defect')
    await ok(rpc('forge_machine_return_to_service', { p_organization_id: ORG, p_machine_id: grinderId, p_actor_user_id: ADMIN, p_notes: null }), 'return grinder')
    await fails(rpc('forge_machine_take_out_of_service', { p_organization_id: ORG, p_machine_id: grinderId, p_actor_user_id: ADMIN, p_reason: '' }), /Say why/, 'oos without reason')
    console.log('ok - reported defects')

    // -----------------------------------------------------------------------
    // Risk matrix and assessments
    // -----------------------------------------------------------------------
    const level = (sv, pr) => psql(`select public.forge_machine_risk_level(${sv}, ${pr});`).trim()

    assert.deepEqual([level(4, 4), level(1, 4), level(3, 3), level(2, 3), level(1, 3), level(4, 2), level(2, 2), level(1, 2), level(4, 1), level(2, 1)], ['high', 'medium', 'high', 'medium', 'low', 'medium', 'low', 'negligible', 'low', 'negligible'])

    const hazard = (extra = {}) => ({ task: 'Normal operation', hazard: 'point_of_operation', severity: 4, probability: 3, safeguard_ids: [curtain.id], controls: null, residual_severity: 4, residual_probability: 1, recommended_action: null, ...extra })
    const assessmentId = await ok(saveAssessment(null, pressId, { assessed_on: null }, [hazard({ residual_probability: 3 })]), 'start assessment')
    const assessment = (await ok(rest('forge_machine_assessments', `id=eq.${assessmentId}&select=assessment_number,status`), 'assessment'))[0]

    assert.match(assessment.assessment_number, /^MA-\d{4}-\d{4}$/)
    await fails(saveAssessment(null, pressId, {}, []), /already has a draft/, 'second draft')
    let problems = await ok(rpc('forge_machine_assessment_problems', { p_organization_id: ORG, p_assessment_id: assessmentId }), 'problems')

    assert.ok(problems.includes('Enter the date of the assessment.'))
    assert.ok(problems.includes('Name who led the assessment.'))
    assert.ok(problems.some(p => /risk that remains is high/.test(p)), JSON.stringify(problems))
    await fails(transition(assessmentId, 'complete'), /date of the assessment/, 'complete with problems')

    await ok(saveAssessment(assessmentId, null, { assessed_on: isoDay(-1), assessor_personnel_id: assessor.id, team: 'Ops, maintenance' }, [hazard({ residual_probability: 2 }), hazard({ task: 'Die change', residual_severity: 3, residual_probability: 2 })]), 'save')
    const hazards = await ok(rest('forge_machine_assessment_hazards', `assessment_id=eq.${assessmentId}&select=id,task,initial_risk,residual_risk&order=sort_order`), 'hazards')

    assert.deepEqual(hazards.map(h => [h.initial_risk, h.residual_risk]), [['high', 'medium'], ['high', 'medium']])
    problems = await ok(rpc('forge_machine_assessment_problems', { p_organization_id: ORG, p_assessment_id: assessmentId }), 'problems 2')
    assert.deepEqual(problems, ['Normal operation: the risk that remains is medium. Open a corrective action for it.', 'Die change: the risk that remains is medium. Open a corrective action for it.'])

    // Drop the second hazard to low; CAPA on the first. Hazard ids are kept.
    const hazardCapa = capa(`${TAG} press residual`)

    await ok(rpc('forge_machine_link_capa', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_subject: 'hazard', p_subject_id: hazards[0].id, p_capa_id: hazardCapa }), 'hazard capa')
    await fails(saveAssessment(assessmentId, null, { assessed_on: isoDay(-1), assessor_personnel_id: assessor.id }, [hazard({ id: hazards[1].id, task: 'Die change', residual_severity: 2, residual_probability: 2 })]), /Corrective Action can't be removed/, 'remove hazard with capa')
    await ok(saveAssessment(assessmentId, null, { assessed_on: isoDay(-1), assessor_personnel_id: assessor.id }, [hazard({ id: hazards[0].id, residual_probability: 2 }), hazard({ id: hazards[1].id, task: 'Die change', residual_severity: 2, residual_probability: 2 })]), 'save 2')
    assert.deepEqual(await ok(rpc('forge_machine_assessment_problems', { p_organization_id: ORG, p_assessment_id: assessmentId }), 'problems 3'), [])
    await fails(patch('forge_machine_assessments', `id=eq.${assessmentId}`, { status: 'completed' }), /workflow/, 'direct complete')

    const done = await ok(transition(assessmentId, 'complete'), 'complete')

    assert.equal(done.status, 'completed')
    machine = await statusOf(pressId)
    assert.equal(machine.assessment_due_on, done.next_review_on)
    await fails(saveAssessment(assessmentId, null, {}, null), /Only a draft/, 'edit completed')

    // A machine hazard must be assessed; a new completed assessment supersedes the old one.
    const second = await ok(saveAssessment(null, pressId, { assessed_on: isoDay(0), assessor_personnel_id: assessor.id }, [hazard({ hazard: 'rotating_parts', task: 'Cleaning', severity: 2, probability: 2, residual_severity: 1, residual_probability: 1, safeguard_ids: [] })]), 'second')

    problems = await ok(rpc('forge_machine_assessment_problems', { p_organization_id: ORG, p_assessment_id: second }), 'problems second')
    assert.ok(problems.includes('The machine is marked with point of operation hazards; assess them.'), JSON.stringify(problems))
    await ok(saveAssessment(second, null, { assessed_on: isoDay(0), assessor_personnel_id: assessor.id }, [hazard({ residual_severity: 2, residual_probability: 1 })]), 'fix second')
    await ok(transition(second, 'complete'), 'complete second')
    const statuses = await ok(rest('forge_machine_assessments', `machine_id=eq.${pressId}&select=id,status`), 'statuses')

    assert.equal(statuses.find(row => row.id === assessmentId).status, 'superseded')
    assert.equal(statuses.find(row => row.id === second).status, 'completed')

    const third = await ok(saveAssessment(null, grinderId, {}, []), 'third')

    await fails(transition(third, 'cancel'), /why/, 'cancel without reason')
    assert.equal((await ok(transition(third, 'cancel', 'Started by mistake'), 'cancel')).status, 'canceled')
    s = await standing(pressId)
    assert.deepEqual(s.problems, [], JSON.stringify(s.problems))
    console.log('ok - risk matrix and guarding assessments')

    // ISO 13849-1 required performance level (PLr) from S / F / P; a named safeguard with a control function must meet it.
    const plr = (sv, fr, av) => psql(`select public.forge_machine_required_pl('${sv}', '${fr}', '${av}');`).trim()

    assert.deepEqual(
      [plr('S1', 'F1', 'P1'), plr('S1', 'F1', 'P2'), plr('S1', 'F2', 'P1'), plr('S1', 'F2', 'P2'), plr('S2', 'F1', 'P1'), plr('S2', 'F1', 'P2'), plr('S2', 'F2', 'P1'), plr('S2', 'F2', 'P2')],
      ['a', 'b', 'b', 'c', 'c', 'd', 'd', 'e']
    )
    assert.equal(psql(`select coalesce(public.forge_machine_pl_rank(null)::text, 'null');`).trim(), 'null')
    assert.equal(psql(`select public.forge_machine_pl_rank('c');`).trim(), '3')
    const plDraft = await ok(saveAssessment(null, pressId, { assessed_on: isoDay(0), assessor_personnel_id: assessor.id }, []), 'PLr draft')
    const plHazard = (extra = {}) => hazard({ safeguard_ids: [curtain.id, fixed.id], pl_severity: 'S2', pl_frequency: 'F2', pl_avoidance: 'P1', ...extra })
    const plProblems = () => ok(rpc('forge_machine_assessment_problems', { p_organization_id: ORG, p_assessment_id: plDraft }), 'PLr problems')

    await fails(saveAssessment(plDraft, null, {}, [plHazard({ pl_severity: 'S3' })]), /choose S1 or S2, F1 or F2, and P1 or P2/, 'bad S')
    await ok(saveAssessment(plDraft, null, { assessed_on: isoDay(0), assessor_personnel_id: assessor.id }, [plHazard({ pl_severity: 's2' })]), 'PLr d')
    const plRow = (await ok(rest('forge_machine_assessment_hazards', `assessment_id=eq.${plDraft}&select=pl_severity,pl_frequency,pl_avoidance,required_pl`), 'PLr row'))[0]

    assert.deepEqual(plRow, { pl_severity: 'S2', pl_frequency: 'F2', pl_avoidance: 'P1', required_pl: 'd' })
    problems = await plProblems()
    assert.ok(problems.includes('Normal operation: Front light curtain has no performance level recorded; this hazard needs PL d or higher.'), JSON.stringify(problems))
    assert.ok(!problems.some(p => /Flywheel cover/.test(p)), 'a fixed guard has no control function to rate')
    await fails(transition(plDraft, 'complete'), /no performance level recorded/, 'complete with an unrated curtain')
    await ok(patch('forge_machine_safeguards', `id=eq.${curtain.id}`, { performance_level: 'c' }), 'curtain PL c')
    assert.ok((await plProblems()).includes('Normal operation: Front light curtain is PL c, below the required PL d.'))
    await ok(patch('forge_machine_safeguards', `id=eq.${curtain.id}`, { performance_level: 'd' }), 'curtain PL d')
    assert.deepEqual(await plProblems(), [])
    await ok(saveAssessment(plDraft, null, { assessed_on: isoDay(0), assessor_personnel_id: assessor.id }, [plHazard({ pl_frequency: null, pl_avoidance: null })]), 'S only')
    assert.deepEqual(await plProblems(), ['Normal operation: choose S, F and P to work out the required performance level, or clear them.'])
    assert.equal((await ok(rest('forge_machine_assessment_hazards', `assessment_id=eq.${plDraft}&select=required_pl`), 'no PLr'))[0].required_pl, null)
    await ok(saveAssessment(plDraft, null, { assessed_on: isoDay(0), assessor_personnel_id: assessor.id }, [plHazard({ pl_frequency: 'F2', pl_avoidance: 'P2' })]), 'PLr e')
    assert.deepEqual(await plProblems(), ['Normal operation: Front light curtain is PL d, below the required PL e.'])
    await ok(transition(plDraft, 'cancel', 'PLr checks'), 'cancel PLr draft')
    await ok(patch('forge_machine_safeguards', `id=eq.${curtain.id}`, { performance_level: null }), 'curtain PL cleared')

    // Corrective Action source types for machine defects and hazards.
    const sources = await ok(
      rest('forge_lookup_options', `option_key=in.(machine_defect,machine_hazard)&is_active=eq.true&select=option_key,label,forge_lookup_definitions!inner(lookup_key)&forge_lookup_definitions.lookup_key=eq.corrective_actions.source_type&order=option_key`),
      'CAPA sources'
    )

    assert.deepEqual(sources.map(row => [row.option_key, row.label]), [['machine_defect', 'Machine defect'], ['machine_hazard', 'Machine guarding assessment']])
    console.log('ok - ISO 13849-1 required performance level on assessed hazards, CAPA source types')

    // -----------------------------------------------------------------------
    // Checklist guards
    // -----------------------------------------------------------------------
    await fails(patch('forge_machine_inspection_items', `id=eq.${preUse[0].id}`, { label: 'x' }), /Built-in/, 'built-in item edit')
    const own = await insert('forge_machine_inspection_items', { organization_id: ORG, kind: 'pre_use', label: `${TAG} Air pressure`, machine_groups: ['press'] }, 'own item')

    await fails(rest('forge_machine_inspection_items', `id=eq.${own.id}`, { method: 'DELETE' }), /Archive/, 'delete item')
    await fails(inspect(pressId, 'pre_use', op.id, answersFor(preUse), guardsOk(guards)), /Air pressure" is missing/, 'own item required')
    await ok(patch('forge_machine_inspection_items', `id=eq.${own.id}`, { archived_at: new Date().toISOString() }), 'archive item')
    console.log('ok - checklist')

    // -----------------------------------------------------------------------
    // No direct access for signed-in users
    // -----------------------------------------------------------------------
    for (const table of ['forge_machines', 'forge_machine_safeguards', 'forge_machine_inspections', 'forge_machine_defects', 'forge_machine_assessments', 'forge_machine_assessment_hazards', 'forge_machine_settings']) {
      const r = await rest(table, 'select=id&limit=1', { token: user.access_token })

      assert.ok(r.status >= 400 || (Array.isArray(r.data) && r.data.length === 0), table + ' is closed to signed-in users')
    }
    await fails(rpc('forge_machine_take_out_of_service', { p_organization_id: ORG, p_machine_id: pressId, p_actor_user_id: USER, p_reason: 'x' }, { token: user.access_token }), /permission denied|not find/, 'rpc as user')
    console.log('ok - no direct access for signed-in users')

    // -----------------------------------------------------------------------
    // Permissions, grants and menu
    // -----------------------------------------------------------------------
    const permissions = await ok(rest('forge_permission_registry', 'feature_key=eq.machine_safety&select=id,permission_key'), 'permissions')

    assert.deepEqual(permissions.map(row => row.permission_key).sort(), ['machines.assess', 'machines.inspect', 'machines.manage', 'machines.view'])
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(rest('forge_tenant_role_permissions', `select=role_id,permission_id,scope&permission_id=in.(${permissions.map(row => row.id).join(',')})`), 'grants')
    const grantsFor = roleKey => {
      const role = roles.find(row => row.role_key === roleKey)

      return Object.fromEntries((role ? grants.filter(row => row.role_id === role.id) : []).map(row => [permissions.find(p => p.id === row.permission_id).permission_key, row.scope]))
    }

    assert.equal(grantsFor('company-administrator')['machines.manage'], 'organization')
    assert.equal(grantsFor('location-administrator')['machines.manage'], 'location')
    assert.equal(grantsFor('supervisor')['machines.assess'], 'location')
    assert.equal(grantsFor('supervisor')['machines.manage'], undefined)
    assert.equal(grantsFor('employee')['machines.inspect'], 'location')
    assert.equal(grantsFor('employee')['machines.assess'], undefined)
    assert.equal(grantsFor('read-only')['machines.view'], 'organization')
    const menu = await ok(rest('forge_experience_elements', 'element_key=eq.nav.machines&select=route,category'), 'menu')

    assert.deepEqual(menu, [{ route: '/machines', category: 'Equipment & Operations' }])
    console.log('ok - permissions, grants and menu')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s21_machines on commit drop as
         select m.id, m.asset_id from public.forge_machines m join public.forge_assets a on a.id = m.asset_id where a.name like '${TAG}%';
       create temp table s21_assessments on commit drop as select id from public.forge_machine_assessments where machine_id in (select id from s21_machines);
       delete from public.forge_machine_activity where machine_id in (select id from s21_machines) or assessment_id in (select id from s21_assessments);
       delete from public.forge_machine_assessment_hazards where assessment_id in (select id from s21_assessments);
       delete from public.forge_machine_assessments where id in (select id from s21_assessments);
       delete from public.forge_machine_defects where machine_id in (select id from s21_machines);
       delete from public.forge_machine_inspections where machine_id in (select id from s21_machines);
       delete from public.forge_machine_safeguards where machine_id in (select id from s21_machines);
       delete from public.forge_machine_notice_log where subject_id in (select id from s21_machines);
       delete from public.forge_machines where id in (select id from s21_machines);
       delete from public.forge_loto_procedures where asset_id in (select asset_id from s21_machines);
       delete from public.forge_corrective_actions where organization_id = '${ORG}' and action_number like '${TAG}%';
       delete from public.forge_asset_maintenance where asset_id in (select asset_id from s21_machines);
       delete from public.forge_asset_status_history where asset_id in (select asset_id from s21_machines);
       delete from public.forge_asset_activity where asset_id in (select asset_id from s21_machines);
       delete from public.forge_assets where id in (select asset_id from s21_machines);
       delete from public.forge_machine_inspection_items where organization_id = '${ORG}' and label like '${TAG}%';
       delete from public.forge_machine_settings where organization_id = '${ORG}';
       ${savedSettings ? `insert into public.forge_machine_settings select * from json_populate_record(null::public.forge_machine_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
       delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}');
       delete from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}';
       commit;`
    )
  }

  console.log('\nport-s21 machine safety database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
