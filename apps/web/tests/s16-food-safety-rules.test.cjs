/**
 * Slice 16: unit tests for src/lib/forgeFoodSafetyRules.ts (settings, products, suppliers, plans and readiness,
 * monitoring limits and due times, records review, deviations, verification, lots, genealogy and trace, recall
 * summary, sanitation schedules, environmental monitoring and management of change).
 * Run: node --experimental-strip-types --test apps/web/tests/s16-food-safety-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFoodSafetyRules.ts'))

const TODAY = '2026-12-03'
const NOW = '2026-12-03T15:00:00.000Z'
const L1 = '00000000-0000-4000-8000-000000000001'
const P1 = '00000000-0000-4000-8000-000000000002'
const S1 = '00000000-0000-4000-8000-000000000003'
const U1 = '00000000-0000-4000-8000-000000000004'
const U2 = '00000000-0000-4000-8000-000000000005'

test('dates: addDays, addMonths clamps, working days skip weekends', () => {
  assert.equal(rules.addDays('2026-12-03', 30), '2027-01-02')
  assert.equal(rules.addMonths('2026-01-31', 1), '2026-02-28')
  assert.equal(rules.addMonths('2026-12-03', 36), '2029-12-03')
  // Thursday + 7 working days = the following Monday week (skips two weekends).
  assert.equal(rules.addWorkingDays('2026-12-03', 7), '2026-12-14')
  assert.equal(rules.addWorkingDays('2026-12-04', 1), '2026-12-07', 'Friday + 1 working day = Monday')
  assert.equal(rules.daysBetween('2026-12-01', '2026-12-03'), 2)
  assert.equal(rules.subtractWorkingDays('2026-12-15', 7), '2026-12-04')
  // A record from 12-03 is overdue exactly when it was made before subtractWorkingDays(today, 7).
  assert.equal(
    '2026-12-03' < rules.subtractWorkingDays('2026-12-14', 7),
    rules.recordsReviewOverdue('2026-12-03T10:00:00Z', 7, '2026-12-14')
  )
  assert.equal(
    '2026-12-03' < rules.subtractWorkingDays('2026-12-15', 7),
    rules.recordsReviewOverdue('2026-12-03T10:00:00Z', 7, '2026-12-15')
  )
})

test('cleanSettings caps records review at 7 working days and reanalysis at 36 months', () => {
  assert.match(rules.cleanSettings({ ...rules.DEFAULT_SETTINGS, recordsReviewDays: 8 }).error, /7 working days/)
  assert.match(rules.cleanSettings({ ...rules.DEFAULT_SETTINGS, reanalysisMonths: 48 }).error, /3 years/)
  assert.match(rules.cleanSettings({ ...rules.DEFAULT_SETTINGS, mockRecallTargetMinutes: 5 }).error, /mock recall/)
  assert.deepEqual(rules.cleanSettings({ ...rules.DEFAULT_SETTINGS, recordsReviewDays: '5' }), {
    ...rules.DEFAULT_SETTINGS,
    recordsReviewDays: 5
  })
})

test('products: allergens from the Big 9 only, in list order', () => {
  assert.match(rules.cleanProductInput({ name: '' }).error, /name/)
  assert.match(rules.cleanProductInput({ name: 'Rice', allergens: ['gluten'] }).error, /allergens/)
  assert.match(rules.cleanProductInput({ name: 'Rice', shelfLifeDays: '0' }).error, /Shelf life/)

  const product = rules.cleanProductInput({
    name: '  Long   Grain White Rice ',
    code: 'lgw-25',
    allergens: ['sesame', 'milk', 'milk'],
    shelfLifeDays: '730'
  })

  assert.equal(product.name, 'Long Grain White Rice')
  assert.equal(product.code, 'LGW-25')
  assert.deepEqual(product.allergens, ['milk', 'sesame'])
  assert.equal(product.shelfLifeDays, 730)
})

test('suppliers: email, risk, usable statuses and status changes', () => {
  assert.match(rules.cleanSupplierInput({ name: 'A', contactEmail: 'nope' }).error, /email/)
  assert.match(rules.cleanSupplierInput({ name: 'A', riskLevel: 'extreme' }).error, /risk/)
  assert.equal(rules.cleanSupplierInput({ name: 'Delta Farms' }).riskLevel, 'medium')
  assert.equal(rules.supplierUsable('approved'), true)
  assert.equal(rules.supplierUsable('conditional'), true)
  assert.equal(rules.supplierUsable('pending'), false)
  assert.equal(rules.supplierUsable('suspended'), false)
  assert.match(rules.supplierStatusChange('approved', 'suspended', null).error, /reason/)
  assert.match(rules.supplierStatusChange('approved', 'approved', null).error, /already/)
  assert.deepEqual(rules.supplierStatusChange('pending', 'approved', null), { ok: true })
})

test('plan, step and hazard inputs', () => {
  assert.match(rules.cleanPlanInput({ title: 'Plan' }).error, /facility/)
  assert.match(rules.cleanPlanInput({ title: 'Plan', locationId: L1, productIds: ['x'] }).error, /products/)
  assert.deepEqual(rules.cleanPlanInput({ title: ' Rice  Mill FSP ', locationId: L1, productIds: [P1, P1] }), {
    title: 'Rice Mill FSP',
    locationId: L1,
    scope: null,
    productIds: [P1],
    pcqiUserId: null
  })

  assert.match(rules.cleanStepInput({ sequence: 0, name: 'Receiving', stepType: 'receiving' }).error, /step number/)
  assert.match(rules.cleanStepInput({ sequence: 1, name: 'Receiving', stepType: 'bogus' }).error, /step type/)
  assert.equal(rules.cleanStepInput({ sequence: '10', name: 'Receiving', stepType: 'receiving' }).sequence, 10)

  assert.match(
    rules.cleanHazardInput({
      stepId: S1,
      hazardType: 'biological',
      description: 'Salmonella',
      severity: 'high',
      likelihood: 'low'
    }).error,
    /justification/
  )

  const hazard = rules.cleanHazardInput({
    stepId: S1,
    hazardType: 'physical',
    description: 'Metal fragments',
    severity: 'high',
    likelihood: 'medium',
    requiresControl: 'on',
    justification: 'Mill wear parts'
  })

  assert.equal(hazard.requiresControl, true)
  assert.equal(rules.suggestsControl('high', 'low'), true)
  assert.equal(rules.suggestsControl('medium', 'medium'), true)
  assert.equal(rules.suggestsControl('low', 'medium'), false)
})

test('control input: numeric limits, pass/fail, CCP needs corrective action and verification', () => {
  const base = {
    stepId: S1,
    controlType: 'ccp',
    code: 'ccp-1',
    name: 'Metal detection',
    measureType: 'numeric',
    parameter: 'Temp',
    criticalMin: '71',
    monitoringProcedure: 'Probe',
    frequencyMinutes: '60',
    correctiveActionProcedure: 'Hold',
    verificationProcedure: 'Review'
  }

  assert.match(rules.cleanControlInput({ ...base, criticalMin: '', criticalMax: '' }).error, /minimum or maximum/)
  assert.match(rules.cleanControlInput({ ...base, criticalMin: '80', criticalMax: '70' }).error, /above the maximum/)
  assert.match(rules.cleanControlInput({ ...base, criticalMin: 'hot' }).error, /numbers/)
  assert.match(rules.cleanControlInput({ ...base, correctiveActionProcedure: '' }).error, /corrective action/)
  assert.match(rules.cleanControlInput({ ...base, verificationProcedure: '' }).error, /verification/)
  assert.match(rules.cleanControlInput({ ...base, frequencyMinutes: '0' }).error, /frequency/)

  const ccp = rules.cleanControlInput(base)

  assert.equal(ccp.code, 'CCP-1')
  assert.equal(ccp.criticalMin, 71)
  assert.equal(ccp.criticalMax, null)

  const passFail = rules.cleanControlInput({
    ...base,
    controlType: 'allergen',
    measureType: 'pass_fail',
    parameter: '',
    criticalMin: '',
    correctiveActionProcedure: '',
    verificationProcedure: ''
  })

  assert.equal(passFail.measureType, 'pass_fail')
  assert.equal(passFail.criticalMin, null)
})

test('planReadiness lists what blocks review', () => {
  const steps = [{ id: S1, name: 'Detect' }]
  const hazards = [
    { id: 'h1', description: 'Metal', requires_control: true },
    { id: 'h2', description: 'Dust', requires_control: false }
  ]
  const control = {
    id: 'c1',
    code: 'CCP-1',
    hazard_id: 'h1',
    control_type: 'ccp',
    measure_type: 'pass_fail',
    critical_min: null,
    critical_max: null,
    corrective_action_procedure: 'x',
    verification_procedure: 'y',
    active: true
  }

  assert.deepEqual(rules.planReadiness({ steps, hazards, controls: [control], productCount: 1 }), [])

  const codes = rules
    .planReadiness({ steps: [], hazards, controls: [{ ...control, active: false }], productCount: 0 })
    .map(item => item.code)

  assert.deepEqual(codes, ['no_products', 'no_steps', 'uncontrolled_h1'])

  const ccpCodes = rules
    .planReadiness({
      steps,
      hazards,
      controls: [{ ...control, measure_type: 'numeric', verification_procedure: null }],
      productCount: 1
    })
    .map(item => item.code)

  assert.deepEqual(ccpCodes, ['limits_c1', 'ccp_c1'])
})

test('plan moves and approval separation of duties', () => {
  assert.equal(rules.planMoveAllowed('draft', 'in_review'), true)
  assert.equal(rules.planMoveAllowed('draft', 'approved'), false, 'no approving without review')
  assert.equal(rules.planMoveAllowed('approved', 'draft'), false, 'approved plans change by revision only')
  assert.equal(rules.planMoveAllowed('superseded', 'approved'), false)
  assert.match(rules.canApprovePlan({ status: 'in_review', submittedBy: U1, approverId: U1 }).error, /other than/)
  assert.match(rules.canApprovePlan({ status: 'draft', submittedBy: U1, approverId: U2 }).error, /in review/)
  assert.deepEqual(rules.canApprovePlan({ status: 'in_review', submittedBy: U1, approverId: U2 }), { ok: true })
  assert.equal(rules.reanalysisDue('2026-12-03', 36), '2029-12-03')
})

test('withinLimits is inclusive; pass/fail must pass', () => {
  const ccp = { measure_type: 'numeric', critical_min: '71', critical_max: null }

  assert.equal(rules.withinLimits(ccp, { numericValue: 71, passed: null }), true)
  assert.equal(rules.withinLimits(ccp, { numericValue: 70.9, passed: null }), false)
  assert.equal(
    rules.withinLimits(
      { measure_type: 'numeric', critical_min: 2, critical_max: 4.6 },
      { numericValue: 4.6, passed: null }
    ),
    true
  )
  assert.equal(
    rules.withinLimits(
      { measure_type: 'numeric', critical_min: null, critical_max: 14 },
      { numericValue: 14.2, passed: null }
    ),
    false
  )
  assert.equal(
    rules.withinLimits(
      { measure_type: 'pass_fail', critical_min: null, critical_max: null },
      { numericValue: null, passed: false }
    ),
    false
  )
  assert.equal(
    rules.describeLimits({ measure_type: 'numeric', critical_min: null, critical_max: 14, unit: '%' }),
    '≤ 14 %'
  )
  assert.equal(
    rules.describeLimits({ measure_type: 'numeric', critical_min: 2, critical_max: 4, unit: 'mm' }),
    '2 to 4 mm'
  )
})

test('cleanReading: value or pass/fail, no future or stale entries', () => {
  const C = S1

  assert.match(rules.cleanReading({ controlId: C }, 'numeric', NOW).error, /measured value/)
  assert.match(rules.cleanReading({ controlId: C, passed: 'maybe' }, 'pass_fail', NOW).error, /pass or fail/)
  assert.match(
    rules.cleanReading({ controlId: C, numericValue: '12', recordedAt: '2026-12-03T18:00' }, 'numeric', NOW).error,
    /future/
  )
  assert.match(
    rules.cleanReading({ controlId: C, numericValue: '12', recordedAt: '2026-11-20T08:00' }, 'numeric', NOW).error,
    /late entry/
  )
  assert.equal(rules.cleanReading({ controlId: C, numericValue: '13.4' }, 'numeric', NOW).numericValue, 13.4)
  assert.equal(rules.cleanReading({ controlId: C, passed: 'fail' }, 'pass_fail', NOW).passed, false)
})

test('monitoringDue and records review deadline', () => {
  const at = minutesAgo => new Date(new Date(NOW).getTime() - minutesAgo * 60_000).toISOString()

  assert.equal(
    rules.monitoringDue({ frequencyMinutes: 60, lastRecordedAt: null, nowIso: NOW, graceMinutes: 15 }),
    'never'
  )
  assert.equal(
    rules.monitoringDue({ frequencyMinutes: 60, lastRecordedAt: at(10), nowIso: NOW, graceMinutes: 15 }),
    'ok'
  )
  assert.equal(
    rules.monitoringDue({ frequencyMinutes: 60, lastRecordedAt: at(55), nowIso: NOW, graceMinutes: 15 }),
    'due_soon'
  )
  assert.equal(
    rules.monitoringDue({ frequencyMinutes: 60, lastRecordedAt: at(74), nowIso: NOW, graceMinutes: 15 }),
    'due_soon',
    'inside the grace window'
  )
  assert.equal(
    rules.monitoringDue({ frequencyMinutes: 60, lastRecordedAt: at(76), nowIso: NOW, graceMinutes: 15 }),
    'overdue'
  )
  assert.equal(rules.recordsReviewDeadline('2026-12-03T10:00:00Z', 7), '2026-12-14')
  assert.equal(rules.recordsReviewOverdue('2026-12-03T10:00:00Z', 7, '2026-12-14'), false)
  assert.equal(rules.recordsReviewOverdue('2026-12-03T10:00:00Z', 7, '2026-12-15'), true)
  assert.equal(rules.frequencyLabel(60), 'Hourly')
  assert.equal(rules.frequencyLabel(240), 'Every 4 hours')
  assert.equal(rules.frequencyLabel(1440), 'Daily')
})

test('deviations: input, closeout per 117.150, disposition → lot status', () => {
  assert.match(rules.cleanDeviationInput({ planId: P1 }).error, /what went wrong/)
  assert.match(rules.cleanDeviationInput({ planId: P1, description: 'x', lotIds: ['nope'] }).error, /lots/)

  const closeout = {
    rootCause: 'Worn screen',
    correctiveAction: 'Replaced screen',
    preventRecurrence: 'Weekly screen check',
    disposition: 'destroyed'
  }

  assert.match(rules.cleanDeviationCloseout({ ...closeout, rootCause: '' }, true).error, /root cause/)
  assert.match(rules.cleanDeviationCloseout({ ...closeout, disposition: 'hold' }, true).error, /final disposition/)
  assert.match(
    rules.cleanDeviationCloseout({ ...closeout, disposition: 'not_applicable' }, true).error,
    /Lots are affected/
  )
  assert.equal(
    rules.cleanDeviationCloseout({ ...closeout, disposition: 'not_applicable' }, false).disposition,
    'not_applicable'
  )
  assert.equal(rules.lotStatusForDisposition('released_after_evaluation'), 'released')
  assert.equal(rules.lotStatusForDisposition('destroyed'), 'destroyed')
  assert.equal(rules.lotStatusForDisposition('diverted'), 'rejected')
  assert.equal(rules.lotStatusForDisposition('not_applicable'), null)
  assert.equal(rules.deviationSeverity('ccp'), 'high')
  assert.equal(rules.deviationSeverity('sanitation'), 'moderate')
})

test('verification needs findings when unacceptable', () => {
  const base = { planId: P1, verificationType: 'calibration', performedOn: TODAY, result: 'unacceptable' }

  assert.match(rules.cleanVerificationInput(base, TODAY).error, /what was found/)
  assert.match(
    rules.cleanVerificationInput({ ...base, performedOn: '2026-12-04', findings: 'x' }, TODAY).error,
    /future/
  )
  assert.equal(rules.cleanVerificationInput({ ...base, result: 'acceptable' }, TODAY).acceptable, true)
})

test('lots: input, initial status from supplier, moves', () => {
  const base = {
    lotNumber: ' pr 2026 1203 a ',
    lotType: 'ingredient',
    locationId: L1,
    materialName: 'Rough rice',
    supplierId: S1,
    quantity: '48,000',
    unit: 'lb',
    producedOn: TODAY
  }

  assert.equal(rules.cleanLotInput(base, TODAY).lotNumber, 'PR-2026-1203-A')
  assert.equal(rules.cleanLotInput(base, TODAY).quantity, 48000)
  assert.match(rules.cleanLotInput({ ...base, supplierId: '' }, TODAY).error, /supplier/)
  assert.match(rules.cleanLotInput({ ...base, lotType: 'finished' }, TODAY).error, /product/)
  assert.match(rules.cleanLotInput({ ...base, producedOn: '2026-12-04' }, TODAY).error, /future/)
  assert.match(rules.cleanLotInput({ ...base, expiresOn: '2026-12-01' }, TODAY).error, /expires before/)
  assert.match(rules.cleanLotInput({ ...base, lotNumber: '#1' }, TODAY).error, /lot number/)
  assert.equal(rules.cleanLotInput({ ...base, lotType: 'finished', productId: P1 }, TODAY).materialName, null)

  assert.equal(rules.initialLotStatus({ lotType: 'ingredient', supplierStatus: 'approved' }), 'pending')
  assert.equal(rules.initialLotStatus({ lotType: 'ingredient', supplierStatus: 'suspended' }), 'on_hold')
  assert.equal(rules.initialLotStatus({ lotType: 'finished', supplierStatus: null }), 'pending')

  assert.match(rules.lotMove({ from: 'released', to: 'on_hold', openDeviations: 0, reason: null }).error, /reason/)
  assert.match(
    rules.lotMove({ from: 'on_hold', to: 'released', openDeviations: 1, reason: 'ok' }).error,
    /open deviation/
  )
  assert.match(
    rules.lotMove({ from: 'on_hold', to: 'released', openDeviations: 0, reason: null }).error,
    /safe to release/
  )
  assert.deepEqual(rules.lotMove({ from: 'pending', to: 'released', openDeviations: 0, reason: null }), { ok: true })
  assert.match(
    rules.lotMove({ from: 'destroyed', to: 'on_hold', openDeviations: 0, reason: 'x' }).error,
    /pending or released/
  )
  assert.match(rules.lotMove({ from: 'destroyed', to: 'rejected', openDeviations: 0, reason: 'x' }).error, /out of use/)
})

test('genealogy: cycles, trace forward/backward, released inputs only', () => {
  // A (rice) + B (bags) -> C (WIP) -> D (finished); E (other rice) -> D
  const edges = [
    { input_lot_id: 'A', output_lot_id: 'C' },
    { input_lot_id: 'B', output_lot_id: 'C' },
    { input_lot_id: 'C', output_lot_id: 'D' },
    { input_lot_id: 'E', output_lot_id: 'D' }
  ]

  assert.equal(rules.createsCycle(edges, 'D', 'A'), true, 'D is made from A')
  assert.equal(rules.createsCycle(edges, 'A', 'A'), true)
  assert.equal(rules.createsCycle(edges, 'E', 'C'), false)

  const forward = rules.traceLots({ startLotId: 'A', edges, direction: 'forward' })

  assert.deepEqual(forward.lotIds.sort(), ['A', 'C', 'D'])
  assert.equal(forward.depthById.D, 2)

  const backward = rules.traceLots({ startLotId: 'D', edges, direction: 'backward' })

  assert.deepEqual(backward.lotIds.sort(), ['A', 'B', 'C', 'D', 'E'])
  assert.equal(backward.depthById.A, -2)

  const both = rules.traceLots({ startLotId: 'C', edges, direction: 'both' })

  assert.deepEqual(both.lotIds.sort(), ['A', 'B', 'C', 'D'], 'E is a sibling input, not upstream of C')
  assert.equal(rules.inputUsable('released'), true)
  assert.equal(rules.inputUsable('on_hold'), false)
})

test('shipments and recall summary', () => {
  assert.match(
    rules.cleanShipmentInput({ customerName: '', shippedOn: TODAY, quantity: 1, unit: 'cs' }, TODAY).error,
    /customer/
  )
  assert.match(
    rules.cleanShipmentInput({ customerName: 'A', shippedOn: '2026-12-09', quantity: 1, unit: 'cs' }, TODAY).error,
    /future/
  )
  assert.equal(rules.shippable({ status: 'on_hold', lot_type: 'finished' }), false)
  assert.equal(rules.shippable({ status: 'released', lot_type: 'ingredient' }), false)
  assert.equal(rules.shippable({ status: 'released', lot_type: 'finished' }), true)

  const summary = rules.recallSummary({
    lots: [
      { id: 'C', status: 'released', quantity: 100, unit: 'cs' },
      { id: 'D', status: 'destroyed', quantity: 50, unit: 'cs' }
    ],
    shipments: [
      { lot_id: 'C', customer_name: 'Gulf Grocers', quantity: 40, unit: 'cs' },
      { lot_id: 'C', customer_name: 'gulf grocers', quantity: 10.5, unit: 'cs' },
      { lot_id: 'X', customer_name: 'Elsewhere', quantity: 1, unit: 'cs' }
    ],
    startedAt: '2026-12-03T08:00:00Z',
    completedAt: '2026-12-03T09:35:00Z',
    targetMinutes: 120
  })

  assert.equal(summary.lotCount, 2)
  assert.equal(summary.lotsInPlant, 1)
  assert.equal(summary.shipmentCount, 2)
  assert.deepEqual(summary.customers, [{ customer: 'Gulf Grocers', shipments: 2, quantities: { cs: 50.5 } }])
  assert.equal(summary.minutes, 95)
  assert.equal(summary.withinTarget, true)
})

test('prerequisite programs: schedule tasks, due states, completions', () => {
  assert.match(rules.cleanProgramInput({ programType: 'nope', name: 'x', locationId: L1 }).error, /program type/)
  assert.match(
    rules.cleanScheduleTaskInput({ name: 'Clean husker', frequencyDays: 0, firstDueOn: TODAY }).error,
    /Frequency/
  )
  assert.equal(
    rules.cleanScheduleTaskInput({
      name: 'Clean husker',
      frequencyDays: '7',
      firstDueOn: TODAY,
      requiresVerification: 'on'
    }).requiresVerification,
    true
  )
  assert.equal(rules.taskDueState('2026-12-02', TODAY, 14), 'overdue')
  assert.equal(rules.taskDueState('2026-12-05', TODAY, 14), 'due_soon')
  assert.equal(rules.taskDueState('2026-12-20', TODAY, 14), 'scheduled')
  assert.equal(
    rules.nextDueAfter({ completedOn: TODAY, frequencyDays: 7, passed: true, currentDue: '2026-12-01' }),
    '2026-12-10'
  )
  assert.equal(
    rules.nextDueAfter({ completedOn: TODAY, frequencyDays: 7, passed: false, currentDue: '2026-12-01' }),
    '2026-12-01'
  )
  assert.match(rules.cleanCompletionInput({ result: 'fail' }, TODAY).error, /what failed/)
  assert.equal(rules.cleanCompletionInput({ result: 'pass' }, TODAY).completedOn, TODAY)
})

test('environmental monitoring: sites, results, follow-up', () => {
  assert.match(
    rules.cleanEmpSiteInput({
      siteCode: 'Z1-01',
      zone: 5,
      description: 'x',
      tests: ['atp'],
      frequencyDays: 7,
      firstDueOn: TODAY
    }).error,
    /zone/
  )
  assert.match(
    rules.cleanEmpSiteInput({
      siteCode: 'Z1-01',
      zone: 1,
      description: 'Packer chute',
      tests: ['atp'],
      frequencyDays: 7,
      firstDueOn: TODAY
    }).error,
    /RLU/
  )

  const site = rules.cleanEmpSiteInput({
    siteCode: 'z1-01',
    zone: '1',
    description: 'Packer chute',
    tests: ['listeria_spp', 'atp'],
    frequencyDays: 7,
    firstDueOn: TODAY,
    atpLimit: '150'
  })

  assert.equal(site.siteCode, 'Z1-01')
  assert.deepEqual(site.tests, ['listeria_spp', 'atp'])
  assert.match(rules.cleanSampleInput({ test: 'salmonella' }, site.tests).error, /tests set up/)

  assert.deepEqual(rules.sampleResult({ test: 'atp', value: '149', result: null, atpLimit: 150 }), {
    result: 'negative',
    value: 149
  })
  assert.deepEqual(rules.sampleResult({ test: 'atp', value: '151', result: null, atpLimit: 150 }), {
    result: 'positive',
    value: 151
  })
  assert.match(
    rules.sampleResult({ test: 'listeria_spp', value: null, result: 'pending', atpLimit: null }).error,
    /negative or positive/
  )

  assert.equal(rules.empFollowUp({ zone: 1, test: 'listeria_monocytogenes', result: 'positive' }).severity, 'critical')
  assert.equal(rules.empFollowUp({ zone: 1, test: 'listeria_monocytogenes', result: 'positive' }).holdProduct, true)
  assert.equal(rules.empFollowUp({ zone: 3, test: 'listeria_spp', result: 'positive' }).severity, 'moderate')
  assert.equal(rules.empFollowUp({ zone: 3, test: 'listeria_spp', result: 'negative' }).needsCapa, false)
})

test('management of change: input, moves, separation of duties, plan revision gate', () => {
  const base = {
    title: 'Switch to new parboil supplier',
    changeType: 'supplier',
    locationId: L1,
    description: 'New supplier',
    reason: 'Cost',
    impact: 'low'
  }

  assert.match(rules.cleanChangeInput({ ...base, impact: 'high' }, TODAY).error, /risk assessment/)
  assert.match(
    rules.cleanChangeInput({ ...base, requiresPlanRevision: 'on' }, TODAY).error,
    /plan that must be revised/
  )
  assert.match(rules.cleanChangeInput({ ...base, temporary: 'on' }, TODAY).error, /ends/)
  assert.equal(
    rules.cleanChangeInput({ ...base, temporary: 'on', expiresOn: '2027-01-01' }, TODAY).expiresOn,
    '2027-01-01'
  )

  const step = overrides =>
    rules.changeStep({
      from: 'submitted',
      to: 'approved',
      actorId: U2,
      requestedBy: U1,
      reason: null,
      requiresPlanRevision: false,
      revisionStatus: null,
      ...overrides
    })

  assert.deepEqual(step({}), { ok: true })
  assert.match(step({ actorId: U1 }).error, /other than the requester/)
  assert.match(step({ to: 'rejected' }).error, /reason/)
  assert.match(step({ from: 'draft' }).error, /can't be moved/)
  assert.match(
    step({ from: 'approved', to: 'implemented', requiresPlanRevision: true, revisionStatus: 'in_review' }).error,
    /must be approved/
  )
  assert.deepEqual(
    step({ from: 'approved', to: 'implemented', requiresPlanRevision: true, revisionStatus: 'approved' }),
    { ok: true }
  )
  assert.match(step({ from: 'implemented', to: 'verified' }).error, /verified as effective/)
  assert.equal(rules.changeMoveAllowed('verified', 'draft'), false)
})
