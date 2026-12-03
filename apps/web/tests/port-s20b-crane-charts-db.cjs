/**
 * Port slice 20 follow-up (load charts and tandem lifts): database contract checks.
 * Load charts (name, at least two points, capacities within the crane's rating and never rising with radius, radius
 * within the crane's maximum, one name per crane); the conservative reading (next listed radius at or beyond, never
 * interpolated; off the chart is a problem); a lift plan with a chart takes its capacity from the chart whatever was
 * typed; a chart on a submitted or approved plan can't change or be archived; tandem lifts (second crane, share of the
 * hook load, each crane's own deductions, capacity and the tandem limit, second operator, always critical, both cranes
 * shift-inspected before completion, snapshots); the chart reading by company setting (interpolated or next listed
 * radius) less each chart's deductions; personnel lifts (OSHA 1926.1431: platform, proof test, 50% limit, pre-lift
 * meeting and trial lift on the day); guards and no direct access.
 * Run: node apps/web/tests/port-s20b-crane-charts-db.cjs   (needs Docker for the local database)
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
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S20B ${RUN}`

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
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })
const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10)
const dbToday = () => psql(`select public.forge_crane_today('${ORG}');`).trim()

const createCrane = data => ok(rpc('forge_crane_create', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: data }), 'create crane ' + data.name)
const saveChart = (chartId, craneId, data, points) =>
  rpc('forge_crane_load_chart_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_load_chart_id: chartId, p_crane_id: craneId, p_data: data, p_points: points })
const archiveChart = (chartId, archive) => rpc('forge_crane_load_chart_archive', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_load_chart_id: chartId, p_archive: archive })
const chartCapacity = async (chartId, radius) => {
  const value = await ok(rpc('forge_crane_chart_capacity', { p_load_chart_id: chartId, p_radius_ft: radius }), 'chart capacity')

  return value === null ? null : Number(value)
}
const savePlan = (planId, data, rigging) => rpc('forge_lift_plan_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_lift_plan_id: planId, p_data: data, p_rigging: rigging })
const evaluate = planId => ok(rpc('forge_lift_plan_evaluate', { p_organization_id: ORG, p_lift_plan_id: planId }), 'evaluate')
const transition = (planId, action, note = null, actor = ADMIN) =>
  rpc('forge_lift_plan_transition', { p_organization_id: ORG, p_lift_plan_id: planId, p_actor_user_id: actor, p_action: action, p_note: note })
const planRow = async id => (await ok(rest('forge_lift_plans', `id=eq.${id}&select=*`), 'plan'))[0]

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const today = dbToday()
  // Crew qualification is covered by the slice 20 checks; switch it off here and put the company's settings back at the end.
  const savedSettings = psql(`select row_to_json(s) from public.forge_crane_settings s where organization_id = '${ORG}';`).trim()

  psql(`delete from public.forge_crane_settings where organization_id = '${ORG}';
    insert into public.forge_crane_settings (organization_id, require_qualified_crew) values ('${ORG}', false);`)

  const person = first => insert('forge_personnel', { organization_id: ORG, first_name: first, last_name: TAG, employment_status: 'active', location_id: LOCATION }, 'personnel ' + first)
  const [opA, opB, rigger, director] = [await person('Ana'), await person('Bo'), await person('Rigo'), await person('Dee')]

  try {
    // -----------------------------------------------------------------------
    // Load charts
    // -----------------------------------------------------------------------
    const mobileId = await createCrane({ name: `${TAG} RT crane`, location_id: LOCATION, crane_type: 'rough_terrain', rated_capacity_lb: 60000, max_radius_ft: 100, boom_length_ft: 110, periodic_inspected_on: isoDay(-100) })
    const otherId = await createCrane({ name: `${TAG} Other RT`, location_id: LOCATION, crane_type: 'rough_terrain', rated_capacity_lb: 40000, periodic_inspected_on: isoDay(-100) })
    const points = [
      { radius_ft: 10, capacity_lb: 60000 },
      { radius_ft: 20, capacity_lb: 40000 },
      { radius_ft: 30, capacity_lb: 28000 },
      { radius_ft: 40, capacity_lb: 20000 },
      { radius_ft: 60, capacity_lb: 11000 }
    ]
    const chartData = { name: 'Main boom 70 ft, full counterweight, outriggers fully extended', boom_length_ft: 70, counterweight_lb: 12000, outriggers: 'Fully extended', notes: 'Chart 4-2, page 12' }

    await fails(saveChart(null, mobileId, { ...chartData, name: ' ' }, points), /Name the configuration/, 'no name')
    await fails(saveChart(null, mobileId, chartData, points.slice(0, 1)), /at least two/, 'one point')
    await fails(saveChart(null, mobileId, chartData, [...points, { radius_ft: 5, capacity_lb: 70000 }]), /more than the crane's rated capacity \(60,000 lb\)/, 'above rating')
    await fails(saveChart(null, mobileId, chartData, [...points, { radius_ft: 50, capacity_lb: 25000 }]), /can't go up as the radius gets longer/, 'rising capacity')
    await fails(saveChart(null, mobileId, chartData, [...points, { radius_ft: 30, capacity_lb: 27000 }]), /listed twice/, 'duplicate radius')
    await fails(saveChart(null, mobileId, chartData, [...points, { radius_ft: 120, capacity_lb: 5000 }]), /beyond the crane's maximum \(100 ft\)/, 'beyond max radius')
    await fails(saveChart(null, mobileId, chartData, [{ radius_ft: 10, capacity_lb: 0 }, ...points.slice(1)]), /above zero/, 'zero capacity')

    const chartId = await ok(saveChart(null, mobileId, chartData, points), 'chart')
    const otherChartId = await ok(saveChart(null, otherId, { name: 'Main boom' }, [{ radius_ft: 10, capacity_lb: 40000 }, { radius_ft: 50, capacity_lb: 8000 }]), 'other chart')

    await fails(saveChart(null, mobileId, { name: chartData.name.toUpperCase() }, points), /already has a load chart named/, 'same name')
    assert.equal(await chartCapacity(chartId, 25), 28000, 'between points: the next listed radius')
    assert.equal(await chartCapacity(chartId, 30), 28000, 'on a point')
    assert.equal(await chartCapacity(chartId, 10), 60000, 'minimum radius')
    assert.equal(await chartCapacity(chartId, 8), null, 'inside the minimum radius')
    assert.equal(await chartCapacity(chartId, 65), null, 'beyond the chart')

    const chart = (await ok(rest('forge_crane_load_charts', `id=eq.${chartId}&select=*,forge_crane_load_chart_points(radius_ft,capacity_lb)`), 'chart row'))[0]

    assert.equal(chart.forge_crane_load_chart_points.length, 5)
    assert.equal(chart.outriggers, 'Fully extended')
    const activity = await ok(rest('forge_crane_activity', `crane_id=eq.${mobileId}&action=eq.load_chart&select=message`), 'activity')

    assert.ok(activity.some(row => /Load chart added: Main boom 70 ft/.test(row.message)))

    // Direct writes are refused.
    await fails(rest('forge_crane_load_chart_points', `load_chart_id=eq.${chartId}`, { method: 'PATCH', body: { capacity_lb: 99999 } }), /workflow/, 'edit points directly')
    await fails(rest('forge_crane_load_chart_points', `load_chart_id=eq.${chartId}`, { method: 'DELETE' }), /can't be deleted/, 'delete points directly')
    await fails(rest('forge_crane_load_charts', `id=eq.${chartId}`, { method: 'DELETE' }), /can't be deleted/, 'delete chart')
    console.log('ok - load charts: name, points, rating, falling capacity, max radius, one name per crane, conservative reading, workflow only')

    // -----------------------------------------------------------------------
    // A lift plan reads the chart
    // -----------------------------------------------------------------------
    const beam = await insert('forge_rigging_items', { organization_id: ORG, location_id: LOCATION, tag_number: `${TAG}-SB1`, item_type: 'spreader_beam', category: 'below_hook', wll_lb: 40000, last_inspected_on: isoDay(-30) }, 'beam')
    const shackle = await insert('forge_rigging_items', { organization_id: ORG, location_id: LOCATION, tag_number: `${TAG}-SH1`, item_type: 'shackle', category: 'hardware', wll_lb: 40000, last_inspected_on: isoDay(-30) }, 'shackle')
    const rigging = [{ rigging_item_id: beam.id }, { rigging_item_id: shackle.id, share: 'full' }]
    const base = {
      title: `${TAG} Set rooftop unit`,
      crane_id: mobileId,
      load_chart_id: chartId,
      lift_date: today,
      load_description: 'Rooftop unit',
      load_weight_lb: 10000,
      weight_source: 'manufacturer',
      rigging_weight_lb: 200,
      deductions_lb: 800,
      radius_ft: 25,
      capacity_at_radius_lb: 99999,
      operator_personnel_id: opA.id,
      rigger_personnel_id: rigger.id
    }

    await fails(savePlan(null, { ...base, load_chart_id: otherChartId }, rigging), /not for the crane chosen/, 'chart of another crane')
    const planId = await ok(savePlan(null, base, rigging), 'plan with chart')

    assert.equal(Number((await planRow(planId)).capacity_at_radius_lb), 28000, 'the chart decides the capacity')
    let verdict = await evaluate(planId)

    assert.deepEqual(verdict.problems, [])
    assert.equal(Number(verdict.capacity_lb), 28000)
    assert.equal(Number(verdict.percent_capacity), 39.3)
    assert.equal(verdict.category, 'standard')

    await ok(savePlan(planId, { ...base, radius_ft: 65 }, rigging), 'beyond the chart')
    verdict = await evaluate(planId)
    assert.ok(verdict.problems.includes('The radius (65 ft) is beyond the load chart "Main boom 70 ft, full counterweight, outriggers fully extended" (up to 60 ft).'), JSON.stringify(verdict.problems))
    assert.equal((await planRow(planId)).capacity_at_radius_lb, null)
    await ok(savePlan(planId, { ...base, radius_ft: 8 }, rigging), 'inside the minimum radius')
    verdict = await evaluate(planId)
    assert.ok(verdict.problems.some(text => /inside the minimum radius of the load chart .* \(10 ft\)/.test(text)), JSON.stringify(verdict.problems))
    await ok(savePlan(planId, { ...base, radius_ft: null }, rigging), 'no radius')
    verdict = await evaluate(planId)
    assert.ok(verdict.problems.includes('Enter the lift radius.'))
    assert.ok(verdict.problems.includes('Enter the lift radius to read the load chart.'))
    await ok(savePlan(planId, { ...base, load_chart_id: null, capacity_at_radius_lb: null }, rigging), 'no chart, no capacity')
    verdict = await evaluate(planId)
    assert.ok(verdict.problems.includes("Choose a load chart, or enter the crane's rated capacity for this configuration and radius."))
    await ok(savePlan(planId, { ...base, load_chart_id: null, capacity_at_radius_lb: 30000 }, rigging), 'typed capacity still allowed')
    verdict = await evaluate(planId)
    assert.deepEqual(verdict.problems, [])
    assert.equal(Number(verdict.capacity_lb), 30000)

    // A chart on a submitted plan is frozen.
    await ok(savePlan(planId, { ...base, load_weight_lb: 22000 }, rigging), 'critical by percent')
    verdict = await evaluate(planId)
    assert.equal(Number(verdict.percent_capacity), 82.1)
    assert.equal(verdict.category, 'critical')
    await ok(savePlan(planId, base, rigging), 'back to standard')
    await ok(transition(planId, 'submit'), 'submit')
    const plan = await planRow(planId)

    await fails(saveChart(chartId, mobileId, chartData, points.slice(1)), new RegExp(`on a submitted or approved lift plan \\(${plan.plan_number}\\)`), 'edit chart in use')
    await fails(archiveChart(chartId, true), /on a submitted or approved lift plan/, 'archive chart in use')
    await ok(transition(planId, 'return', 'Recheck the radius'), 'return to draft')
    await ok(archiveChart(chartId, true), 'archive')
    verdict = await evaluate(planId)
    assert.ok(verdict.problems.some(text => /is archived\. Choose a current chart for the crane\./.test(text)), JSON.stringify(verdict.problems))
    await fails(saveChart(chartId, mobileId, chartData, points), /archived/, 'edit an archived chart')
    await ok(archiveChart(chartId, false), 'restore')
    await ok(saveChart(chartId, mobileId, chartData, [...points.slice(0, 2), { radius_ft: 30, capacity_lb: 26000 }, ...points.slice(3)]), 'chart corrected')
    verdict = await evaluate(planId)
    assert.equal(Number(verdict.capacity_lb), 26000, 'evaluate reads the chart as it is now')
    console.log('ok - lift plan with a chart: capacity from the chart, off-chart radius, typed capacity without a chart, chart frozen while submitted, archive / restore')

    // -----------------------------------------------------------------------
    // Tandem lifts
    // -----------------------------------------------------------------------
    const bayA = await createCrane({ name: `${TAG} Bay A bridge`, location_id: LOCATION, crane_type: 'overhead_bridge', rated_capacity_lb: 20000, span_ft: 60, periodic_inspected_on: isoDay(-100) })
    const bayB = await createCrane({ name: `${TAG} Bay B bridge`, location_id: LOCATION, crane_type: 'overhead_bridge', rated_capacity_lb: 20000, span_ft: 60, periodic_inspected_on: isoDay(-100) })
    const tandem = {
      title: `${TAG} Turn press bed`,
      crane_id: bayA,
      capacity_at_radius_lb: 20000,
      deductions_lb: 300,
      secondary_crane_id: bayB,
      secondary_capacity_at_radius_lb: 20000,
      secondary_deductions_lb: 200,
      primary_share_percent: 50,
      secondary_operator_personnel_id: opB.id,
      lift_date: today,
      load_description: 'Press bed, 30 ft long',
      load_weight_lb: 24000,
      weight_source: 'scale',
      rigging_weight_lb: 400,
      operator_personnel_id: opA.id,
      rigger_personnel_id: rigger.id,
      director_personnel_id: director.id,
      steps: '1. Rig both ends\n2. Lift together on the director’s signal\n3. Set'
    }

    await fails(savePlan(null, { ...tandem, secondary_crane_id: bayA }, rigging), /different crane/, 'same crane twice')
    await fails(savePlan(null, { ...tandem, primary_share_percent: 100 }, rigging), /between 1% and 99%/, 'share out of range')
    const tandemId = await ok(savePlan(null, tandem, rigging), 'tandem plan')

    assert.equal((await planRow(tandemId)).multi_crane, true, 'a second crane makes it multi-crane')
    verdict = await evaluate(tandemId)
    assert.deepEqual(verdict.problems, [])
    assert.equal(verdict.tandem, true)
    assert.equal(Number(verdict.primary_gross_lb), 12500, '24,400 / 2 + 300')
    assert.equal(Number(verdict.secondary_gross_lb), 12400, '24,400 / 2 + 200')
    assert.equal(Number(verdict.gross_load_lb), 24900)
    assert.equal(Number(verdict.percent_capacity), 62.5)
    assert.equal(Number(verdict.secondary_percent_capacity), 62)
    assert.equal(verdict.category, 'critical')
    assert.deepEqual(verdict.critical_reasons, ['More than one crane'])

    await ok(savePlan(tandemId, { ...tandem, primary_share_percent: 70 }, rigging), 'uneven share')
    verdict = await evaluate(tandemId)
    assert.ok(verdict.problems.includes("In a tandem lift each crane may carry at most 75% of its capacity. The crane's share is 86.9%."), JSON.stringify(verdict.problems))
    assert.ok(verdict.critical_reasons.includes('86.9% of capacity (critical from 75%)'))
    await ok(savePlan(tandemId, { ...tandem, primary_share_percent: 20 }, rigging), 'share the other way')
    verdict = await evaluate(tandemId)
    assert.ok(verdict.problems.some(text => /The second crane's share is 98.6%\./.test(text)), JSON.stringify(verdict.problems))
    await ok(savePlan(tandemId, { ...tandem, load_weight_lb: 40000 }, rigging), 'too heavy for both')
    verdict = await evaluate(tandemId)
    assert.ok(verdict.problems.includes("The crane's share is 102.5% of the crane's capacity at that radius. More than 100% is never allowed."), JSON.stringify(verdict.problems))
    await ok(savePlan(tandemId, { ...tandem, secondary_operator_personnel_id: null }, rigging), 'no second operator')
    verdict = await evaluate(tandemId)
    assert.ok(verdict.problems.includes("Name the second crane's operator."))
    await ok(savePlan(tandemId, { ...tandem, secondary_operator_personnel_id: opA.id }, rigging), 'one operator for both')
    verdict = await evaluate(tandemId)
    assert.ok(verdict.problems.includes('Each crane needs its own operator.'))
    await ok(savePlan(tandemId, { ...tandem, secondary_capacity_at_radius_lb: null }, rigging), 'no second capacity')
    verdict = await evaluate(tandemId)
    assert.ok(verdict.problems.includes("Choose a load chart, or enter the second crane's rated capacity for this configuration and radius."))
    await ok(savePlan(tandemId, { ...tandem, secondary_crane_id: null, multi_crane: true }, rigging), 'multi-crane without the second crane')
    verdict = await evaluate(tandemId)
    assert.ok(verdict.problems.includes('Choose the second crane for a multi-crane lift.'))
    let row = await planRow(tandemId)

    assert.equal(row.secondary_operator_personnel_id, null, 'second crane fields cleared with the second crane')
    assert.equal(row.primary_share_percent, null)

    // Workflow: submit snapshots both cranes; completion needs both shift inspections.
    await ok(savePlan(tandemId, tandem, rigging), 'tandem again')
    await ok(transition(tandemId, 'submit'), 'submit tandem')
    row = await planRow(tandemId)
    assert.equal(Number(row.primary_gross_lb), 12500)
    assert.equal(Number(row.secondary_gross_lb), 12400)
    assert.equal(Number(row.secondary_percent_capacity), 62)
    assert.equal(row.category, 'critical')
    await fails(transition(tandemId, 'approve'), /someone other than its planner/, 'self-approve critical')
    await ok(transition(tandemId, 'approve', null, USER), 'approve')

    const items = (await ok(rest('forge_crane_inspection_items', `or=(organization_id.is.null,organization_id.eq.${ORG})&archived_at=is.null&kind=eq.frequent&select=id,crane_groups`), 'items')).filter(
      item => !item.crane_groups || item.crane_groups.includes('overhead')
    )
    const shift = (craneId, personId) =>
      ok(
        rpc('forge_crane_record_inspection', {
          p_organization_id: ORG,
          p_crane_id: craneId,
          p_kind: 'frequent',
          p_actor_user_id: ADMIN,
          p_inspector_personnel_id: personId,
          p_inspector_name: null,
          p_inspected_on: null,
          p_answers: items.map(item => ({ item_id: item.id, answer: 'ok' })),
          p_notes: null,
          p_inspector_company: null,
          p_certificate_number: null,
          p_source: 'app',
          p_qr_code_id: null
        }),
        'shift inspection'
      )

    await fails(transition(tandemId, 'complete'), /shift inspection of the crane today/, 'no inspections')
    await shift(bayA, opA.id)
    await fails(transition(tandemId, 'complete'), /shift inspection of the second crane today/, 'second crane not inspected')
    await shift(bayB, opB.id)
    await ok(transition(tandemId, 'complete', 'Set without incident'), 'complete')
    const secondLog = await ok(rest('forge_crane_activity', `crane_id=eq.${bayB}&action=eq.lift&select=message`), 'second crane log')

    assert.ok(secondLog.some(line => /Tandem lift LP-.* completed \(second crane\)/.test(line.message)))
    console.log('ok - tandem lifts: second crane, share of the load, own deductions, tandem limit, second operator, always critical, both shift inspections, snapshots')

    // -----------------------------------------------------------------------
    // Chart reading: the company's interpolation setting and each chart's deductions
    // -----------------------------------------------------------------------
    const reading = (id, radius) => ok(rpc('forge_crane_chart_reading', { p_load_chart_id: id, p_radius_ft: radius }), 'chart reading')

    let read = await reading(chartId, 25)

    assert.equal(read.method, 'next_radius')
    assert.equal(Number(read.capacity_lb), 26000, 'off by default: the next listed radius')
    psql(`update public.forge_crane_settings set chart_interpolation = true where organization_id = '${ORG}';`)
    read = await reading(chartId, 25)
    assert.equal(read.method, 'interpolated')
    assert.equal(Number(read.listed_lb), 33000, 'interpolated between 20 ft (40,000) and 30 ft (26,000)')
    assert.equal(await chartCapacity(chartId, 23), 35800, '40,000 - 14,000 x 0.3')
    assert.equal(await chartCapacity(chartId, 20.0001), 39999, '39,999.86 rounded down to the pound')
    assert.equal(await chartCapacity(chartId, 30), 26000, 'on a point')
    assert.equal(await chartCapacity(chartId, 65), null, 'still off the chart')
    verdict = await evaluate(planId)
    assert.equal(Number(verdict.capacity_lb), 33000, 'a plan reads the chart by the company method')
    assert.equal(verdict.chart_method, 'interpolated')

    const jibData = { name: 'Main boom 70 ft, jib stowed' }

    await fails(saveChart(null, mobileId, { ...jibData, deductions: [{ label: ' ', weight_lb: 100 }] }, points), /Say what each deduction is for/, 'deduction without a label')
    await fails(saveChart(null, mobileId, { ...jibData, deductions: [{ label: 'Stowed jib', weight_lb: 0 }] }, points), /needs a weight above zero/, 'deduction without a weight')
    await fails(saveChart(null, mobileId, { ...jibData, deductions: Array.from({ length: 21 }, (_, i) => ({ label: 'Item ' + i, weight_lb: 1 })) }, points), /at most 20 deductions/, 'too many deductions')
    const jibId = await ok(saveChart(null, mobileId, { ...jibData, deductions: [{ label: 'Stowed jib', weight_lb: 1500 }, { label: 'Hook block', weight_lb: 500 }] }, points), 'chart with deductions')
    const jibRow = (await ok(rest('forge_crane_load_charts', `id=eq.${jibId}&select=deductions`), 'jib chart'))[0]

    assert.deepEqual(jibRow.deductions, [{ label: 'Stowed jib', weight_lb: 1500 }, { label: 'Hook block', weight_lb: 500 }])
    read = await reading(jibId, 25)
    assert.equal(Number(read.deductions_lb), 2000)
    assert.equal(Number(read.capacity_lb), 32000, '34,000 interpolated less 2,000 of deductions')
    psql(`update public.forge_crane_settings set chart_interpolation = false where organization_id = '${ORG}';`)
    assert.equal(await chartCapacity(jibId, 25), 26000, '28,000 at 30 ft less 2,000')
    await ok(saveChart(jibId, mobileId, { ...jibData, deductions: [{ label: 'Erected jib', weight_lb: 11000 }] }, points), 'deductions leave nothing at 60 ft')
    assert.equal(await chartCapacity(jibId, 60), null)
    await ok(savePlan(planId, { ...base, load_chart_id: jibId, radius_ft: 60 }, rigging), 'plan on the jib chart')
    verdict = await evaluate(planId)
    assert.ok(verdict.problems.includes('The deductions on the load chart "Main boom 70 ft, jib stowed" (11,000 lb) leave no capacity at 60 ft.'), JSON.stringify(verdict.problems))
    await ok(savePlan(planId, { ...base, load_chart_id: jibId }, rigging), 'plan on the jib chart at 25 ft')
    verdict = await evaluate(planId)
    assert.equal(Number(verdict.capacity_lb), 17000, '28,000 less 11,000')
    assert.equal(Number(verdict.chart_listed_lb), 28000)
    assert.equal(Number(verdict.chart_deductions_lb), 11000)
    console.log('ok - chart reading: next listed radius by default, interpolation by company setting (rounded down), chart deductions validated and taken off, nothing left is a problem')

    // -----------------------------------------------------------------------
    // Lifting personnel (OSHA 1926.1431)
    // -----------------------------------------------------------------------
    const personnel = {
      title: `${TAG} Platform to the stack`,
      crane_id: mobileId,
      load_chart_id: chartId,
      lift_date: today,
      load_description: 'Personnel platform with two workers',
      weight_source: 'scale',
      rigging_weight_lb: 200,
      radius_ft: 30,
      operator_personnel_id: opA.id,
      rigger_personnel_id: rigger.id,
      signal_personnel_id: opB.id,
      director_personnel_id: director.id,
      steps: '1. Trial lift\n2. Load the platform\n3. Lift to the stack\n4. Lower',
      personnel_lift: true
    }
    const platform = {
      personnel_justification: 'No scaffold can be built on the stack and an aerial lift cannot reach it.',
      platform_description: 'Two-person platform, tag PP-7',
      platform_rated_capacity_lb: 1000,
      platform_weight_lb: 600,
      platform_max_occupants: 2,
      platform_occupants: 2,
      occupant_weight_lb: 450,
      platform_gear_weight_lb: 100,
      proof_test_on: isoDay(-60),
      proof_test_load_lb: 1250
    }
    const personnelId = await ok(savePlan(null, personnel, []), 'personnel plan without the platform')

    verdict = await evaluate(personnelId)
    for (const text of [
      'Explain why reaching the work area by conventional means (ladder, scaffold, aerial lift) would be more hazardous or is not possible (OSHA 1926.1431(a)).',
      "Enter the personnel platform's rated capacity.",
      'Enter the weight of the empty personnel platform.',
      'Enter the most people the platform is rated for.',
      'Enter how many people ride the platform.',
      'Enter the weight of the people riding the platform.',
      "Record the platform's proof test (date and load): 125% of its rated capacity, held 5 minutes (OSHA 1926.1431(j))."
    ])
      assert.ok(verdict.problems.includes(text), text + ' in ' + JSON.stringify(verdict.problems))

    await fails(savePlan(personnelId, { ...personnel, ...platform, proof_test_on: isoDay(30) }, rigging), /proof test date can't be in the future/, 'proof test in the future')
    await ok(savePlan(personnelId, { ...personnel, ...platform, platform_occupants: 3, occupant_weight_lb: 900, proof_test_load_lb: 1200 }, rigging), 'too many people')
    verdict = await evaluate(personnelId)
    assert.ok(verdict.problems.includes('The platform is rated for at most 2 people; this lift has 3.'), JSON.stringify(verdict.problems))
    assert.ok(verdict.problems.includes("The people and gear (1,000 lb) are more than the platform's rated capacity (1,000 lb).") === false, 'exactly at the rating is allowed')
    assert.ok(verdict.problems.some(text => /proof test load \(1,200 lb\) is less than 125% of the platform's rated capacity \(1,250 lb\)/.test(text)), JSON.stringify(verdict.problems))
    await ok(savePlan(personnelId, { ...personnel, ...platform, platform_gear_weight_lb: 600 }, rigging), 'over the platform rating')
    verdict = await evaluate(personnelId)
    assert.ok(verdict.problems.includes("The people and gear (1,050 lb) are more than the platform's rated capacity (1,000 lb)."), JSON.stringify(verdict.problems))

    await ok(savePlan(personnelId, { ...personnel, ...platform, load_weight_lb: 99999 }, rigging), 'personnel plan complete')
    let personnelRow = await planRow(personnelId)

    assert.equal(Number(personnelRow.load_weight_lb), 1150, 'the load is the loaded platform: 600 + 450 + 100, whatever was typed')
    verdict = await evaluate(personnelId)
    assert.deepEqual(verdict.problems, [])
    assert.equal(verdict.personnel_lift, true)
    assert.equal(Number(verdict.platform_load_lb), 550)
    assert.equal(Number(verdict.personnel_total_lb), 1350)
    assert.equal(Number(verdict.proof_test_required_lb), 1250)
    assert.equal(Number(verdict.personnel_max_percent), 50)
    assert.equal(verdict.category, 'critical')
    assert.ok(verdict.critical_reasons.includes('Lifts personnel'))
    assert.equal(verdict.day_problems.length, 2, 'meeting and trial lift still to do')

    await ok(savePlan(personnelId, { ...personnel, ...platform, radius_ft: 60, deductions_lb: 4500 }, rigging), 'over 50%')
    verdict = await evaluate(personnelId)
    assert.ok(verdict.problems.includes("A personnel lift may use at most 50% of the crane's capacity at the radius (OSHA 1926.1431(f)(1)(ii)). The loaded platform and rigging are 53.2%."), JSON.stringify(verdict.problems))
    assert.equal(verdict.category, 'critical')

    // Not a personnel lift: the platform details are cleared.
    const plainId = await ok(savePlan(null, { ...personnel, ...platform, title: `${TAG} Plain lift`, personnel_lift: false, load_weight_lb: 2000 }, rigging), 'plain plan')
    const plainRow = await planRow(plainId)

    assert.equal(plainRow.platform_weight_lb, null)
    assert.equal(plainRow.personnel_justification, null)
    assert.equal(Number(plainRow.load_weight_lb), 2000)
    await fails(rpc('forge_lift_plan_record_personnel_step', { p_organization_id: ORG, p_lift_plan_id: plainId, p_actor_user_id: ADMIN, p_step: 'meeting', p_note: 'x' }), /does not lift personnel/, 'step on a plain lift')

    // The day: meeting and trial lift on the approved plan, both needed to complete.
    const step = (stepName, on = null, note = null) =>
      rpc('forge_lift_plan_record_personnel_step', { p_organization_id: ORG, p_lift_plan_id: personnelId, p_actor_user_id: ADMIN, p_step: stepName, p_on: on, p_note: note })

    await ok(savePlan(personnelId, { ...personnel, ...platform }, rigging), 'back within 50%')
    await fails(step('meeting', null, 'All present'), /once the plan is approved/, 'meeting before approval')
    await ok(transition(personnelId, 'submit'), 'submit personnel lift')
    await ok(transition(personnelId, 'approve', null, USER), 'approve personnel lift')
    const yesterday = psql(`select (public.forge_crane_today('${ORG}') - 1)::text;`).trim()

    await fails(step('meeting', null, ' '), /Say who took part/, 'meeting without notes')
    await fails(step('meeting', isoDay(30), 'All present'), /can't be in the future/, 'meeting in the future')
    await fails(step('trial_lift'), /Record the pre-lift meeting first/, 'trial lift before the meeting')
    await fails(step('other'), /Record the meeting or the trial lift/, 'unknown step')
    await ok(step('meeting', yesterday, 'Operator, signal person, both workers and the director: signals, emergency descent, fall arrest'), 'meeting')
    await ok(step('trial_lift', yesterday, 'Platform loaded to 1,150 lb, ground to the stack'), 'trial lift yesterday')
    verdict = await evaluate(personnelId)
    assert.ok(verdict.day_problems.some(text => /The trial lift must be on the day of the lift/.test(text)), JSON.stringify(verdict.day_problems))

    const mobileItems = (await ok(rest('forge_crane_inspection_items', `or=(organization_id.is.null,organization_id.eq.${ORG})&archived_at=is.null&kind=eq.frequent&select=id,crane_groups`), 'items')).filter(
      item => !item.crane_groups || item.crane_groups.includes('mobile')
    )

    await ok(
      rpc('forge_crane_record_inspection', {
        p_organization_id: ORG,
        p_crane_id: mobileId,
        p_kind: 'frequent',
        p_actor_user_id: ADMIN,
        p_inspector_personnel_id: opA.id,
        p_inspector_name: null,
        p_inspected_on: null,
        p_answers: mobileItems.map(item => ({ item_id: item.id, answer: 'ok' })),
        p_notes: null,
        p_inspector_company: null,
        p_certificate_number: null,
        p_source: 'app',
        p_qr_code_id: null
      }),
      'shift inspection of the mobile crane'
    )
    await fails(transition(personnelId, 'complete'), /The trial lift must be on the day of the lift/, 'complete with yesterday\'s trial lift')
    await ok(step('trial_lift', null, null), 'trial lift today')
    personnelRow = await planRow(personnelId)
    assert.equal(personnelRow.trial_lift_on, today)
    assert.equal(personnelRow.prelift_meeting_on, yesterday)
    assert.equal(personnelRow.trial_lift_by, ADMIN)
    await ok(transition(personnelId, 'complete', 'Workers set on the stack and returned'), 'complete the personnel lift')
    const dayLog = await ok(rest('forge_crane_activity', `lift_plan_id=eq.${personnelId}&action=eq.personnel&select=message`), 'personnel log')

    assert.equal(dayLog.length, 3)
    assert.ok(dayLog.some(row => /^Pre-lift meeting held /.test(row.message)))
    console.log('ok - personnel lifts: justification, platform rating and occupants, proof test at 125%, load is the loaded platform, 50% limit, always critical, meeting then trial lift on the day, completion refused until both')

    // -----------------------------------------------------------------------
    // Access
    // -----------------------------------------------------------------------
    for (const table of ['forge_crane_load_charts', 'forge_crane_load_chart_points']) {
      const read = await rest(table, 'select=id&limit=1', { token: user.access_token })

      assert.ok(read.status === 401 || read.status === 403 || (Array.isArray(read.data) && read.data.length === 0), table + ' readable by a signed-in user: ' + JSON.stringify(read))
    }

    await fails(rpc('forge_crane_load_chart_save', { p_organization_id: ORG, p_actor_user_id: USER, p_load_chart_id: null, p_crane_id: mobileId, p_data: { name: 'x' }, p_points: points }, { token: user.access_token }), /permission denied|not found|Could not find/, 'RPC for a signed-in user')
    console.log('ok - no direct access for signed-in users')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s20b_cranes on commit drop as
         select c.id, c.asset_id from public.forge_cranes c join public.forge_assets a on a.id = c.asset_id where a.name like '${TAG}%';
       create temp table s20b_rigging on commit drop as select id from public.forge_rigging_items where tag_number like '${TAG}%';
       create temp table s20b_people on commit drop as select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}';
       create temp table s20b_plans on commit drop as select id from public.forge_lift_plans where title like '${TAG}%';
       delete from public.forge_lift_plan_rigging where lift_plan_id in (select id from s20b_plans) or rigging_item_id in (select id from s20b_rigging);
       delete from public.forge_crane_activity where crane_id in (select id from s20b_cranes) or lift_plan_id in (select id from s20b_plans) or rigging_item_id in (select id from s20b_rigging);
       delete from public.forge_lift_plans where id in (select id from s20b_plans);
       delete from public.forge_crane_load_chart_points where load_chart_id in (select id from public.forge_crane_load_charts where crane_id in (select id from s20b_cranes));
       delete from public.forge_crane_load_charts where crane_id in (select id from s20b_cranes);
       delete from public.forge_rigging_inspections where rigging_item_id in (select id from s20b_rigging);
       delete from public.forge_rigging_items where id in (select id from s20b_rigging);
       delete from public.forge_crane_defects where crane_id in (select id from s20b_cranes);
       delete from public.forge_crane_inspections where crane_id in (select id from s20b_cranes);
       delete from public.forge_cranes where id in (select id from s20b_cranes);
       delete from public.forge_asset_status_history where asset_id in (select asset_id from s20b_cranes);
       delete from public.forge_asset_activity where asset_id in (select asset_id from s20b_cranes);
       delete from public.forge_assets where id in (select asset_id from s20b_cranes);
       delete from public.forge_crane_settings where organization_id = '${ORG}';
       ${savedSettings ? `insert into public.forge_crane_settings select * from json_populate_record(null::public.forge_crane_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
       delete from public.forge_personnel_employment_events where personnel_id in (select id from s20b_people);
       delete from public.forge_personnel where id in (select id from s20b_people);
       commit;`
    )
  }

  console.log('\nport-s20b load chart and tandem lift database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
