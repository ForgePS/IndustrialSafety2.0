/**
 * Port slice 25 (Manufacturing Safety): database contract checks.
 * Numbering; a line saved with its machines in order, required courses and JSAs; hazard risk bands, the NIOSH lifting
 * values stored as the SQL functions and the rules library compute them, noise, and the refusals; startup checks
 * (pass, conditional, hold) and the line status they set, and a later check releasing a hold; crew training gaps
 * refused or recorded by the block_untrained_crew setting (restored after); safety stops holding the line and the
 * line released only when the stop is resumed by a manager; reviews needing an incident for an injury; changeover
 * lockout rules with a real LOTO procedure on a machine on the line; stop photos only in the line's folder; corrective
 * actions linked once; company guards, direct writes refused, and the append-only records; no access for anon or
 * signed-in users.
 * Run from the repo root: node --experimental-strip-types apps/web/tests/port-s25-manufacturing-db.cjs   (needs Docker)
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const rules = require(path.join(__dirname, '../src/lib/forgeManufacturingRules.ts'))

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

// Demo data: a husker with an approved LOTO procedure, a second machine without one, a forklift whose procedure is
// not on the line, a course with one trained and one untrained person, a JSA and an incident.
const HUSKER = '65000000-0000-4000-8000-000000001008'
const HUSKER_LOTO = '65000000-0000-4000-8000-000000002003'
const SORTER = '65000000-0000-4000-8000-000000001012'
const FORKLIFT = '20000000-0000-4000-8000-000000001001'
const FORKLIFT_LOTO = '20000000-0000-4000-8000-000000001201'
const HEARING = '65000000-0000-4000-8000-000000004005'
const TRAINED = '20000000-0000-4000-8000-000000000600'
const UNTRAINED = '60000000-0000-4000-8000-000000003001'
const JSA = '62000000-0000-4000-8000-000000003003'
const INCIDENT = '20000000-0000-4000-8000-000000000801'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S25 ${RUN}`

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

/** Run SQL as postgres (triggers fire) in its own transaction, rolled back; `workflow` turns the workflow flag on first. Returns 'ok' or the error. */
const asPostgres = (sql, workflow) => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: `begin; ${workflow ? "select set_config('forge.mfg_workflow', 'on', true);" : ''} ${sql}; rollback;`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const lineSave = (data, id = null) => rpc('forge_mfg_line_save', { ...actor, p_line_id: id, p_data: { location_id: LOCATION, line_type: 'processing', shifts: '2', ...data, name: data.name === '' ? '' : `${TAG} ${data.name}` } })
const hazardSave = (lineId, data, id = null) => rpc('forge_mfg_hazard_save', { ...actor, p_hazard_id: id, p_data: { line_id: lineId, description: 'Nip point at the rolls', severity: '3', likelihood: '3', controls: [], ...data } })
const startup = (lineId, answers, extra = {}) => rpc('forge_mfg_startup_check', { ...actor, p_line_id: lineId, p_data: { shift: '1', answers, crew: [], ...extra } })
const stopReport = (lineId, data, extra = {}) =>
  rpc('forge_mfg_report_stop', { ...actor, p_actor_user_id: extra.actor === undefined ? ADMIN : extra.actor, p_line_id: lineId, p_via: extra.via || 'app', p_data: { category: 'near_miss', description: `${TAG} stop`, ...data } })
const resume = (stopId, isManager, note = 'Guard refitted and tested') => rpc('forge_mfg_resume_stop', { ...actor, p_stop_id: stopId, p_note: note, p_is_manager: isManager })
const review = (stopId, data) => rpc('forge_mfg_review_stop', { ...actor, p_stop_id: stopId, p_data: data })
const changeover = (lineId, data) => rpc('forge_mfg_changeover', { ...actor, p_line_id: lineId, p_data: { to_product: 'Long grain', guards_restored: true, tools_removed: true, ...data } })
const line = async id => (await ok(rest('forge_mfg_lines', `id=eq.${id}&select=*`), 'line'))[0]
const one = async (table, id) => (await ok(rest(table, `id=eq.${id}&select=*`), table))[0]
const ALL_YES = Object.fromEntries(rules.MFG_STARTUP_CHECKLIST.map(item => [item.key, 'yes']))

/** A corrective action row made directly (test setup), returning its id. */
const capa = (org, title) =>
  psql(
    `begin; set local session_replication_role = replica;
     insert into public.forge_corrective_actions (organization_id, action_number, title, source_type) values ('${org}', '${TAG}-' || substr(md5(random()::text), 1, 6), '${title}', 'mfg_safety_stop') returning id;
     commit;`
  )
    .trim()
    .split(/\s+/)[0]

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const today = psql(`select public.forge_mfg_today('${ORG}');`).trim()
  const year = today.slice(0, 4)
  const savedSettings = psql(`select row_to_json(s) from public.forge_mfg_settings s where organization_id = '${ORG}';`).trim()
  let passed = 0
  const pass = label => {
    passed += 1
    console.log('ok - ' + label)
  }

  try {
    // -----------------------------------------------------------------------
    // Lines: numbering, machines in order, courses, JSAs, refusals
    // -----------------------------------------------------------------------
    await fails(lineSave({ name: 'No location', location_id: '' }), /Choose the location/, 'line needs a location')
    await fails(lineSave({ name: 'Other location', location_id: '40000000-0000-4000-8000-000000000300' }), /Choose the location/, 'line location in the company')
    await fails(lineSave({ name: '' }), /Name the line/, 'line needs a name')
    await fails(lineSave({ name: 'Retired machine', machines: [{ asset_id: '00000000-0000-4000-8000-000000000000' }] }), /machine on the line wasn't found/, 'unknown machine')
    await fails(lineSave({ name: 'Bad course', course_ids: ['00000000-0000-4000-8000-000000000000'] }), /required course wasn't found/, 'unknown course')

    const lineA = await ok(
      lineSave({ name: 'Husking', machines: [{ asset_id: SORTER, station: 'Sort' }, { asset_id: HUSKER, station: 'Husk' }], course_ids: [HEARING], jsa_ids: [JSA] }),
      'line A'
    )
    const lineB = await ok(lineSave({ name: 'Packing', machines: [{ asset_id: SORTER, station: 'Pack' }] }), 'line B')
    const [rowA, rowB] = [await line(lineA), await line(lineB)]

    assert.match(rowA.line_number, /^LN-\d{4}$/)
    assert.equal(Number(rowB.line_number.slice(3)), Number(rowA.line_number.slice(3)) + 1, 'line numbers run on')
    assert.equal(rowA.status, 'active')
    const machines = await ok(rest('forge_mfg_line_machines', `line_id=eq.${lineA}&select=asset_id,station,sort_order&order=sort_order`), 'machines')

    assert.deepEqual(
      machines.map(item => [item.asset_id, item.station, item.sort_order]),
      [
        [SORTER, 'Sort', 1],
        [HUSKER, 'Husk', 2]
      ]
    )
    assert.deepEqual((await ok(rest('forge_mfg_line_courses', `line_id=eq.${lineA}&select=course_id`), 'courses')).map(row => row.course_id), [HEARING])
    assert.deepEqual((await ok(rest('forge_mfg_line_jsas', `line_id=eq.${lineA}&select=jsa_id`), 'jsas')).map(row => row.jsa_id), [JSA])

    // Re-ordering keeps the given order; omitting the lists keeps them.
    await ok(lineSave({ name: 'Husking', machines: [{ asset_id: HUSKER, station: 'Husk' }, { asset_id: SORTER, station: 'Sort' }] }, lineA), 'reorder')
    assert.deepEqual((await ok(rest('forge_mfg_line_machines', `line_id=eq.${lineA}&select=asset_id&order=sort_order`), 'machines')).map(row => row.asset_id), [HUSKER, SORTER])
    assert.equal((await ok(rest('forge_mfg_line_courses', `line_id=eq.${lineA}&select=course_id`), 'courses')).length, 1, 'courses kept when not sent')
    await ok(lineSave({ name: 'Packing', idle: true }, lineB), 'idle')
    assert.equal((await line(lineB)).status, 'idle')
    await ok(lineSave({ name: 'Packing', idle: false }, lineB), 'running again')
    pass('lines: numbering, machines in order, courses and JSAs, idle, refusals')

    // -----------------------------------------------------------------------
    // Hazards: bands, NIOSH values matching SQL and the rules library, noise, refusals
    // -----------------------------------------------------------------------
    await fails(hazardSave(lineA, { category: 'nope' }), /Choose the kind of hazard/, 'category')
    await fails(hazardSave(lineA, { category: 'caught_in', description: 'x' }), /Describe the hazard/, 'description')
    await fails(hazardSave(lineA, { category: 'caught_in', severity: '6' }), /Rate severity and likelihood/, 'severity range')
    await fails(hazardSave(lineA, { category: 'caught_in', residual_severity: '2' }), /residual severity and likelihood, or neither/, 'residual pair')
    await fails(hazardSave(lineA, { category: 'caught_in', residual_severity: '4', residual_likelihood: '4', controls: [{ level: 'engineering', text: 'Guard' }] }), /can't be higher/, 'residual higher')
    await fails(hazardSave(lineA, { category: 'caught_in', residual_severity: '2', residual_likelihood: '2' }), /List the controls/, 'residual needs controls')
    await fails(hazardSave(lineA, { category: 'caught_in', controls: [{ level: 'wishful', text: 'Hope' }] }), /Each control needs its level/, 'control level')
    await fails(hazardSave(lineA, { category: 'caught_in', asset_id: FORKLIFT }), /machine isn't on this line/, 'machine on the line')
    await fails(hazardSave(lineA, { category: 'noise' }), /8-hour TWA noise level/, 'noise needs dBA')
    await fails(hazardSave(lineA, { category: 'ergonomic_lifting', lift_load_lb: '40', lift_h_in: '10' }), /lifting equation give/, 'lift inputs')
    await fails(hazardSave(lineA, { category: 'caught_in', reviewed_on: '2999-01-01' }), /review date can't be in the future/, 'review date')

    const nip = await ok(
      hazardSave(lineA, {
        category: 'caught_in',
        asset_id: HUSKER,
        station: 'Husk',
        severity: '4',
        likelihood: '4',
        controls: [
          { level: 'administrative', text: 'Do not reach in' },
          { level: 'ppe', text: 'Gloves' }
        ]
      }),
      'nip hazard'
    )
    const nipRow = await one('forge_mfg_hazards', nip)

    assert.match(nipRow.hazard_number, /^HZ-\d{4}$/)
    assert.equal(nipRow.status, 'open')
    assert.equal(psql(`select public.forge_mfg_risk_band(4, 4);`).trim(), rules.riskBand(4, 4))
    assert.equal(rules.riskBand(4, 4), 'high')
    assert.equal(rules.weakControlsOnly(nipRow.controls, rules.riskBand(nipRow.severity, nipRow.likelihood)), true, 'admin and PPE only on a high risk is flagged')
    const reviewDue = psql(`select ('${today}'::date + interval '12 months')::date;`).trim()

    assert.equal(nipRow.review_due_on, reviewDue, 'review due a year on (default 12 months)')

    // Lifts: the stored values match forge_mfg_niosh_rwl and the rules library, for several set-ups.
    const lifts = [
      { h: 10, v: 30, d: 10, a: 0, perMin: 1, duration: 'long', coupling: 'fair', load: 40 },
      { h: 16, v: 12, d: 30, a: 45, perMin: 4, duration: 'moderate', coupling: 'poor', load: 30 },
      { h: 20, v: 60, d: 25, a: 90, perMin: 0.2, duration: 'short', coupling: 'good', load: 15 },
      { h: 30, v: 30, d: 10, a: 0, perMin: 1, duration: 'long', coupling: 'fair', load: 20 }
    ]

    for (const lift of lifts) {
      const id = await ok(
        hazardSave(lineA, {
          category: 'ergonomic_lifting',
          description: `Lift ${lift.load} lb`,
          lift_load_lb: String(lift.load),
          lift_h_in: String(lift.h),
          lift_v_in: String(lift.v),
          lift_d_in: String(lift.d),
          lift_a_deg: String(lift.a),
          lift_per_min: String(lift.perMin),
          lift_duration: lift.duration,
          lift_coupling: lift.coupling
        }),
        'lift hazard'
      )
      const row = await one('forge_mfg_hazards', id)
      const sql = Number(psql(`select public.forge_mfg_niosh_rwl(${lift.h}, ${lift.v}, ${lift.d}, ${lift.a}, ${lift.perMin}, '${lift.duration}', '${lift.coupling}');`).trim())
      const js = rules.nioshRwl(lift)

      assert.equal(Number(row.lift_rwl_lb), sql, 'stored RWL is the SQL function')
      assert.equal(js.rwl, sql, `rules library RWL matches SQL for ${JSON.stringify(lift)}`)
      assert.equal(Number(row.lift_index), rules.liftingIndex(lift.load, js.rwl), 'lifting index matches')
    }
    const first = await ok(rest('forge_mfg_hazards', `line_id=eq.${lineA}&category=eq.ergonomic_lifting&select=lift_rwl_lb,lift_index&order=hazard_number&limit=1`), 'first lift')

    assert.deepEqual([Number(first[0].lift_rwl_lb), Number(first[0].lift_index)], [38.3, 1.04], 'the textbook lift: 38.3 lb, index 1.04')

    const noise = await ok(hazardSave(lineA, { category: 'noise', description: 'Husker roll noise', noise_twa_dba: '95', lift_load_lb: '40' }), 'noise hazard')
    const noiseRow = await one('forge_mfg_hazards', noise)

    assert.equal(Number(noiseRow.noise_twa_dba), 95)
    assert.equal(noiseRow.lift_load_lb, null, 'lift fields are kept only for lifting hazards')
    assert.equal(rules.noiseBand(95), 'over_pel')

    // A review with an engineering control and a residual rating controls the hazard.
    await ok(
      hazardSave(
        lineA,
        {
          category: 'caught_in',
          asset_id: HUSKER,
          severity: '4',
          likelihood: '4',
          residual_severity: '4',
          residual_likelihood: '1',
          controls: [
            { level: 'engineering', text: 'Interlocked roll guard' },
            { level: 'administrative', text: 'Do not reach in' }
          ]
        },
        nip
      ),
      'review'
    )
    const reviewed = await one('forge_mfg_hazards', nip)

    assert.equal(reviewed.status, 'controlled')
    assert.equal(rules.weakControlsOnly(reviewed.controls, 'high'), false)
    await fails(rpc('forge_mfg_hazard_close', { ...actor, p_hazard_id: noise, p_note: '' }), /Say why the hazard no longer exists/, 'close needs a note')
    await ok(rpc('forge_mfg_hazard_close', { ...actor, p_hazard_id: noise, p_note: 'Rolls replaced with a quiet type' }), 'close')
    await fails(hazardSave(lineA, { category: 'noise', noise_twa_dba: '80' }, noise), /closed hazard can't be changed/, 'closed hazard')
    pass('hazards: bands, NIOSH values matching SQL and the rules library, noise, review, close and refusals')

    // -----------------------------------------------------------------------
    // Startup checks: pass, conditional, hold, release, refusals, training gaps
    // -----------------------------------------------------------------------
    await fails(startup(lineB, ALL_YES, { shift: '3' }), /Choose the shift \(1 to 2\)/, 'shift range')
    await fails(startup(lineB, ALL_YES, { check_date: '2000-01-01' }), /today's shift/, 'date')
    await fails(startup(lineB, { ...ALL_YES, leaks: undefined }), /Answer every check/, 'every item')
    await fails(startup(lineB, { ...ALL_YES, guards: 'na' }), /can't be not applicable/, 'guards not n/a')
    await fails(startup(lineB, ALL_YES, { crew: ['00000000-0000-4000-8000-000000000000'] }), /crew member wasn't found/, 'crew in the company')

    const pass1 = await ok(startup(lineB, ALL_YES), 'pass')
    const passRow = await one('forge_mfg_startup_checks', pass1)

    assert.match(passRow.check_number, new RegExp(`^SC-${year}-\\d{5}$`))
    assert.equal(passRow.result, 'pass')
    assert.equal((await line(lineB)).last_startup_on, today)
    const conditional = await one('forge_mfg_startup_checks', await ok(startup(lineB, { ...ALL_YES, leaks: 'no', lighting: 'na' }), 'conditional'))

    assert.equal(conditional.result, 'conditional')
    assert.deepEqual(conditional.problems, ['There are hydraulic, air or fluid leaks.'])
    assert.equal((await line(lineB)).status, 'active', 'a conditional start keeps the line running')
    const held = await one('forge_mfg_startup_checks', await ok(startup(lineB, { ...ALL_YES, e_stops: 'no' }), 'hold'))

    assert.equal(held.result, 'hold')
    assert.equal(rules.evaluateStartup({ ...ALL_YES, e_stops: 'no' }).result, 'hold', 'rules library agrees')
    let rowNow = await line(lineB)

    assert.equal(rowNow.status, 'safety_hold')
    assert.match(rowNow.hold_reason, new RegExp(`^Startup check ${held.check_number} failed: An emergency stop failed its test\\.$`))
    assert.ok(rowNow.held_at)
    await fails(changeover(lineB, { energy_control: 'not_needed' }), /The line is on safety hold/, 'no changeover on hold')
    await ok(startup(lineB, ALL_YES), 're-check')
    rowNow = await line(lineB)
    assert.deepEqual([rowNow.status, rowNow.hold_reason, rowNow.held_at], ['active', null, null], 'a passing re-check releases the line')

    // Training: blocked by default, recorded as a problem when the setting allows it.
    const settingsNow = () => psql(`select block_untrained_crew from public.forge_mfg_settings_for('${ORG}');`).trim()

    assert.equal(settingsNow(), 't', 'untrained crew are blocked by default')
    await ok(startup(lineA, ALL_YES, { crew: [TRAINED] }), 'trained crew')
    await fails(startup(lineA, ALL_YES, { crew: [TRAINED, UNTRAINED] }), /Denise Carter has no current Hearing Conservation training for this line\./, 'untrained crew blocked')
    const gaps = await ok(rpc('forge_mfg_crew_gaps', { p_organization_id: ORG, p_line_id: lineA, p_personnel: [TRAINED, UNTRAINED] }), 'gaps')

    assert.deepEqual(
      gaps.map(gap => [gap.personnel_id, gap.course_id]),
      [[UNTRAINED, HEARING]]
    )
    await ok(rpc('forge_mfg_save_settings', { ...actor, p_data: { block_untrained_crew: false } }), 'allow untrained')
    const warned = await one('forge_mfg_startup_checks', await ok(startup(lineA, ALL_YES, { crew: [TRAINED, UNTRAINED] }), 'warned'))

    assert.equal(warned.result, 'conditional')
    assert.deepEqual(warned.problems, ['Denise Carter has no current Hearing Conservation training.'])
    assert.deepEqual([...warned.crew_personnel_ids].sort(), [TRAINED, UNTRAINED].sort())
    await ok(rpc('forge_mfg_save_settings', { ...actor, p_data: { block_untrained_crew: true } }), 'block again')
    assert.equal(settingsNow(), 't')
    pass('startup checks: pass, conditional, hold and release; refusals; training gaps blocked or recorded by the setting')

    // -----------------------------------------------------------------------
    // Safety stops: holding the line, manager release, review, incident, photos
    // -----------------------------------------------------------------------
    await fails(stopReport(lineB, { category: 'bad' }), /Choose why the line was stopped/, 'category')
    await fails(stopReport(lineB, { description: 'x' }), /Say what happened/, 'description')
    await fails(stopReport(lineB, {}, { actor: null, via: 'qr' }), /Give your name/, 'name without a login')
    await fails(stopReport(lineB, { occurred_at: '2000-01-01T00:00:00Z' }), /within the last 7 days/, 'time window')
    await fails(stopReport(lineB, { asset_id: HUSKER }), /machine isn't on this line/, 'machine on the line')

    const nearMiss = await ok(stopReport(lineB, { asset_id: SORTER }), 'near miss')
    const nearRow = await one('forge_mfg_safety_stops', nearMiss)

    assert.match(nearRow.stop_number, new RegExp(`^SS-${year}-\\d{5}$`))
    assert.deepEqual([nearRow.holds_line, nearRow.injury, nearRow.reported_via], [false, false, 'app'])
    assert.equal((await line(lineB)).status, 'active', 'a stop that does not hold leaves the line running')
    await ok(resume(nearMiss, false), 'operator resumes a non-holding stop')
    await fails(resume(nearMiss, true), /already resumed/, 'resume once')

    const qrStop = await ok(stopReport(lineB, { category: 'guard_bypass', stopped_by_name: `${TAG} visitor` }, { actor: null, via: 'qr' }), 'qr stop')
    const qrRow = await one('forge_mfg_safety_stops', qrStop)

    assert.deepEqual([qrRow.holds_line, qrRow.reported_via, qrRow.stopped_by_user_id, qrRow.stopped_by_name], [true, 'qr', null, `${TAG} visitor`])
    rowNow = await line(lineB)
    assert.equal(rowNow.status, 'safety_hold', 'a guard bypass holds the line')
    assert.equal(rowNow.hold_reason, `Safety stop ${qrRow.stop_number} is open.`)
    await ok(startup(lineB, ALL_YES), 'a passing check does not release a stop hold')
    assert.equal((await line(lineB)).status, 'safety_hold')
    await fails(resume(qrStop, false), /a manager must release it/, 'non-manager refused on a held stop')
    await fails(resume(qrStop, true, ''), /Say what was done/, 'resume note')
    await fails(review(qrStop, { root_cause: 'guarding', review_note: 'x' }), /Resume the line before reviewing/, 'review after resume')
    await ok(resume(qrStop, true), 'manager releases')
    rowNow = await line(lineB)
    assert.equal(rowNow.status, 'active', 'released')
    const resumedRow = await one('forge_mfg_safety_stops', qrStop)

    assert.equal(resumedRow.status, 'resumed')
    assert.equal(resumedRow.resumed_by, ADMIN)
    assert.ok(resumedRow.duration_minutes >= 0)
    await fails(review(qrStop, { root_cause: 'nope', review_note: 'Found' }), /Choose the root cause/, 'root cause')
    await fails(review(qrStop, { root_cause: 'guarding', review_note: '' }), /Say what was found/, 'findings')
    await ok(review(qrStop, { root_cause: 'guarding', review_note: 'Interlock was jumpered' }), 'review')
    await fails(review(qrStop, { root_cause: 'guarding', review_note: 'Again' }), /has been reviewed/, 'review once')

    const injury = await ok(stopReport(lineA, { category: 'unsafe_act', injury: true, description: `${TAG} cut hand` }), 'injury')

    assert.equal((await one('forge_mfg_safety_stops', injury)).holds_line, true, 'an injury holds the line')
    assert.equal((await line(lineA)).status, 'safety_hold')
    await ok(resume(injury, true, 'First aid given, guard checked'), 'release injury')
    await fails(review(injury, { root_cause: 'behavior', review_note: 'Reached past the guard' }), /Link the incident report for the injury first/, 'injury needs its incident')
    await fails(rpc('forge_mfg_link_incident', { ...actor, p_stop_id: injury, p_incident_id: '00000000-0000-4000-8000-000000000000' }), /Incident not found/, 'unknown incident')
    await ok(rpc('forge_mfg_link_incident', { ...actor, p_stop_id: injury, p_incident_id: INCIDENT }), 'link incident')
    await fails(rpc('forge_mfg_link_incident', { ...actor, p_stop_id: injury, p_incident_id: INCIDENT }), /already linked/, 'link once')
    await ok(review(injury, { root_cause: 'behavior', review_note: 'Reached past the guard' }), 'review injury')

    const prefix = `${ORG}/lines/${lineB}/`

    await fails(rpc('forge_mfg_add_stop_photo', { ...actor, p_stop_id: nearMiss, p_path: `${ORG}/lines/${lineA}/a.jpg` }), /Invalid photo path/, 'photo of another line')
    await fails(rpc('forge_mfg_add_stop_photo', { ...actor, p_stop_id: nearMiss, p_path: `${prefix}../x.jpg` }), /Invalid photo path/, 'no climbing out of the folder')
    await ok(rpc('forge_mfg_add_stop_photo', { ...actor, p_stop_id: nearMiss, p_path: `${prefix}one` }), 'photo')
    await fails(rpc('forge_mfg_add_stop_photo', { ...actor, p_stop_id: nearMiss, p_path: `${prefix}one` }), /already has 10 photos/, 'no duplicate photo')
    assert.deepEqual((await one('forge_mfg_safety_stops', nearMiss)).photo_paths, [`${prefix}one`])
    pass('safety stops: holds, manager release, review with root cause, incident before an injury review, photos in the line folder')

    // -----------------------------------------------------------------------
    // Changeovers: lockout rules with a real LOTO procedure on the line
    // -----------------------------------------------------------------------
    await fails(changeover(lineA, { energy_control: 'not_needed' }), /have LOTO procedures: record lockout or the minor servicing exception/, 'lockout needed')
    await fails(changeover(lineA, { energy_control: 'loto' }), /Choose the LOTO procedure used/, 'procedure needed')
    await fails(changeover(lineA, { energy_control: 'loto', loto_procedure_id: FORKLIFT_LOTO }), /isn't for a machine on this line/, 'procedure from another machine')
    await fails(changeover(lineA, { energy_control: 'minor_servicing', alternative_protection: 'no' }), /alternative protection/, 'minor servicing protection')
    await fails(changeover(lineA, { energy_control: 'loto', loto_procedure_id: HUSKER_LOTO, guards_restored: false }), /Guards must be back in place/, 'guards back')
    await fails(changeover(lineA, { energy_control: 'loto', loto_procedure_id: HUSKER_LOTO, to_product: '' }), /changes over to/, 'to product')
    await fails(changeover(lineA, { energy_control: 'loto', loto_procedure_id: HUSKER_LOTO, changed_on: '2999-01-01' }), /can't be in the future/, 'date')
    await fails(changeover(lineA, { energy_control: 'skip' }), /Say how hazardous energy was controlled/, 'control')
    const lotoCo = await one('forge_mfg_changeovers', await ok(changeover(lineA, { energy_control: 'loto', loto_procedure_id: HUSKER_LOTO, from_product: 'Medium grain', first_piece_ok: true }), 'loto changeover'))

    assert.match(lotoCo.changeover_number, new RegExp(`^CO-${year}-\\d{5}$`))
    assert.deepEqual([lotoCo.energy_control, lotoCo.loto_procedure_id, lotoCo.first_piece_ok, lotoCo.completed_by_user_id], ['loto', HUSKER_LOTO, true, ADMIN])
    const minor = await one('forge_mfg_changeovers', await ok(changeover(lineA, { energy_control: 'minor_servicing', alternative_protection: 'Setup mode with hold-to-run jog and guard closed' }), 'minor'))

    assert.equal(minor.loto_procedure_id, null)
    assert.equal(minor.alternative_protection, 'Setup mode with hold-to-run jog and guard closed')
    assert.equal(rules.changeoverProblems({ energy_control: 'not_needed', lineHasLoto: true, guards_restored: true, tools_removed: true, to_product: 'x' }).length > 0, true, 'rules library agrees')
    await ok(changeover(lineB, { energy_control: 'not_needed' }), 'no LOTO on line B: not needed is fine')
    pass('changeovers: lockout or minor servicing on a line with LOTO, procedure limited to the line, guards and tools, refusals')

    // -----------------------------------------------------------------------
    // Corrective actions linked once
    // -----------------------------------------------------------------------
    const capaA = capa(ORG, `${TAG} stop capa`)
    const capaB = capa(ORG, `${TAG} check capa`)
    const otherCapa = capa(OTHER_ORG, `${TAG} other`)

    await fails(rpc('forge_mfg_link_capa', { ...actor, p_kind: 'safety_stop', p_subject_id: injury, p_capa_id: otherCapa }), /Corrective action not found/, 'other company capa')
    await ok(rpc('forge_mfg_link_capa', { ...actor, p_kind: 'safety_stop', p_subject_id: injury, p_capa_id: capaA }), 'link stop capa')
    await fails(rpc('forge_mfg_link_capa', { ...actor, p_kind: 'safety_stop', p_subject_id: injury, p_capa_id: capaB }), /already linked/, 'once')
    await fails(rpc('forge_mfg_link_capa', { ...actor, p_kind: 'startup_check', p_subject_id: pass1, p_capa_id: capaB }), /doesn't need one/, 'not for a passed check')
    await ok(rpc('forge_mfg_link_capa', { ...actor, p_kind: 'startup_check', p_subject_id: held.id, p_capa_id: capaB }), 'held check capa')
    await fails(rpc('forge_mfg_link_capa', { ...actor, p_kind: 'hazard', p_subject_id: noise, p_capa_id: capaB }), /doesn't need one/, 'not for a closed hazard')
    await fails(rpc('forge_mfg_link_capa', { ...actor, p_kind: 'machine', p_subject_id: noise, p_capa_id: capaB }), /Unknown record/, 'kind')
    assert.equal((await one('forge_mfg_startup_checks', held.id)).capa_id, capaB, 'a startup check takes its corrective action')
    pass('corrective actions: linked once, not to passed checks or closed hazards, same company')

    // -----------------------------------------------------------------------
    // Retiring a line
    // -----------------------------------------------------------------------
    const openStop = await ok(stopReport(lineB, {}), 'open stop')

    await fails(rpc('forge_mfg_line_archive', { ...actor, p_line_id: lineB, p_note: 'Gone' }), /Resume or close the open safety stops first/, 'open stops block retiring')
    await ok(resume(openStop, true), 'resume')
    await fails(rpc('forge_mfg_line_archive', { ...actor, p_line_id: lineB, p_note: '' }), /Say why the line is retired/, 'note')
    await ok(rpc('forge_mfg_line_archive', { ...actor, p_line_id: lineB, p_note: 'Packing moved' }), 'retire')
    assert.equal((await line(lineB)).status, 'archived')
    await fails(startup(lineB, ALL_YES), /Line not found/, 'no checks on a retired line')
    await fails(stopReport(lineB, {}), /Line not found/, 'no stops on a retired line')
    pass('a line retires only with no open stops, then takes no more records')

    // -----------------------------------------------------------------------
    // Guards: workflow only, append-only records, one company
    // -----------------------------------------------------------------------
    const direct = /only through the Manufacturing Safety workflow/

    assert.match(asPostgres(`insert into public.forge_mfg_lines (organization_id, line_number, location_id, name) values ('${ORG}', 'LN-9999', '${LOCATION}', 'x')`), direct)
    assert.match(asPostgres(`update public.forge_mfg_lines set name = 'x' where id = '${lineA}'`), direct)
    assert.match(asPostgres(`update public.forge_mfg_hazards set description = 'x' where id = '${nip}'`), direct)
    assert.match(asPostgres(`delete from public.forge_mfg_line_machines where line_id = '${lineA}'`), direct)
    assert.match(asPostgres(`insert into public.forge_mfg_settings (organization_id) values ('${OTHER_ORG}')`), direct)
    assert.match(asPostgres(`update public.forge_mfg_lines set name = 'x' where id = '${lineA}'`, true), /^ok$/, 'the workflow flag lets a line change')
    assert.match(asPostgres(`update public.forge_mfg_changeovers set notes = 'x' where id = '${lotoCo.id}'`, true), /This record can't be changed/)
    assert.match(asPostgres(`update public.forge_mfg_activity set message = 'x' where line_id = '${lineA}'`, true), /This record can't be changed/)
    assert.match(asPostgres(`update public.forge_mfg_startup_checks set answers = '{}'::jsonb where id = '${pass1}'`, true), /A startup check can't be changed; record a new one/)
    assert.match(asPostgres(`delete from public.forge_mfg_startup_checks where id = '${pass1}'`, true), /Manufacturing safety records are kept/)
    assert.match(asPostgres(`delete from public.forge_mfg_lines where id = '${lineA}'`, true), /Manufacturing safety records are kept/)
    assert.match(asPostgres(`update public.forge_mfg_safety_stops set description = 'x' where id = '${injury}'`, true), /A reported stop can't be changed/)
    assert.match(asPostgres(`update public.forge_mfg_safety_stops set status = 'resumed' where id = '${injury}'`, true), /A reviewed stop stays reviewed/)
    assert.match(asPostgres(`update public.forge_mfg_safety_stops set capa_id = '${otherCapa}' where id = '${nearMiss}'`, true), /same company/)
    assert.match(asPostgres(`insert into public.forge_mfg_hazards (organization_id, line_id, hazard_number, category, description, severity, likelihood) values ('${OTHER_ORG}', '${lineA}', 'HZ-9999', 'other', 'xxx', 1, 1)`, true), /same company/)
    pass('guards: direct writes refused, startup checks, changeovers and activity append-only, stops keep what was reported, one company')

    // -----------------------------------------------------------------------
    // No direct access for anon or signed-in users
    // -----------------------------------------------------------------------
    const tables = ['forge_mfg_settings', 'forge_mfg_lines', 'forge_mfg_line_machines', 'forge_mfg_line_courses', 'forge_mfg_line_jsas', 'forge_mfg_hazards', 'forge_mfg_startup_checks', 'forge_mfg_safety_stops', 'forge_mfg_changeovers', 'forge_mfg_activity', 'forge_mfg_notice_log']

    for (const table of tables) {
      const asUser = await rest(table, 'select=id&limit=1', { token: user.access_token })
      const asAnon = await rest(table, 'select=id&limit=1', { token: ANON_KEY })

      assert.ok(asUser.status >= 400 || (Array.isArray(asUser.data) && asUser.data.length === 0), table + ' is closed to signed-in users')
      assert.ok(asAnon.status >= 400 || (Array.isArray(asAnon.data) && asAnon.data.length === 0), table + ' is closed to anon')
    }
    await fails(rpc('forge_mfg_report_stop', { ...actor, p_actor_user_id: USER, p_line_id: lineA, p_via: 'app', p_data: { category: 'near_miss', description: 'xxx' } }, { token: user.access_token }), /permission denied|not find/, 'rpc as user')
    await fails(rpc('forge_mfg_add_stop_photo', { ...actor, p_stop_id: nearMiss, p_path: `${prefix}two` }, { token: ANON_KEY }), /permission denied|not find/, 'rpc as anon')
    await fails(rpc('forge_mfg_stop_photo_prefix', { p_organization_id: ORG, p_line_id: lineA }, { token: ANON_KEY }), /permission denied|not find/, 'prefix as anon')
    assert.equal(psql(`select public from storage.buckets where id = 'forge-manufacturing';`).trim(), 'f')
    assert.match(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_qr_codes_target_type_check';`), /mfg_line/, 'QR codes may point at a line')
    pass('no direct access for anon or signed-in users; private photo bucket; QR target type')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s25_lines on commit drop as select id from public.forge_mfg_lines where organization_id = '${ORG}' and name like '${TAG}%';
       delete from public.forge_mfg_activity where line_id in (select id from s25_lines);
       delete from public.forge_mfg_notice_log where subject_id in (select id from s25_lines) or subject_id in (select id from public.forge_mfg_hazards where line_id in (select id from s25_lines)) or subject_id in (select id from public.forge_mfg_safety_stops where line_id in (select id from s25_lines));
       delete from public.forge_mfg_changeovers where line_id in (select id from s25_lines);
       delete from public.forge_mfg_safety_stops where line_id in (select id from s25_lines);
       delete from public.forge_mfg_startup_checks where line_id in (select id from s25_lines);
       delete from public.forge_mfg_hazards where line_id in (select id from s25_lines);
       delete from public.forge_mfg_line_machines where line_id in (select id from s25_lines);
       delete from public.forge_mfg_line_courses where line_id in (select id from s25_lines);
       delete from public.forge_mfg_line_jsas where line_id in (select id from s25_lines);
       delete from public.forge_mfg_lines where id in (select id from s25_lines);
       delete from public.forge_corrective_actions where organization_id in ('${ORG}', '${OTHER_ORG}') and action_number like '${TAG}%';
       delete from public.forge_mfg_settings where organization_id = '${ORG}';
       ${savedSettings ? `insert into public.forge_mfg_settings select * from json_populate_record(null::public.forge_mfg_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
       commit;`
    )
  }

  const left = psql(`select count(*) from public.forge_mfg_lines where organization_id = '${ORG}' and name like '${TAG}%';`).trim()

  assert.equal(left, '0', 'clean-up removed the test lines')
  assert.equal(psql(`select count(*) from public.forge_mfg_settings where organization_id = '${ORG}';`).trim(), savedSettings ? '1' : '0', 'settings restored')
  console.log(`\nport-s25 manufacturing safety database checks passed (${passed})`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
