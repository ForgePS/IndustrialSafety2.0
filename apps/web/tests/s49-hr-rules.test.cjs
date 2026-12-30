/**
 * Slice 49: Human Resources rules (src/lib/forgeHrRules.ts): new hire form due dates, attendance steps, onboarding
 * progress, review answers and questions, pay periods, the payroll estimate and file, workforce figures and holidays.
 * Run: node --experimental-strip-types --test apps/web/tests/s49-hr-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const hr = require(path.join(__dirname, '../src/lib/forgeHrRules.ts'))

test('I-9 Section 2 is due three business days after the first day, and the new hire report after 20 days', () => {
  assert.equal(hr.addBusinessDays('2026-12-31', 3), '2027-01-05') // Thursday: Friday, Monday, Tuesday
  const rows = hr.paperwork({ i9_section1_on: '2026-12-14', w4_on: null }, '2026-12-14', '2026-12-18')
  const row = key => rows.find(item => item.key === key)

  assert.equal(row('i9_section1_on').overdue, false)
  assert.deepEqual([row('i9_section2_on').due, row('i9_section2_on').overdue], ['2026-12-17', true])
  assert.equal(row('w4_on').overdue, true)
  assert.deepEqual([row('new_hire_reported_on').due, row('new_hire_reported_on').overdue], ['2027-01-03', false])
  assert.equal(row('direct_deposit_on').overdue, false, 'direct deposit has no legal due date')
  assert.ok(hr.paperwork(null, null, '2026-12-18').every(item => !item.overdue))
})

test('attendance counts only current points and finds the step reached', () => {
  const rows = [
    { points: 3, event_on: '2026-12-01', counts_until: '2027-12-01' },
    { points: '1.5', event_on: '2026-10-01', counts_until: '2027-10-01' },
    { points: 5, event_on: '2025-12-29', counts_until: '2026-12-29' }, // runs out today
    { points: 5, event_on: '2026-11-01', counts_until: '2027-11-01', removed_at: '2026-11-02' }
  ]
  const steps = { step_coaching: null, step_verbal: 4, step_written: 6, step_final: 8, step_termination: 10 }

  assert.equal(hr.attendancePoints(rows, '2026-12-29'), 4.5)
  assert.deepEqual(
    [hr.attendanceStep(4.5, steps).reached.action, hr.attendanceStep(4.5, steps).next.at],
    ['verbal_warning', 6]
  )
  assert.equal(hr.attendanceStep(3.5, steps).reached, null)
  assert.equal(hr.attendanceStep(12, steps).reached.action, 'termination')
  assert.equal(hr.attendanceStep(12, steps).next, null)
})

test('onboarding progress counts skipped steps as finished', () => {
  const steps = [
    { status: 'done', due_on: '2026-12-01', owner: 'hr' },
    { status: 'skipped', due_on: '2026-12-01', owner: 'hr' },
    { status: 'open', due_on: '2026-12-28', owner: 'hr' },
    { status: 'open', due_on: '2026-12-29', owner: 'hr' }
  ]

  assert.deepEqual(hr.journeyProgress(steps, '2026-12-29'), { done: 2, total: 4, percent: 50, overdue: 1 })
  assert.equal(hr.stepPhase('2026-12-28', '2026-12-29', 'onboarding'), 'Before the first day')
  assert.equal(hr.stepPhase('2027-01-20', '2026-12-29', 'onboarding'), 'First month')
  assert.equal(hr.stepPhase('2027-01-20', '2026-12-29', 'offboarding'), 'After they leave')
})

test('review answers keep only this review, and questions survive a round trip', () => {
  const questions = hr.parseQuestions('Safety | Wears PPE\nSafety\n* What went well?\n\n')

  assert.deepEqual(
    questions.map(item => [item.key, item.kind]),
    [
      ['safety', 'rating'],
      ['safety_2', 'rating'],
      ['what_went_well', 'text']
    ]
  )
  assert.deepEqual(hr.parseQuestions(hr.questionsText(questions)), questions)
  const answers = hr.cleanAnswers(questions, {
    safety: { rating: 4, text: ' Good ' },
    safety_2: { rating: 9 },
    other: { rating: 5 }
  })

  assert.deepEqual(answers, { safety: { rating: 4, text: 'Good' }, safety_2: {} })
  assert.deepEqual(
    hr.unanswered(questions, answers).map(item => item.key),
    ['safety_2', 'what_went_well']
  )
  assert.equal(hr.overallRating(questions, { safety: { rating: 4 }, safety_2: { rating: 5 } }), 4.5)
  assert.equal(hr.overallRating(questions, {}), null)
})

test('pay periods', () => {
  assert.deepEqual(hr.payPeriod('biweekly', '2026-12-27', '2026-12-29'), { start: '2026-12-27', end: '2027-01-09' })
  assert.deepEqual(hr.payPeriod('biweekly', '2026-12-27', '2026-12-26'), { start: '2026-12-13', end: '2026-12-26' })
  assert.deepEqual(hr.payPeriod('weekly', '2026-12-27', '2027-01-05'), { start: '2027-01-03', end: '2027-01-09' })
  assert.deepEqual(hr.payPeriod('semimonthly', '2026-12-01', '2027-02-20'), { start: '2027-02-16', end: '2027-02-28' })
  assert.deepEqual(hr.payPeriod('monthly', '2026-12-01', '2028-02-20'), { start: '2028-02-01', end: '2028-02-29' })
})

const line = {
  employee_number: 'E1',
  employee_name: '=Lee, Pat',
  pay_type: 'hourly',
  rate: '20.00',
  overtime_eligible: true,
  regular_hours: 64,
  overtime_hours: 5,
  holiday_hours: 8,
  leave: [
    { code: 'VAC', name: 'Vacation', paid: true, hours: 8 },
    { code: 'LWOP', name: 'Unpaid', paid: false, hours: 4 }
  ],
  deductions: [{ code: 'MED', name: 'Health plan', amount: 84.5 }]
}

test('estimated gross: hourly with overtime, salary less unpaid time', () => {
  assert.equal(hr.estimatedGross(line, 'biweekly'), 20 * 80 + 30 * 5)
  assert.equal(hr.estimatedGross({ ...line, overtime_eligible: false }, 'biweekly'), 20 * 85)
  assert.equal(hr.estimatedGross({ ...line, pay_type: 'salary', rate: 52000 }, 'biweekly'), 2000 - 25 * 4)
  assert.equal(hr.estimatedGross({ ...line, rate: null }, 'biweekly'), 0)
})

test('the payroll file has one row per earning and deduction, and unpaid time pays nothing', () => {
  const rows = hr.payrollRows({ period_start: '2026-12-13', period_end: '2026-12-26', pay_on: '2026-12-31' }, [line])
  const pick = code => rows.find(row => row[6] === code)

  assert.ok(rows.every(row => row.length === hr.PAYROLL_HEADER.length))
  assert.deepEqual(
    rows.map(row => row[6]),
    ['REG', 'OT', 'HOL', 'VAC', 'LWOP', 'MED']
  )
  assert.deepEqual(pick('OT').slice(8), ['5', '30.00', '150.00'])
  assert.deepEqual(pick('LWOP').slice(8), ['4', '0.00', '0.00'])
  assert.deepEqual(pick('MED').slice(8), ['', '', '84.50'])
  const paid = rows.filter(row => row[5] === 'Earning').reduce((sum, row) => sum + Number(row[10]), 0)

  assert.equal(paid, hr.estimatedGross(line, 'biweekly'), 'the file adds up to the estimate')
})

test('headcount and turnover', () => {
  const people = [
    { hire_date: '2020-01-01', termination_date: null, employment_status: 'active' },
    { hire_date: '2020-01-01', termination_date: '2026-06-15', employment_status: 'terminated' },
    { hire_date: '2026-12-05', termination_date: null, employment_status: 'active' }
  ]
  const { months, left, hired, turnover } = hr.workforceTrend(people, '2026-12-29')

  assert.equal(months.length, 12)
  assert.deepEqual(
    [months[0].month, months[0].headcount, months.at(-1).month, months.at(-1).headcount],
    ['2026-01', 2, '2026-12', 2]
  )
  assert.deepEqual([left, hired], [1, 1])
  assert.ok(turnover > 60 && turnover < 75, String(turnover))
})

test('US holidays move to the observed day', () => {
  assert.deepEqual(
    hr.usHolidays(2027).map(item => item.day),
    ['2027-01-01', '2027-05-31', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24']
  )
})

test('tenure and date spans', () => {
  assert.equal(hr.tenure('2024-07-08', '2026-12-29'), '2 yr 5 mo')
  assert.equal(hr.tenure('2026-12-20', '2026-12-29'), '0 mo')
  assert.equal(hr.tenure('2027-01-20', '2026-12-29'), '')
  assert.equal(hr.daySpan('2026-12-29', '2027-01-04'), 'Dec 29 – Jan 4')
  assert.equal(hr.isDay('2026-02-30'), false)
})
