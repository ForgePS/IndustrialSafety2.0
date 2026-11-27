/**
 * Port slice 21 (machine safety): unit tests for src/lib/forgeMachineRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s21-machine-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeMachineRules.ts'))

const settings = rules.DEFAULT_MACHINE_SETTINGS
const LOC = '20000000-0000-4000-8000-000000000300'

test('machine types, groups and the power press interval', () => {
  assert.equal(rules.machineGroup('press_brake'), 'press')
  assert.equal(rules.machineGroup('band_saw'), 'saw')
  assert.equal(rules.machineGroup('abrasive_grinder'), 'grinder')
  assert.equal(rules.machineGroup('lathe'), 'machining')
  assert.equal(rules.machineGroup('robot_cell'), 'automated')
  assert.equal(rules.machineGroup('other'), 'other')
  assert.equal(rules.intervalDays('mechanical_power_press', 30, 30), 7)
  assert.equal(rules.intervalDays('mechanical_power_press', 5, 30), 5)
  assert.equal(rules.intervalDays('hydraulic_press', null, 30), 30)
  assert.equal(rules.intervalDays('lathe', 14, 30), 14)
})

test('machine input problems', () => {
  assert.deepEqual(rules.machineProblems({ name: 'Press 1', location_id: LOC, machine_type: 'shear', hazards: ['shearing'], energy_sources: ['electrical'] }), [])
  assert.deepEqual(rules.machineProblems({ name: '', location_id: null, machine_type: 'x' }), ['Give the machine a name or number.', "Choose the machine's location.", 'Choose the type of machine.'])
  assert.deepEqual(rules.machineProblems({ asset_id: null, machine_type: 'lathe' }, { newAsset: false }), ['Choose the equipment record.'])
  assert.deepEqual(rules.machineProblems({ name: 'a', location_id: LOC, machine_type: 'lathe', hazards: ['lasers'], inspection_interval_days: 400 }), [
    'Choose hazards from the list.',
    'The inspection interval must be 1 to 365 days.'
  ])
})

test('safety distance (63 in/s x stopping time) and safeguard problems', () => {
  assert.equal(rules.minSafetyDistance('light_curtain', 200), 12.6)
  assert.equal(rules.minSafetyDistance('two_hand_control', '150'), 9.5)
  assert.equal(rules.minSafetyDistance('fixed_guard', 200), null)
  assert.equal(rules.minSafetyDistance('light_curtain', null), null)
  assert.match(rules.safetyDistanceProblem({ safeguard_type: 'light_curtain', description: 'Front curtain', stopping_time_ms: 200, safety_distance_in: 10 }), /at least 12\.6 in/)
  assert.equal(rules.safetyDistanceProblem({ safeguard_type: 'light_curtain', description: 'Front curtain', stopping_time_ms: 200, safety_distance_in: 14 }), null)
  assert.deepEqual(rules.safeguardProblems({ safeguard_type: 'light_curtain', description: 'Front', stopping_time_ms: 180, safety_distance_in: 12 }, '2026-11-26'), [])
  assert.deepEqual(rules.safeguardProblems({ safeguard_type: 'laser', description: '', stopping_time_ms: 0, verified_on: '2027-01-01' }, '2026-11-26'), [
    'Choose the type of safeguard.',
    'Say what the safeguard protects and where (for example "Point of operation, front of die").',
    'The stopping time must be above 0 and at most 10,000 ms.',
    "The verification date can't be in the future."
  ])
})

test('ANSI B11.0 risk matrix', () => {
  const grid = [4, 3, 2, 1].map(p => [4, 3, 2, 1].map(s => rules.riskLevel(s, p)))

  assert.deepEqual(grid, [
    ['high', 'high', 'high', 'medium'],
    ['high', 'high', 'medium', 'low'],
    ['medium', 'medium', 'low', 'negligible'],
    ['low', 'low', 'negligible', 'negligible']
  ])
  assert.equal(rules.riskLevel(null, 2), null)
})

const items = [
  { id: 'i1', kind: 'pre_use', label: 'Guards in place', machine_groups: null, critical: true, allow_na: false, sort_order: 10 },
  { id: 'i2', kind: 'pre_use', label: 'Work area clear', machine_groups: null, critical: false, allow_na: false, sort_order: 60 },
  { id: 'i3', kind: 'pre_use', label: 'Single stroke', machine_groups: ['press'], critical: true, allow_na: false, sort_order: 80 },
  { id: 'i4', kind: 'pre_use', label: 'Wheel', machine_groups: ['grinder'], critical: true, allow_na: false, sort_order: 80 },
  { id: 'i5', kind: 'periodic', label: 'Guards inspected', machine_groups: null, critical: true, allow_na: false, sort_order: 10 },
  { id: 'i6', kind: 'pre_use', label: 'Old', machine_groups: null, critical: false, allow_na: true, sort_order: 1, archived_at: '2026-01-01' }
]
const guards = [{ id: 'g1', description: 'Flywheel cover' }, { id: 'g2', description: 'Old', archived_at: '2026-01-01' }]

test('applicable items, answers and the outcome', () => {
  const press = rules.applicableItems(items, 'pre_use', 'shear')

  assert.deepEqual(press.map(item => item.id), ['i1', 'i2', 'i3'])
  assert.deepEqual(rules.applicableItems(items, 'pre_use', 'abrasive_grinder').map(item => item.id), ['i1', 'i2', 'i4'])
  const ok = press.map(item => ({ item_id: item.id, answer: 'ok' }))

  assert.equal(rules.answersProblem(press, ok, guards, [{ safeguard_id: 'g1', answer: 'ok' }]), null)
  assert.equal(rules.answersProblem(press, ok.slice(1), guards, []), 'Answer every item: "Guards in place" is missing.')
  assert.equal(rules.answersProblem(press, ok, guards, []), 'Check every safeguard: "Flywheel cover" is missing.')
  assert.equal(rules.answersProblem(press, ok, guards, [{ safeguard_id: 'g1', answer: 'defect' }]), 'Describe what is wrong with the safeguard "Flywheel cover".')
  assert.equal(rules.answersProblem(press, ok, guards, [{ safeguard_id: 'g1', answer: 'ok' }, { safeguard_id: 'g2', answer: 'ok' }]), 'The safeguards changed. Reload the page and answer it again.')
  assert.equal(rules.answersProblem(press, [{ item_id: 'i1', answer: 'na' }, ...ok.slice(1)], [], []), '"Guards in place" can\'t be marked N/A.')

  const minor = [ok[0], { item_id: 'i2', answer: 'defect', note: 'Oil' }, ok[2]]

  assert.deepEqual(rules.inspectionOutcome(press, minor, [{ safeguard_id: 'g1', answer: 'ok' }]), { result: 'fail', defects: 1, critical: 0, outOfService: false })
  assert.deepEqual(rules.inspectionOutcome(press, ok, [{ safeguard_id: 'g1', answer: 'defect', note: 'Bolts' }]), { result: 'fail', defects: 1, critical: 1, outOfService: true })
  assert.deepEqual(rules.inspectionOutcome(press, ok, [{ safeguard_id: 'g1', answer: 'defect', note: 'Bolts' }], false).outOfService, false)
})

test('periodic and review due dates', () => {
  assert.deepEqual(rules.periodicDue(null, 30, '2026-11-26'), { dueOn: null, standing: 'none', daysLeft: null })
  assert.equal(rules.periodicDue('2026-11-01', 30, '2026-11-26').standing, 'due_soon')
  assert.equal(rules.periodicDue('2026-11-19', 7, '2026-11-26').standing, 'due_soon')
  assert.equal(rules.periodicDue('2026-11-18', 7, '2026-11-26').standing, 'overdue')
  assert.equal(rules.periodicDue('2026-11-20', 60, '2026-11-26').standing, 'current')
  assert.equal(rules.reviewDue('2026-11-25', '2026-11-26').standing, 'overdue')
  assert.equal(rules.assessmentReviewOn('2026-02-28', 36), '2029-02-28')
  assert.equal(rules.assessmentReviewOn('2024-02-29', 12), '2025-02-28')
})

test('machine standing mirrors the database', () => {
  const base = {
    machine: { machine_type: 'mechanical_power_press', inspection_interval_days: 30, last_periodic_on: '2026-11-10', assessment_due_on: null, energy_sources: ['electrical'], hazards: ['point_of_operation'] },
    assetStatus: 'out_of_service',
    openCriticalDefects: 1,
    approvedLoto: 0,
    safeguards: [{ safeguard_type: 'light_curtain', description: 'Front curtain', stopping_time_ms: 200, safety_distance_in: 10 }],
    settings,
    today: '2026-11-26'
  }
  const result = rules.machineStanding(base)

  assert.equal(result.interval, 7)
  assert.deepEqual(result.problems, [
    'Out of service.',
    '1 open critical defect.',
    'Periodic inspection overdue (due November 17, 2026).',
    'No guarding risk assessment.',
    'No approved LOTO procedure for its hazardous energy.',
    'Front curtain: mounted 10 in from the hazard; it must be at least 12.6 in (63 in/s x stopping time).'
  ])
  assert.deepEqual(
    rules.machineStanding({ ...base, machine: { ...base.machine, last_periodic_on: '2026-11-25', assessment_due_on: '2029-01-01' }, assetStatus: 'active', openCriticalDefects: 0, approvedLoto: 1, safeguards: [] }).problems,
    ['No safeguards listed for its hazards.']
  )
})

test('assessment problems mirror the database', () => {
  const row = { task: 'Normal operation', hazard: 'point_of_operation', severity: 4, probability: 3, safeguard_ids: ['g1'], residual_severity: 4, residual_probability: 1 }

  assert.deepEqual(rules.assessmentProblems({ assessed_on: '2026-11-25', assessor_personnel_id: 'p' }, [row], ['point_of_operation'], settings), [])
  assert.deepEqual(rules.assessmentProblems({}, [], ['rotating_parts'], settings), [
    'Enter the date of the assessment.',
    'Name who led the assessment.',
    'List at least one task and hazard.',
    'The machine is marked with rotating parts hazards; assess them.'
  ])
  assert.deepEqual(rules.assessmentProblems({ assessed_on: 'x', assessor_personnel_id: 'p' }, [{ ...row, residual_probability: 3 }], [], settings), [
    'Normal operation: the risk that remains is high. Add safeguards until it is medium or lower.'
  ])
  assert.deepEqual(rules.assessmentProblems({ assessed_on: 'x', assessor_personnel_id: 'p' }, [{ ...row, residual_probability: 2, safeguard_ids: [] }], [], settings), [
    'Normal operation: the risk that remains is medium. Open a corrective action for it.',
    'Normal operation: name the safeguards or other controls that bring the risk down.'
  ])
  assert.deepEqual(rules.assessmentProblems({ assessed_on: 'x', assessor_personnel_id: 'p' }, [{ ...row, residual_probability: 2, capa_id: 'c' }], [], settings), [])
  assert.deepEqual(rules.assessmentProblems({ assessed_on: 'x', assessor_personnel_id: 'p' }, [{ ...row, residual_probability: 2 }], [], { medium_residual_needs_action: false }), [])
  assert.deepEqual(rules.hazardRowProblems([{ task: '', severity: null }]), ['Hazard 1: say which task or mode (normal operation, setup, cleaning, maintenance).', 'Hazard 1: rate its severity and probability.'])
})

test('settings', () => {
  assert.deepEqual(rules.normalizeMachineSettings({ periodic_inspection_days: '14', require_loto_procedure: false }), { ...settings, periodic_inspection_days: 14, require_loto_procedure: false })
  assert.deepEqual(rules.machineSettingsProblems(settings), [])
  assert.deepEqual(rules.machineSettingsProblems({ ...settings, periodic_inspection_days: 0, assessment_review_months: 72, expiry_notice_days: 100 }), [
    'The periodic inspection interval must be 1 to 365 days.',
    'Assessments must be reviewed every 6 to 60 months.',
    'The reminder window must be 1 to 90 days.'
  ])
})

test('ISO 13849-1 required performance level', () => {
  const graph = ['S1', 'S2'].flatMap(s => ['F1', 'F2'].flatMap(f => ['P1', 'P2'].map(p => rules.requiredPl(s, f, p))))

  assert.deepEqual(graph, ['a', 'b', 'b', 'c', 'c', 'd', 'd', 'e'])
  assert.equal(rules.requiredPl('S2', null, 'P1'), null)
  assert.equal(rules.requiredPl('S3', 'F1', 'P1'), null)
  assert.equal(rules.plRank('d'), 4)
  assert.equal(rules.plRank(null), null)
  assert.equal(rules.plRank('f'), null)
  assert.equal(rules.safeguardHasPl('light_curtain'), true)
  assert.equal(rules.safeguardHasPl('fixed_guard'), false)

  const guards = [
    { id: 'g1', description: 'Front light curtain', safeguard_type: 'light_curtain', performance_level: null },
    { id: 'g2', description: 'Flywheel cover', safeguard_type: 'fixed_guard', performance_level: null },
    { id: 'g3', description: 'Two-hand control', safeguard_type: 'two_hand_control', performance_level: 'e' }
  ]
  const row = { task: 'Normal operation', hazard: 'point_of_operation', severity: 4, probability: 3, residual_severity: 4, residual_probability: 1, safeguard_ids: ['g1', 'g2', 'g3'], pl_severity: 'S2', pl_frequency: 'F2', pl_avoidance: 'P1' }

  assert.deepEqual(rules.plProblems(row, guards), ['Normal operation: Front light curtain has no performance level recorded; this hazard needs PL d or higher.'])
  assert.deepEqual(rules.plProblems(row, guards.map(g => (g.id === 'g1' ? { ...g, performance_level: 'c' } : g))), ['Normal operation: Front light curtain is PL c, below the required PL d.'])
  assert.deepEqual(rules.plProblems(row, guards.map(g => (g.id === 'g1' ? { ...g, performance_level: 'd' } : g))), [])
  assert.deepEqual(rules.plProblems({ ...row, pl_frequency: null, pl_avoidance: null }, guards), ['Normal operation: choose S, F and P to work out the required performance level, or clear them.'])
  assert.deepEqual(rules.plProblems({ ...row, pl_severity: null, pl_frequency: null, pl_avoidance: null }, guards), [])
  assert.ok(
    rules.assessmentProblems({ assessed_on: 'x', assessor_personnel_id: 'p' }, [row], [], settings, guards).includes('Normal operation: Front light curtain has no performance level recorded; this hazard needs PL d or higher.')
  )
})
