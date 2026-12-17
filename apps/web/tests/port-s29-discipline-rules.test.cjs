/**
 * Port slice 29 (Disciplinary Actions): unit tests for src/lib/forgeDisciplineRules.ts (1.0's
 * personnel-discipline-helpers, and the points and dates the database sets).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s29-discipline-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeDisciplineRules.ts'))

test("points per action are 1.0's", () => {
  assert.deepEqual(
    rules.DISCIPLINE_TYPES.map(type => [type.key, type.points]),
    [
      ['coaching', 2],
      ['verbal_warning', 5],
      ['written_warning', 10],
      ['final_warning', 15],
      ['suspension', 20],
      ['termination', 25]
    ]
  )
  assert.equal(rules.disciplinePoints('WRITTEN_WARNING'), 10, "1.0's upper-case codes are read too")
  assert.equal(rules.disciplinePoints('nonsense'), 0)
})

test('an action counts for 12 months, Feb 29 ending on Feb 28', () => {
  assert.equal(rules.disciplineCountsUntil('2025-03-15'), '2026-03-15')
  assert.equal(rules.disciplineCountsUntil('2024-02-29'), '2025-02-28')
  assert.equal(rules.disciplineCountsUntil('2025-01-31'), '2026-01-31')
})

test('only active, issued, unexpired actions count', () => {
  const today = '2026-06-01'
  const row = { action_type: 'written_warning', status: 'active', action_date: '2026-01-10' }

  assert.equal(rules.isDisciplineCounting(row, today), true)
  assert.equal(rules.isDisciplineCounting({ ...row, status: 'rescinded' }, today), false)
  assert.equal(rules.isDisciplineCounting({ ...row, archived_at: '2026-02-01T00:00:00Z' }, today), false)
  assert.equal(
    rules.isDisciplineCounting({ ...row, action_date: '2026-07-01' }, today),
    false,
    'a future action is not in effect yet'
  )
  assert.equal(
    rules.isDisciplineCounting({ ...row, action_date: '2025-06-01' }, today),
    true,
    'the last day still counts'
  )
  assert.equal(rules.isDisciplineCounting({ ...row, action_date: '2025-05-31' }, today), false)
})

test('the safety score impact adds the points of counting actions', () => {
  const impact = rules.disciplineImpact(
    [
      { action_type: 'coaching', status: 'active', action_date: '2026-05-01' },
      { action_type: 'final_warning', status: 'active', action_date: '2026-04-01' },
      { action_type: 'suspension', status: 'rescinded', action_date: '2026-04-01' },
      { action_type: 'termination', status: 'active', action_date: '2024-01-01' }
    ],
    '2026-06-01'
  )

  assert.deepEqual(impact, { deduction: 17, activeCount: 2, totalCount: 4 })
})

test('form values are checked and trimmed', () => {
  assert.deepEqual(rules.readDisciplineInput({ action_type: '', action_date: '2026-01-01', reason: 'x' }), {
    ok: false,
    error: 'Choose the kind of action.'
  })
  assert.deepEqual(rules.readDisciplineInput({ action_type: 'coaching', action_date: '2026-13-01', reason: 'x' }), {
    ok: false,
    error: 'Enter the date of the action.'
  })
  assert.deepEqual(rules.readDisciplineInput({ action_type: 'coaching', action_date: '2026-01-01', reason: '  ' }), {
    ok: false,
    error: 'Enter a reason.'
  })
  assert.deepEqual(
    rules.readDisciplineInput({ action_type: 'coaching', category: 'bogus', action_date: '2026-01-01', reason: 'x' }),
    { ok: false, error: 'Choose a category.' }
  )
  assert.deepEqual(
    rules.readDisciplineInput({
      action_type: 'Verbal_Warning',
      category: '',
      action_date: '2026-01-01T09:00',
      reason: ' Late ',
      details: ' ',
      issued_by_name: ' Pat '
    }),
    {
      ok: true,
      value: {
        action_type: 'verbal_warning',
        category: 'safety',
        action_date: '2026-01-01',
        reason: 'Late',
        details: null,
        issued_by_name: 'Pat'
      }
    }
  )
})

test('discipline points lower the employee score and show among the reasons', () => {
  const analytics = require(path.join(__dirname, '../src/lib/forgeAnalyticsRules.ts'))
  const clean = {
    openIncidents: 0,
    recordables: 0,
    overdueTraining: 0,
    expiredCerts: 0,
    expiringCerts: 0,
    openClaims: 0,
    completedTraining: 0
  }

  assert.equal(analytics.employeeScore({ ...clean, disciplinePoints: 15 }), 85)
  assert.equal(
    analytics.employeeScore(clean),
    100,
    'no discipline facts (a viewer who may not see them) take nothing off'
  )
  assert.deepEqual(analytics.employeeReasons({ ...clean, disciplinePoints: 12 }), ['12 discipline points'])
  assert.equal(
    analytics.PERF_SECTIONS.find(section => section.key === 'discipline').permission,
    'personnel.discipline.view'
  )
})
