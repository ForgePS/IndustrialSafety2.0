/**
 * Port slice 25 (Manufacturing Safety): unit tests for src/lib/forgeManufacturingRules.ts (mirrors of the SQL rules).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s25-manufacturing-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeManufacturingRules.ts'))

const allYes = () => Object.fromEntries(rules.MFG_STARTUP_CHECKLIST.map(item => [item.key, 'yes']))

test('startup check: a failed critical item holds the line, others start it conditionally', () => {
  assert.deepEqual(rules.evaluateStartup(allYes()), { complete: true, missing: [], problems: [], result: 'pass' })
  assert.equal(rules.evaluateStartup({ ...allYes(), guards: 'no' }).result, 'hold')
  assert.equal(rules.evaluateStartup({ ...allYes(), loto_removed: 'no' }).result, 'hold')
  const leaks = rules.evaluateStartup({ ...allYes(), leaks: 'no' })

  assert.equal(leaks.result, 'conditional')
  assert.deepEqual(leaks.problems, ['There are hydraulic, air or fluid leaks.'])
  assert.equal(rules.evaluateStartup(allYes(), ['Pat Lee has no current Press training.']).result, 'conditional')
  const missing = rules.evaluateStartup({ ...allYes(), e_stops: 'na', lighting: undefined })

  assert.equal(missing.complete, false)
  assert.deepEqual(missing.missing, ['e_stops', 'lighting'], 'e-stops cannot be not applicable')
  assert.equal(rules.evaluateStartup({ ...allYes(), interlocks: 'na' }).complete, true, 'interlocks can be n/a')
})

test('risk bands from severity x likelihood', () => {
  assert.equal(rules.riskBand(2, 2), 'low')
  assert.equal(rules.riskBand(1, 5), 'medium')
  assert.equal(rules.riskBand(3, 3), 'medium')
  assert.equal(rules.riskBand(2, 5), 'high')
  assert.equal(rules.riskBand(4, 4), 'high')
  assert.equal(rules.riskBand(4, 5), 'critical')
  assert.equal(rules.riskBand(null, 3), null)
  assert.equal(rules.weakControlsOnly([{ level: 'ppe' }, { level: 'administrative' }], 'high'), true)
  assert.equal(rules.weakControlsOnly([{ level: 'ppe' }, { level: 'engineering' }], 'high'), false)
  assert.equal(rules.weakControlsOnly([{ level: 'ppe' }], 'medium'), false)
  assert.deepEqual(rules.sortControls([{ level: 'ppe' }, { level: 'elimination' }, { level: 'engineering' }]).map(item => item.level), ['elimination', 'engineering', 'ppe'])
})

test('noise (OSHA 1910.95): permitted time, bands, dose and TWA', () => {
  assert.equal(rules.noisePermittedHours(90), 8)
  assert.equal(rules.noisePermittedHours(95), 4)
  assert.equal(rules.noisePermittedHours(100), 2)
  assert.equal(rules.noisePermittedHours(85), 16)
  assert.equal(rules.noiseBand(84.9), 'below_action')
  assert.equal(rules.noiseBand(85), 'hearing_conservation')
  assert.equal(rules.noiseBand(90), 'over_pel')
  assert.equal(rules.noiseBand(null), null)
  assert.equal(rules.noiseDose([{ dba: 90, hours: 8 }]), 100)
  assert.equal(rules.noiseDose([{ dba: 95, hours: 4 }, { dba: 90, hours: 4 }]), 150)
  assert.equal(rules.noiseDose([{ dba: 75, hours: 8 }]), 0, 'under 80 dBA does not count')
  assert.equal(rules.twaFromDose(100), 90)
  assert.equal(rules.twaFromDose(50), 85)
  assert.equal(rules.twaFromDose(200), 95)
})

test('NIOSH lifting equation matches the SQL (forge_mfg_niosh_rwl)', () => {
  // Ideal lift: every multiplier 1 -> the 51 lb load constant.
  assert.equal(rules.nioshRwl({ h: 10, v: 30, d: 10, a: 0, perMin: 0.2, duration: 'short', coupling: 'good' }).rwl, 51)
  // Same inputs as the SQL check in the migration smoke: 6.6 lb.
  const lift = rules.nioshRwl({ h: 20, v: 10, d: 30, a: 45, perMin: 4, duration: 'long', coupling: 'poor' })

  assert.equal(lift.rwl, 6.6)
  assert.equal(lift.hm, 0.5)
  assert.equal(lift.fm, 0.45)
  assert.equal(lift.cm, 0.9)
  assert.equal(rules.liftingIndex(30, 6.6), 4.55)
  assert.equal(rules.liftBand(4.55), 'high')
  assert.equal(rules.liftBand(1.5), 'increased')
  assert.equal(rules.liftBand(1), 'acceptable')
  assert.equal(rules.liftingIndex(10, 0), 99, 'an impossible lift')
  // Out of range: hands beyond 25 in, or more than 15 lifts a minute.
  assert.equal(rules.nioshRwl({ h: 26, v: 30, d: 10, perMin: 1 }).rwl, 0)
  assert.equal(rules.nioshFm(16, 'short', 40), 0)
  // Between rows uses the next row up; V >= 30 columns differ at high rates.
  assert.equal(rules.nioshFm(3.5, 'moderate', 40), 0.72)
  assert.equal(rules.nioshFm(9, 'long', 20), 0)
  assert.equal(rules.nioshFm(9, 'long', 40), 0.15)
  assert.equal(rules.nioshFm(0, 'long', 40), 0.85)
})

test('hazard problems mirror forge_mfg_hazard_save', () => {
  const base = { category: 'caught_in', description: 'Nip point at roller', severity: 4, likelihood: 3 }

  assert.deepEqual(rules.hazardProblems(base), [])
  assert.ok(rules.hazardProblems({ ...base, category: 'x' }).includes('Choose the kind of hazard.'))
  assert.ok(rules.hazardProblems({ ...base, residual_severity: 4 }).includes('Rate both residual severity and likelihood, or neither.'))
  assert.ok(rules.hazardProblems({ ...base, residual_severity: 4, residual_likelihood: 4, controls: [{ level: 'engineering', text: 'Guard' }] }).includes("The residual risk can't be higher than the risk before controls."))
  assert.ok(rules.hazardProblems({ ...base, residual_severity: 2, residual_likelihood: 2 }).includes('List the controls that bring the risk down to the residual rating.'))
  assert.ok(rules.hazardProblems({ ...base, controls: [{ level: 'hope', text: 'x' }] }).includes('Each control needs its level (elimination to PPE) and what it is.'))
  assert.ok(rules.hazardProblems({ ...base, category: 'noise' }).includes('Give the 8-hour TWA noise level (dBA).'))
  assert.equal(rules.hazardProblems({ ...base, category: 'ergonomic_lifting' }).length, 0, 'the lifting equation is optional')
  assert.equal(rules.hazardProblems({ ...base, category: 'ergonomic_lifting', lift_load_lb: 30, lift_h_in: 10 }).length, 1)
})

test('stops hold the line for injuries, guard bypass and fire; changeovers need energy control', () => {
  assert.equal(rules.stopHoldsLine('injury', false, false), true)
  assert.equal(rules.stopHoldsLine('near_miss', true, false), true)
  assert.equal(rules.stopHoldsLine('guard_bypass', false, false), true)
  assert.equal(rules.stopHoldsLine('near_miss', false, false), false)
  assert.equal(rules.stopHoldsLine('near_miss', false, true), true)
  const ok = { to_product: 'B', energy_control: 'loto', loto_procedure_id: 'x', guards_restored: true, tools_removed: true, lineHasLoto: true }

  assert.deepEqual(rules.changeoverProblems(ok), [])
  assert.deepEqual(rules.changeoverProblems({ ...ok, energy_control: 'not_needed' }), ['Machines on this line have LOTO procedures: record lockout or the minor servicing exception.'])
  assert.deepEqual(rules.changeoverProblems({ ...ok, energy_control: 'not_needed', lineHasLoto: false }), [])
  assert.deepEqual(rules.changeoverProblems({ ...ok, loto_procedure_id: null }), ['Choose the LOTO procedure used.'])
  assert.equal(rules.changeoverProblems({ ...ok, energy_control: 'minor_servicing', alternative_protection: 'x' }).length, 1)
  assert.equal(rules.changeoverProblems({ ...ok, guards_restored: false }).length, 1)
  assert.equal(rules.changeoverProblems({ ...ok, lineOnHold: true })[0], 'The line is on safety hold.')
})

test('settings, dates and trends', () => {
  assert.deepEqual(rules.mfgSettingsProblems(rules.DEFAULT_MFG_SETTINGS), [])
  assert.equal(rules.mfgSettingsProblems({ ...rules.DEFAULT_MFG_SETTINGS, hazard_review_months: 0 }).length, 1)
  assert.equal(rules.dueState('2026-12-01', '2026-11-27', 14), 'due_soon')
  assert.equal(rules.dueState('2026-11-26', '2026-11-27', 14), 'overdue')
  assert.equal(rules.stopReviewDue({ status: 'resumed', resumed_at: '2026-11-20T10:00:00Z', occurred_at: '2026-11-20T09:00:00Z' }), '2026-11-23')
  assert.equal(rules.stopReviewDue({ status: 'reviewed', occurred_at: '2026-11-20T09:00:00Z' }), null)
  assert.deepEqual(rules.lastMonths('2026-02-10', 3), ['2025-12', '2026-01', '2026-02'])
  const stops = [
    { occurred_at: '2026-10-03T10:00:00Z', injury: true, holds_line: true, category: 'injury' },
    { occurred_at: '2026-11-01T10:00:00Z', injury: false, holds_line: true, category: 'guard_bypass' },
    { occurred_at: '2026-11-02T10:00:00Z', injury: false, holds_line: false, category: 'near_miss' },
    { occurred_at: '2026-11-05T10:00:00Z', injury: false, holds_line: false, category: 'near_miss' }
  ]

  assert.deepEqual(rules.stopsByMonth(stops, ['2026-10', '2026-11']), [
    { month: '2026-10', total: 1, injuries: 1, holds: 0, other: 0 },
    { month: '2026-11', total: 3, injuries: 0, holds: 1, other: 2 }
  ])
  assert.deepEqual(rules.countBy(stops, stop => stop.category)[0], { name: 'near_miss', count: 2 })
  assert.equal(rules.daysSinceInjury(stops, '2026-11-27'), 55)
  assert.equal(rules.daysSinceInjury([], '2026-11-27'), null)
  assert.deepEqual(rules.startupPassRate([{ check_date: '2026-11-01', result: 'pass' }, { check_date: '2026-11-02', result: 'hold' }], ['2026-10', '2026-11']), [
    { month: '2026-10', checks: 0, passRate: null },
    { month: '2026-11', checks: 2, passRate: 50 }
  ])
  assert.equal(rules.startupMissing({ status: 'active', last_startup_on: '2026-11-26' }, '2026-11-27'), true)
  assert.equal(rules.startupMissing({ status: 'safety_hold', last_startup_on: null }, '2026-11-27'), false)
  assert.equal(rules.startupMissing({ status: 'active', last_startup_on: '2026-11-27' }, '2026-11-27'), false)
})

test('display helpers and the live hazard result', () => {
  assert.equal(rules.isUuid('20000000-0000-4000-8000-000000000100'), true)
  assert.equal(rules.isUuid('x'), false)
  assert.equal(rules.numberOrNull(''), null)
  assert.equal(rules.numberOrNull('12.5'), 12.5)
  assert.equal(rules.numberOrNull('abc'), null)
  assert.equal(rules.formatDate('2026-11-27'), 'November 27, 2026')
  assert.equal(rules.monthLabel('2026-03'), 'Mar 2026')
  assert.equal(rules.todayIn('UTC', new Date('2026-11-27T23:30:00Z')), '2026-11-27')
  assert.equal(rules.todayIn('America/Chicago', new Date('2026-11-28T03:00:00Z')), '2026-11-27')
  assert.equal(rules.hourIn('UTC', new Date('2026-11-27T00:30:00Z')), 0)
  assert.equal(rules.hourIn('America/Chicago', new Date('2026-11-27T18:00:00Z')), 12)

  const lift = rules.hazardLiveResult({ category: 'ergonomic_lifting', severity: '3', likelihood: '4', lift_load_lb: '40', lift_h_in: '10', lift_v_in: '30', lift_d_in: '10', lift_a_deg: '0', lift_per_min: '1', lift_duration: 'long', lift_coupling: 'fair' })

  assert.equal(lift.band, 'high')
  assert.equal(lift.lift.rwl, 38.3)
  assert.equal(lift.lift.index, 1.04)
  assert.equal(lift.lift.band, 'increased')
  assert.equal(rules.hazardLiveResult({ category: 'ergonomic_lifting', lift_load_lb: '40', lift_h_in: '10' }).lift, null, 'no lift result until the geometry is given')
  assert.equal(rules.hazardLiveResult({ category: 'noise', lift_load_lb: '40', lift_h_in: '10', lift_v_in: '30', lift_d_in: '10', lift_per_min: '1' }).lift, null, 'lifting only for a lifting hazard')

  const noise = rules.hazardLiveResult({ category: 'noise', severity: '2', likelihood: '2', noise_twa_dba: '95' })

  assert.deepEqual(noise.noise, { band: 'over_pel', permittedHours: 4 })
  assert.equal(noise.band, 'low')
  assert.equal(rules.hazardLiveResult({ category: 'caught_in', severity: '4', likelihood: '4', controls: [{ level: 'ppe' }] }).weak, true)
  assert.equal(rules.hazardLiveResult({ category: 'caught_in', severity: '4', likelihood: '4', controls: [{ level: 'engineering' }, { level: 'ppe' }] }).weak, false)
})

test('scheduled reminders: what is due, and the startup reminder only from 10:00', () => {
  const today = '2026-06-10'
  const settings = rules.DEFAULT_MFG_SETTINGS
  const base = { line_number: 'LN-0001', name: 'Press cell', location_id: 'loc', hold_reason: null, held_at: null }
  const lines = [
    { ...base, id: 'running', status: 'active', last_startup_on: '2026-06-09' },
    { ...base, id: 'checked', status: 'active', last_startup_on: today },
    { ...base, id: 'held', status: 'safety_hold', hold_reason: 'Safety stop SS-1 is open.', held_at: '2026-06-08T15:00:00Z', last_startup_on: today },
    { ...base, id: 'idle', status: 'idle', last_startup_on: null },
    { ...base, id: 'retired', status: 'archived', last_startup_on: null }
  ]
  const hazards = [
    { id: 'soon', line_id: 'checked', hazard_number: 'HZ-0001', category: 'noise', review_due_on: '2026-06-15', status: 'open' },
    { id: 'late', line_id: 'checked', hazard_number: 'HZ-0002', category: 'noise', review_due_on: '2026-06-01', status: 'controlled' },
    { id: 'later', line_id: 'checked', hazard_number: 'HZ-0003', category: 'noise', review_due_on: '2026-09-01', status: 'open' },
    { id: 'gone', line_id: 'retired', hazard_number: 'HZ-0004', category: 'noise', review_due_on: '2026-06-01', status: 'open' }
  ]
  const stops = [
    { id: 'unreviewed', line_id: 'checked', stop_number: 'SS-1', status: 'resumed', occurred_at: '2026-06-05T10:00:00Z', resumed_at: '2026-06-05T11:00:00Z' },
    { id: 'recent', line_id: 'checked', stop_number: 'SS-2', status: 'resumed', occurred_at: '2026-06-09T10:00:00Z', resumed_at: '2026-06-09T11:00:00Z' },
    { id: 'open', line_id: 'held', stop_number: 'SS-3', status: 'open', occurred_at: '2026-06-08T15:00:00Z', resumed_at: null }
  ]
  const gaps = [{ line_id: 'checked', check_id: 'c1', check_number: 'SC-2026-00001', check_date: today, names: ['Denise Carter: Hearing Conservation'] }]
  const plan = hour => rules.mfgNoticesDue(lines, hazards, stops, gaps, { today, hour, settings, heldOn: line => line.held_at.slice(0, 10) })
  const summary = hour => plan(hour).map(item => `${item.subjectKind}/${item.stage}/${item.subjectId}/${item.dueOn}/${item.to}`).sort()

  assert.deepEqual(summary(9), [
    'hazard_review/due_soon/soon/2026-06-15/manage',
    'hazard_review/overdue/late/2026-06-01/manage',
    'line_hold/open/held/2026-06-08/manage',
    'stop_review/overdue/unreviewed/2026-06-08/manage',
    'training_gap/open/checked/2026-06-10/manage'
  ])
  assert.deepEqual(
    summary(10).filter(item => item.startsWith('startup_missing')),
    ['startup_missing/open/running/2026-06-10/operate'],
    'from 10:00 the running line without a check today is sent to operators'
  )
  assert.deepEqual(
    rules.mfgNoticesDue(lines, [], [], [], { today, hour: 12, settings: { ...settings, require_startup_check: false }, heldOn: () => null }).map(item => item.subjectKind),
    ['line_hold'],
    'no startup reminder when the company does not require the check'
  )
  const soon = plan(9).find(item => item.subjectId === 'soon')

  assert.equal(soon.title, 'Hazard review due: HZ-0001 on LN-0001')
  assert.match(soon.body, /\(in 5 days\)\.$/)
  assert.equal(soon.link, '/manufacturing/hazards/soon/edit')
})
