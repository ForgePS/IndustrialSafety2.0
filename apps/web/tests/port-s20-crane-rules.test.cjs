/**
 * Port slice 20 (cranes & rigging): unit tests for src/lib/forgeCraneRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s20-crane-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeCraneRules.ts'))

const settings = rules.DEFAULT_CRANE_SETTINGS
const LOC = '20000000-0000-4000-8000-000000000300'
const P1 = '60000000-0000-4000-8000-000000003001'
const P2 = '60000000-0000-4000-8000-000000003002'
const P3 = '60000000-0000-4000-8000-000000003003'
const TODAY = '2026-11-25'

test('crane types and groups', () => {
  assert.equal(rules.craneGroup('jib'), 'overhead')
  assert.equal(rules.craneGroup('crawler'), 'mobile')
  assert.equal(rules.craneGroup('tower'), 'tower')
  assert.equal(rules.craneGroup('other'), 'other')
  assert.equal(rules.isCraneType('gantry'), true)
  assert.equal(rules.isCraneType('skyhook'), false)
  assert.equal(rules.craneSummary({ crane_type: 'overhead_bridge', rated_capacity_lb: 20000 }), 'Overhead bridge crane · 20,000 lb')
})

test('craneProblems', () => {
  const good = { name: 'Bay 1', location_id: LOC, crane_type: 'overhead_bridge', rated_capacity_lb: '20000' }

  assert.deepEqual(rules.craneProblems(good, { today: TODAY }), [])
  assert.deepEqual(rules.craneProblems({ crane_type: 'jib', rated_capacity_lb: 1000 }, { newAsset: false }), [])
  assert.ok(rules.craneProblems({ ...good, name: '' }, { today: TODAY }).includes('Give the crane a name or unit number.'))
  assert.ok(rules.craneProblems({ ...good, rated_capacity_lb: 10 }, { today: TODAY }).includes('Rated capacity must be between 50 and 4,000,000 lb.'))
  assert.ok(rules.craneProblems({ ...good, rated_capacity_lb: '' }, { today: TODAY }).includes('Enter the rated capacity.'))
  assert.ok(rules.craneProblems({ ...good, span_ft: 0 }, { today: TODAY }).includes('Span must be between 1 and 1,000 ft.'))
  assert.ok(rules.craneProblems({ ...good, periodic_inspected_on: '2026-12-01' }, { today: TODAY }).includes("Inspection and load test dates can't be in the future."))
})

test('inspectionDue', () => {
  assert.deepEqual(rules.inspectionDue(null, 12, TODAY), { dueOn: null, standing: 'none' })
  assert.deepEqual(rules.inspectionDue('2026-01-31', 12, TODAY), { dueOn: '2027-01-31', standing: 'current' })
  assert.deepEqual(rules.inspectionDue('2025-12-10', 12, TODAY), { dueOn: '2026-12-10', standing: 'due_soon' })
  assert.deepEqual(rules.inspectionDue('2025-11-24', 12, TODAY), { dueOn: '2026-11-24', standing: 'overdue' })
  assert.equal(rules.addMonths('2026-01-31', 1), '2026-02-28', 'clamps like Postgres')
})

test('checklists by kind and group', () => {
  const items = [
    { id: 'a', kind: 'frequent', label: 'Hook', crane_groups: null, critical: true, allow_na: false, sort_order: 10 },
    { id: 'b', kind: 'frequent', label: 'Pendant', crane_groups: ['overhead'], critical: true, allow_na: true, sort_order: 20 },
    { id: 'c', kind: 'frequent', label: 'Outriggers', crane_groups: ['mobile'], critical: true, allow_na: true, sort_order: 15 },
    { id: 'd', kind: 'periodic', label: 'Structure', crane_groups: null, critical: true, allow_na: false, sort_order: 5 },
    { id: 'e', kind: 'frequent', label: 'Horn', crane_groups: null, critical: false, allow_na: false, sort_order: 30, archived_at: '2026-01-01' }
  ]
  const overhead = rules.applicableItems(items, 'frequent', 'jib')

  assert.deepEqual(overhead.map(item => item.id), ['a', 'b'])
  assert.deepEqual(rules.applicableItems(items, 'frequent', 'crawler').map(item => item.id), ['a', 'c'])
  assert.deepEqual(rules.applicableItems(items, 'periodic', 'tower').map(item => item.id), ['d'])

  assert.equal(rules.answersProblem(overhead, [{ item_id: 'a', answer: 'ok' }]), 'Answer every item: "Pendant" is missing.')
  assert.equal(rules.answersProblem(overhead, [{ item_id: 'a', answer: 'na' }, { item_id: 'b', answer: 'ok' }]), '"Hook" can\'t be marked N/A.')
  assert.equal(rules.answersProblem(overhead, [{ item_id: 'a', answer: 'defect' }, { item_id: 'b', answer: 'ok' }]), 'Describe the defect for "Hook".')
  assert.equal(rules.answersProblem(overhead, [{ item_id: 'a', answer: 'ok' }, { item_id: 'b', answer: 'na' }, { item_id: 'z', answer: 'ok' }]), 'The checklist changed. Reload the page and answer it again.')
  assert.equal(rules.answersProblem(overhead, [{ item_id: 'a', answer: 'ok' }, { item_id: 'b', answer: 'na' }]), null)
  assert.deepEqual(rules.inspectionOutcome(overhead, [{ item_id: 'a', answer: 'defect', note: 'x' }, { item_id: 'b', answer: 'ok' }]), { result: 'fail', defects: 1, criticalDefects: 1, outOfService: true })
  assert.equal(rules.inspectedToday('2026-11-25T05:00:00Z', 'America/Chicago', new Date('2026-11-25T18:00:00Z')), false, 'previous evening in Chicago')
  assert.equal(rules.inspectedToday('2026-11-25T15:00:00Z', 'America/Chicago', new Date('2026-11-25T18:00:00Z')), true)
})

test('rigging types, criteria and problems', () => {
  assert.equal(rules.riggingCategory('chain_sling'), 'sling')
  assert.equal(rules.riggingCategory('shackle'), 'hardware')
  assert.equal(rules.riggingCategory('vacuum_lifter'), 'below_hook')
  assert.ok('red_core' in rules.criteriaFor('web_sling'))
  assert.ok('broken_wires' in rules.criteriaFor('wire_rope_sling'))
  assert.ok('latch' in rules.criteriaFor('hook'))
  assert.ok('tag_missing' in rules.criteriaFor('spreader_beam'), 'common criteria everywhere')
  assert.ok(!('red_core' in rules.criteriaFor('chain_sling')))

  assert.deepEqual(rules.riggingProblems({ tag_number: 'WR-1', item_type: 'wire_rope_sling', wll_lb: '4000' }, TODAY), [])
  assert.ok(rules.riggingProblems({ tag_number: ' ', item_type: 'wire_rope_sling', wll_lb: 4000 }, TODAY).includes('Enter the tag number.'))
  assert.ok(rules.riggingProblems({ tag_number: 'X', item_type: 'rope', wll_lb: 4000 }, TODAY).includes('Choose the type of rigging.'))
  assert.ok(rules.riggingProblems({ tag_number: 'X', item_type: 'shackle', wll_lb: 12.5 }, TODAY).includes('The rated load must be a whole number of pounds, up to 4,000,000.'))
  assert.ok(rules.riggingProblems({ tag_number: 'X', item_type: 'shackle', wll_lb: 100, last_inspected_on: '2027-01-01' }, TODAY).includes("Inspection and in-service dates can't be in the future."))
})

test('effectiveCapacity matches the database', () => {
  assert.equal(rules.effectiveCapacity('wire_rope_sling', 4000, 'vertical', 60), 3464)
  assert.equal(rules.effectiveCapacity('wire_rope_sling', 4000, 'choker', 45), 2121)
  assert.equal(rules.effectiveCapacity('chain_sling', 10000, 'choker', 90), 8000)
  assert.equal(rules.effectiveCapacity('web_sling', 3000, 'basket', 90), 6000)
  assert.equal(rules.effectiveCapacity('shackle', 6500, 'none', null), 6500, 'hardware is as marked')
})

test('liftMath: gross, percent, critical reasons and rigging shares', () => {
  const line = (id, type, wll, extra = {}) => ({ rigging_item_id: id, tag_number: id, item_type: type, wll_lb: wll, hitch: 'vertical', sling_angle_deg: 60, share: 'leg', ...extra })
  const plan = { load_weight_lb: 6000, rigging_weight_lb: 200, deductions_lb: 300, capacity_at_radius_lb: 20000 }
  const math = rules.liftMath(plan, [line('WR1', 'wire_rope_sling', 4000), line('WR2', 'wire_rope_sling', 4000), line('SH1', 'shackle', 6500, { hitch: 'none', sling_angle_deg: null, share: 'full' })], settings)

  assert.equal(math.gross, 6500)
  assert.equal(math.percent, 32.5)
  assert.equal(math.category, 'standard')
  assert.equal(math.legs, 2)
  assert.deepEqual(math.lines.map(row => [row.tag_number, row.effective, row.required, row.ok]), [
    ['WR1', 3464, 3100, true],
    ['WR2', 3464, 3100, true],
    ['SH1', 6500, 6200, true]
  ])

  const four = rules.liftMath(plan, ['A', 'B', 'C', 'D'].map(id => line(id, 'chain_sling', 3000)), settings)

  assert.equal(four.legs, 4)
  assert.equal(four.lines[0].required, 3100, 'with 4 legs only 2 are assumed to carry the load')

  const critical = rules.liftMath({ ...plan, load_weight_lb: 15500, power_line_distance_ft: 12, blind_lift: true, multi_crane: true, other_critical_reason: 'Over a live process line' }, [line('SB1', 'spreader_beam', 10000, { hitch: 'none' })], settings)

  assert.equal(critical.percent, 80)
  assert.equal(critical.category, 'critical')
  assert.deepEqual(critical.criticalReasons, ['80% of capacity (critical from 75%)', 'More than one crane', 'Blind lift', 'Within 20 ft of power lines', 'Over a live process line'])
  assert.equal(critical.lines[0].required, 15700, 'below-the-hook devices carry the whole load')
  assert.equal(critical.lines[0].ok, false)
  assert.equal(rules.liftMath({ ...plan, capacity_at_radius_lb: null }, [], settings).percent, null)
})

test('liftPlanProblems mirrors the database list', () => {
  const crane = { crane_type: 'rough_terrain', rated_capacity_lb: 60000, max_radius_ft: 100 }
  const rigging = [{ rigging_item_id: 'r', tag_number: 'WR1', item_type: 'wire_rope_sling', wll_lb: 4000, hitch: 'choker', sling_angle_deg: 25, share: 'leg' }]
  const plan = {
    crane_id: 'c',
    lift_date: TODAY,
    load_description: 'Pump',
    load_weight_lb: 2000,
    weight_source: 'scale',
    capacity_at_radius_lb: 70000,
    operator_personnel_id: P1,
    rigger_personnel_id: P2,
    signal_personnel_id: P1,
    radius_ft: 120
  }
  const problems = rules.liftPlanProblems(plan, rigging, settings, crane)

  assert.ok(problems.includes("The capacity at the radius can't be more than the crane's rated capacity (60,000 lb)."))
  assert.ok(problems.includes("The radius is beyond the crane's maximum (100 ft)."))
  assert.ok(problems.includes("The operator can't also be the signal person."))
  assert.ok(problems.includes('WR1: sling angles under 30° are not allowed.'))
  assert.ok(problems.some(text => text.startsWith('WR1: rated 1,267 lb in a choker hitch at 25°')))

  const fine = rules.liftPlanProblems({ ...plan, capacity_at_radius_lb: 30000, radius_ft: 40, signal_personnel_id: P3 }, [{ ...rigging[0], hitch: 'vertical', sling_angle_deg: 90 }], settings, crane)

  assert.deepEqual(fine, [])
  const noRadius = rules.liftPlanProblems({ ...plan, radius_ft: null, capacity_at_radius_lb: 30000, signal_personnel_id: null }, [{ ...rigging[0], hitch: 'vertical', sling_angle_deg: 90 }], settings, crane)

  assert.deepEqual(noRadius, ['Enter the lift radius.'])
  const critical = rules.liftPlanProblems({ ...plan, capacity_at_radius_lb: 30000, radius_ft: 40, signal_personnel_id: null, personnel_lift: true, weight_source: 'estimate', blind_lift: true }, [{ ...rigging[0], hitch: 'vertical', sling_angle_deg: 90 }], settings, crane)

  assert.deepEqual(critical.slice(0, 4), ['A critical lift needs a verified load weight, not an estimate.', 'Name the lift director for a critical lift.', 'Write out the lift steps for a critical lift.', 'A blind lift needs a signal person.'])
  assert.ok(critical.slice(4).every(text => /platform|1926\.1431/.test(text)), 'then the personnel platform details: ' + JSON.stringify(critical))
})

test('qualificationProblems', () => {
  const employer = { personnel_id: P1, role: 'rigger', basis: 'employer', evaluated_on: '2026-11-20', evaluator_name: 'Eve' }

  assert.deepEqual(rules.qualificationProblems(employer, settings, TODAY), [])
  assert.equal(rules.defaultExpiry(employer, settings), '2029-11-20')
  assert.ok(rules.qualificationProblems({ ...employer, expires_on: '2030-01-01' }, settings, TODAY).includes('Employer qualifications last at most 36 months from the evaluation.'))
  assert.ok(rules.qualificationProblems({ ...employer, evaluator_personnel_id: P1 }, settings, TODAY).includes("People can't evaluate themselves."))
  assert.ok(rules.qualificationProblems({ ...employer, evaluated_on: '2026-12-01' }, settings, TODAY).includes("Issue and evaluation dates can't be in the future."))

  const mobile = { personnel_id: P1, role: 'operator', crane_types: ['crawler'], basis: 'employer', evaluated_on: '2026-11-20', evaluator_name: 'Eve' }

  assert.equal(rules.needsCertification(['jib']), false)
  assert.equal(rules.needsCertification(['jib', 'tower']), true)
  assert.ok(rules.qualificationProblems(mobile, settings, TODAY).includes('Mobile and tower crane operators need a certification from an accredited body (OSHA 1926.1427).'))
  const certified = { ...mobile, basis: 'certification', certifying_body: 'NCCCO', certificate_number: 'C-1', issued_on: '2026-01-01', expires_on: '2031-01-01' }

  assert.deepEqual(rules.qualificationProblems(certified, settings, TODAY), [])
  assert.ok(rules.qualificationProblems({ ...certified, expires_on: '2031-01-02' }, settings, TODAY).includes('Operator certifications last at most 5 years.'))
  assert.ok(rules.qualificationProblems({ ...certified, evaluated_on: null }, settings, TODAY).includes("Enter the employer's evaluation of the operator: date and evaluator."))
  assert.ok(rules.qualificationProblems({ ...certified, crane_types: [] }, settings, TODAY).includes('Choose the crane types this operator may operate.'))
  assert.ok(rules.qualificationProblems({ ...certified, expires_on: '2025-01-01' }, settings, TODAY).includes('The expiry must be after the issue date.'))
})

test('qualification standing and actions', () => {
  const row = { status: 'active', role: 'operator', crane_types: ['jib'], expires_on: '2027-06-01' }

  assert.equal(rules.qualificationStanding(null, { today: TODAY }), 'none')
  assert.equal(rules.qualificationStanding(row, { today: TODAY }), 'active')
  assert.equal(rules.qualificationStanding({ ...row, expires_on: '2026-12-10' }, { today: TODAY }), 'expiring')
  assert.equal(rules.qualificationStanding({ ...row, expires_on: '2026-11-24' }, { today: TODAY }), 'expired')
  assert.equal(rules.qualificationStanding({ ...row, status: 'suspended', expires_on: '2020-01-01' }, { today: TODAY }), 'suspended', 'suspended before expired')
  assert.equal(rules.canActAs('expiring'), true)
  assert.equal(rules.canActAs('expired'), false)
  assert.deepEqual(rules.qualificationActions(row), ['suspend', 'revoke'])
  assert.deepEqual(rules.qualificationActions({ ...row, status: 'suspended' }), ['reinstate', 'revoke'])
  assert.deepEqual(rules.qualificationActions({ ...row, status: 'revoked' }), [])
})

test('settings and lift actions', () => {
  assert.deepEqual(rules.settingsProblems(settings), [])
  assert.deepEqual(rules.normalizeSettings({ periodic_months: '6', require_qualified_crew: false }), { ...settings, periodic_months: 6, require_qualified_crew: false })
  assert.ok(rules.settingsProblems({ ...settings, periodic_months: 13 }).includes('Periodic crane inspections must be every 1 to 12 months.'))
  assert.ok(rules.settingsProblems({ ...settings, critical_lift_percent: 99 }).includes('The critical lift threshold must be 50% to 95% of capacity.'))
  assert.ok(rules.settingsProblems({ ...settings, power_line_clearance_ft: 5 }).length === 1)

  const who = { canPlan: true, canApprove: false, canManage: false }

  assert.deepEqual(rules.liftActions({ status: 'draft' }, who), ['edit', 'submit', 'cancel'])
  assert.deepEqual(rules.liftActions({ status: 'submitted' }, who), ['cancel'])
  assert.deepEqual(rules.liftActions({ status: 'submitted' }, { ...who, canApprove: true }), ['approve', 'return', 'cancel'])
  assert.deepEqual(rules.liftActions({ status: 'approved' }, { ...who, canApprove: true }), ['complete', 'return', 'cancel'])
  assert.deepEqual(rules.liftActions({ status: 'completed' }, { canPlan: true, canApprove: true, canManage: true }), [])
})

test('load charts: conservative reading and point checks', () => {
  const points = [
    { radius_ft: 10, capacity_lb: 60000 },
    { radius_ft: 20, capacity_lb: 40000 },
    { radius_ft: 30, capacity_lb: 28000 }
  ]

  assert.deepEqual(rules.chartCapacity(points, 25), { capacity: 28000, listed: 28000, deductions: 0, off: null, min: 10, max: 30 })
  assert.equal(rules.chartCapacity(points, 10).capacity, 60000)
  assert.equal(rules.chartCapacity(points, 31).off, 'beyond')
  assert.equal(rules.chartCapacity(points, 8).off, 'inside')
  assert.equal(rules.chartCapacity(points, null).capacity, null)

  const crane = { rated_capacity_lb: 60000, max_radius_ft: 100 }

  assert.deepEqual(rules.chartProblems('Main boom', points, crane), [])
  assert.ok(rules.chartProblems(' ', points, crane).includes('Name the configuration this chart is for.'))
  assert.ok(rules.chartProblems('x', points.slice(0, 1), crane).includes('A load chart needs at least two radius points.'))
  assert.ok(rules.chartProblems('x', [...points, { radius_ft: 40, capacity_lb: 30000 }], crane).some(text => /can't go up as the radius gets longer \(40 ft/.test(text)))
  assert.ok(rules.chartProblems('x', [...points, { radius_ft: 5, capacity_lb: 70000 }], crane).some(text => /more than the crane's rated capacity \(60,000 lb\)/.test(text)))
  assert.ok(rules.chartProblems('x', [...points, { radius_ft: 30, capacity_lb: 20000 }], crane).includes('The radius 30 ft is listed twice.'))
  assert.ok(rules.chartProblems('x', [...points, { radius_ft: 120, capacity_lb: 1000 }], crane).includes("The radius 120 ft is beyond the crane's maximum (100 ft)."))
  assert.ok(rules.chartProblems('x', [...points, { radius_ft: '', capacity_lb: 1000 }], crane).includes('Every point needs a radius and a capacity above zero.'))
})

test('liftMath and liftPlanProblems with a chart and a tandem lift', () => {
  const chart = { id: 'c1', crane_id: 'k1', name: 'Main boom', points: [{ radius_ft: 10, capacity_lb: 60000 }, { radius_ft: 30, capacity_lb: 28000 }, { radius_ft: 60, capacity_lb: 11000 }] }
  const plan = {
    crane_id: 'k1',
    load_chart_id: 'c1',
    radius_ft: 25,
    capacity_at_radius_lb: 99999,
    lift_date: TODAY,
    load_description: 'RTU',
    load_weight_lb: 10000,
    weight_source: 'manufacturer',
    rigging_weight_lb: 200,
    deductions_lb: 800,
    operator_personnel_id: P1,
    rigger_personnel_id: P2
  }
  const rt = { crane_type: 'rough_terrain', rated_capacity_lb: 60000, max_radius_ft: 100 }
  const beam = [{ rigging_item_id: 'r1', tag_number: 'SB1', item_type: 'spreader_beam', wll_lb: 40000, hitch: 'none', sling_angle_deg: null, share: 'full' }]

  const math = rules.liftMath(plan, beam, settings, { primary: chart })

  assert.equal(math.capacity, 28000, 'the chart, not the typed number')
  assert.equal(math.percent, 39.3)
  assert.deepEqual(rules.liftPlanProblems(plan, beam, settings, rt, null, { primary: chart }), [])
  assert.ok(rules.liftPlanProblems({ ...plan, radius_ft: 65 }, beam, settings, rt, null, { primary: chart }).includes('The radius (65 ft) is beyond the load chart "Main boom" (up to 60 ft).'))
  assert.ok(rules.liftPlanProblems({ ...plan, radius_ft: null }, beam, settings, rt, null, { primary: chart }).includes('Enter the lift radius to read the load chart.'))
  assert.ok(rules.liftPlanProblems({ ...plan, load_chart_id: null, capacity_at_radius_lb: null }, beam, settings, rt).includes("Choose a load chart, or enter the crane's rated capacity for this configuration and radius."))
  assert.ok(rules.liftPlanProblems(plan, beam, settings, rt, null, { primary: { ...chart, archived_at: '2026-11-01' } }).includes('The load chart "Main boom" is archived. Choose a current chart for the crane.'))

  const bridge = { crane_type: 'overhead_bridge', rated_capacity_lb: 20000 }
  const tandem = {
    ...plan,
    load_chart_id: null,
    radius_ft: null,
    capacity_at_radius_lb: 20000,
    deductions_lb: 300,
    secondary_crane_id: 'k2',
    secondary_capacity_at_radius_lb: 20000,
    secondary_deductions_lb: 200,
    primary_share_percent: 50,
    secondary_operator_personnel_id: P3,
    load_weight_lb: 24000,
    rigging_weight_lb: 400,
    weight_source: 'scale',
    director_personnel_id: P3,
    steps: '1. Lift together'
  }
  const both = rules.liftMath(tandem, beam, settings)

  assert.deepEqual([both.primaryGross, both.secondaryGross, both.gross, both.percent, both.secondaryPercent], [12500, 12400, 24900, 62.5, 62])
  assert.equal(both.category, 'critical')
  assert.deepEqual(both.criticalReasons, ['More than one crane'])
  assert.deepEqual(rules.liftPlanProblems(tandem, beam, settings, bridge, bridge), [])
  assert.ok(rules.liftPlanProblems({ ...tandem, primary_share_percent: 70 }, beam, settings, bridge, bridge).includes("In a tandem lift each crane may carry at most 75% of its capacity. The crane's share is 86.9%."))
  assert.ok(rules.liftPlanProblems({ ...tandem, primary_share_percent: 20 }, beam, settings, bridge, bridge).includes("In a tandem lift each crane may carry at most 75% of its capacity. The second crane's share is 98.6%."))
  assert.ok(rules.liftPlanProblems({ ...tandem, secondary_operator_personnel_id: P1 }, beam, settings, bridge, bridge).includes('Each crane needs its own operator.'))
  assert.ok(rules.liftPlanProblems({ ...tandem, secondary_crane_id: 'k1' }, beam, settings, bridge, bridge).includes('The second crane must be a different crane.'))
  assert.ok(rules.liftPlanProblems({ ...tandem, secondary_crane_id: null, multi_crane: true }, beam, settings, bridge).includes('Choose the second crane for a multi-crane lift.'))
  assert.deepEqual(rules.settingsProblems({ ...settings, tandem_max_percent: 40 }), ["The tandem lift limit must be 50% to 100% of each crane's capacity."])
})

test('load charts: interpolation and deductions', () => {
  const points = [
    { radius_ft: 10, capacity_lb: 60000 },
    { radius_ft: 20, capacity_lb: 40000 },
    { radius_ft: 30, capacity_lb: 26000 }
  ]

  assert.equal(rules.chartCapacity(points, 25, { interpolate: true }).capacity, 33000)
  assert.equal(rules.chartCapacity(points, 20.0001, { interpolate: true }).capacity, 39999, 'rounded down to the pound')
  assert.equal(rules.chartCapacity(points, 30, { interpolate: true }).capacity, 26000)
  assert.equal(rules.chartCapacity(points, 31, { interpolate: true }).off, 'beyond')
  assert.deepEqual(rules.chartCapacity(points, 25, { deductions: 2000 }), { capacity: 24000, listed: 26000, deductions: 2000, off: null, min: 10, max: 30 })
  assert.equal(rules.chartCapacity(points, 25, { interpolate: true, deductions: 2000 }).capacity, 31000)
  assert.equal(rules.chartCapacity(points, 30, { deductions: 26000 }).capacity, null, 'nothing left')
  assert.equal(rules.chartDeductionsTotal({ deductions: [{ label: 'Jib', weight_lb: 1500 }, { label: 'Block', weight_lb: 500 }] }), 2000)
  assert.equal(rules.chartDeductionsTotal(null), 0)
  assert.deepEqual(rules.chartDeductionProblems([{ label: 'Stowed jib', weight_lb: 1500 }]), [])
  assert.deepEqual(rules.chartDeductionProblems([{ label: ' ', weight_lb: 1 }]), ['Say what each deduction is for (for example "Stowed jib").'])
  assert.deepEqual(rules.chartDeductionProblems([{ label: 'Jib', weight_lb: 0 }]), ['The deduction "Jib" needs a weight above zero.'])
  assert.ok(rules.chartDeductionProblems(Array.from({ length: 21 }, () => ({ label: 'x', weight_lb: 1 }))).includes('A load chart can have at most 20 deductions.'))

  const chart = { id: 'c1', crane_id: 'k1', name: 'Jib stowed', points, deductions: [{ label: 'Erected jib', weight_lb: 26000 }] }
  const rt = { crane_type: 'rough_terrain', rated_capacity_lb: 60000, max_radius_ft: 100 }
  const plan = { crane_id: 'k1', load_chart_id: 'c1', radius_ft: 30, lift_date: TODAY, load_description: 'x', load_weight_lb: 1000, weight_source: 'scale', operator_personnel_id: P1, rigger_personnel_id: P2 }
  const beam = [{ rigging_item_id: 'r1', tag_number: 'SB1', item_type: 'spreader_beam', wll_lb: 40000, hitch: 'none', sling_angle_deg: null, share: 'full' }]

  assert.ok(rules.liftPlanProblems(plan, beam, settings, rt, null, { primary: chart }).includes('The deductions on the load chart "Jib stowed" (26,000 lb) leave no capacity at 30 ft.'))
  assert.equal(rules.liftMath({ ...plan, radius_ft: 25 }, beam, { ...settings, chart_interpolation: true }, { primary: { ...chart, deductions: [{ label: 'Jib', weight_lb: 3000 }] } }).capacity, 30000)
  assert.equal(rules.liftMath({ ...plan, radius_ft: 25 }, beam, settings, { primary: { ...chart, deductions: [] } }).capacity, 26000)
})

test('personnel lifts (OSHA 1926.1431)', () => {
  const rt = { crane_type: 'rough_terrain', rated_capacity_lb: 60000, max_radius_ft: 100 }
  const beam = [{ rigging_item_id: 'r1', tag_number: 'SB1', item_type: 'spreader_beam', wll_lb: 40000, hitch: 'none', sling_angle_deg: null, share: 'full' }]
  const plan = {
    crane_id: 'k1',
    capacity_at_radius_lb: 26000,
    radius_ft: 30,
    lift_date: TODAY,
    load_description: 'Platform',
    weight_source: 'scale',
    rigging_weight_lb: 200,
    operator_personnel_id: P1,
    rigger_personnel_id: P2,
    director_personnel_id: P3,
    steps: 'Trial lift, lift, lower',
    personnel_lift: true,
    personnel_justification: 'No scaffold can reach the stack.',
    platform_rated_capacity_lb: 1000,
    platform_weight_lb: 600,
    platform_max_occupants: 2,
    platform_occupants: 2,
    occupant_weight_lb: 450,
    platform_gear_weight_lb: 100,
    proof_test_on: '2026-10-01',
    proof_test_load_lb: 1250
  }

  assert.deepEqual(rules.personnelNumbers(plan), { platformLoad: 550, load: 1150, total: 1350, proofNeeded: 1250 })
  const math = rules.liftMath({ ...plan, load_weight_lb: 99999 }, beam, settings)

  assert.equal(math.gross, 1350, 'the load is the loaded platform')
  assert.equal(math.category, 'critical')
  assert.deepEqual(rules.liftPlanProblems(plan, beam, settings, rt), [])
  assert.ok(rules.liftPlanProblems({ ...plan, personnel_justification: ' ' }, beam, settings, rt).some(text => /1926\.1431\(a\)/.test(text)))
  assert.ok(rules.liftPlanProblems({ ...plan, platform_occupants: 3 }, beam, settings, rt).includes('The platform is rated for at most 2 people; this lift has 3.'))
  assert.ok(rules.liftPlanProblems({ ...plan, platform_gear_weight_lb: 600 }, beam, settings, rt).includes("The people and gear (1,050 lb) are more than the platform's rated capacity (1,000 lb)."))
  assert.ok(rules.liftPlanProblems({ ...plan, proof_test_load_lb: 1200 }, beam, settings, rt).includes("The proof test load (1,200 lb) is less than 125% of the platform's rated capacity (1,250 lb)."))
  assert.ok(rules.liftPlanProblems({ ...plan, proof_test_on: null }, beam, settings, rt).some(text => /Record the platform's proof test/.test(text)))
  assert.ok(rules.liftPlanProblems({ ...plan, proof_test_on: '2026-12-01' }, beam, settings, rt).includes("The platform's proof test must be done before the lift."))
  assert.ok(
    rules
      .liftPlanProblems({ ...plan, capacity_at_radius_lb: 2500 }, beam, settings, rt)
      .includes("A personnel lift may use at most 50% of the crane's capacity at the radius (OSHA 1926.1431(f)(1)(ii)). The loaded platform and rigging are 54%.")
  )
  assert.deepEqual(rules.liftPlanProblems({ ...plan, personnel_lift: false, load_weight_lb: 1000, director_personnel_id: null }, beam, settings, rt), [], 'not a personnel lift: the platform is ignored')

  assert.equal(rules.personnelDayProblems(plan).length, 2)
  assert.deepEqual(rules.personnelDayProblems({ ...plan, prelift_meeting_on: TODAY, trial_lift_on: TODAY }), [])
  assert.ok(rules.personnelDayProblems({ ...plan, prelift_meeting_on: '2026-11-24', trial_lift_on: '2026-11-24' })[0].startsWith('The trial lift must be on the day of the lift'))
  assert.deepEqual(rules.personnelDayProblems({ ...plan, personnel_lift: false }), [])
})
