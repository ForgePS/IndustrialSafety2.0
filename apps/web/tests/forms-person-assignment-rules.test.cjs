/**
 * Forms assigned to individual people: unit tests for src/lib/forgeFormAssignmentRules.ts (parsing employee numbers,
 * resolving them to people, scope, due dates and statuses).
 * Run: node --experimental-strip-types --test apps/web/tests/forms-person-assignment-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFormAssignmentRules.ts'))
const formRules = require(path.join(__dirname, '../src/lib/forgeFormRules.ts'))

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const LOC_A = uuid(9001)
const LOC_B = uuid(9002)
const DIV_A = uuid(9101)

const person = (n, number, extra = {}) => ({
  id: uuid(n),
  first_name: `First${n}`,
  last_name: `Last${n}`,
  employee_number: number,
  employee_number_key: formRules.employeeNumberKey(number),
  employment_status: 'active',
  location_id: LOC_A,
  division_id: DIV_A,
  archived_at: null,
  ...extra
})

test('assignmentEmployeeKey matches forgeFormRules.employeeNumberKey (and SQL forge_employee_number_key)', () => {
  for (const value of ['EMP-0042', 'emp 42', '42', '0042', '000', 'A-17', ' emp_A-17 ', '', null, 'Emp-007x']) {
    assert.equal(rules.assignmentEmployeeKey(value), formRules.employeeNumberKey(value), String(value))
  }
})

test('parseEmployeeNumbers splits lines, commas, semicolons, tabs and spaces and keeps "EMP 42" together', () => {
  const { entries, repeated } = rules.parseEmployeeNumbers('1001\n1002, 1003;1004\t1005  1006\nEMP 42\r\n emp-0007 ,,\n')

  assert.deepEqual(
    entries.map(entry => entry.raw),
    ['1001', '1002', '1003', '1004', '1005', '1006', 'EMP-42', 'emp-0007']
  )
  assert.deepEqual(
    entries.map(entry => entry.key),
    ['1001', '1002', '1003', '1004', '1005', '1006', '42', '7']
  )
  assert.deepEqual(repeated, [])
})

test('parseEmployeeNumbers drops repeats of the same person by key and reports them', () => {
  const { entries, repeated } = rules.parseEmployeeNumbers(['42', 'EMP-0042', 'emp 42', '43', '43'])

  assert.deepEqual(
    entries.map(entry => entry.raw),
    ['42', '43']
  )
  assert.deepEqual(repeated, ['EMP-0042', 'emp-42', '43'])
})

test('parseEmployeeNumbers handles a company-sized paste (1,200 numbers)', () => {
  const numbers = Array.from({ length: 1200 }, (_, index) => String(10000 + index))
  const { entries } = rules.parseEmployeeNumbers(numbers.join('\n'))

  assert.equal(entries.length, 1200)
  assert.ok(1200 <= rules.MAX_ASSIGNEES_PER_REQUEST)
})

test('resolveAssignees sorts numbers into assignable, unknown, ambiguous, inactive, out of scope and already assigned', () => {
  const people = [
    person(1, '1001'),
    person(2, 'EMP-0042'),
    person(3, '1003', { employment_status: 'terminated' }),
    person(4, '1004', { location_id: LOC_B }),
    person(5, '1005'),
    person(6, '1006', { archived_at: '2026-01-01T00:00:00Z' }),
    // Two people with the same key: the unique index prevents this in one organization, but report it, never guess.
    person(7, '77'),
    person(8, 'EMP-77')
  ]
  const { entries, repeated } = rules.parseEmployeeNumbers('1001\n42\n1003\n1004\n1005\n1006\n9999\n077\n1001')

  const resolution = rules.resolveAssignees({
    entries,
    repeated,
    people,
    withinScope: candidate => candidate.location_id === LOC_A,
    openPersonnelIds: new Set([uuid(5)])
  })

  assert.deepEqual(
    resolution.assignable.map(item => [item.raw, item.personnelId, item.name, item.employeeNumber, item.locationId]),
    [
      ['1001', uuid(1), 'First1 Last1', '1001', LOC_A],
      ['42', uuid(2), 'First2 Last2', 'EMP-0042', LOC_A]
    ]
  )
  assert.deepEqual(resolution.unknown, ['1006', '9999'])
  assert.deepEqual(resolution.ambiguous, [
    {
      raw: '077',
      matches: [
        { name: 'First7 Last7', employeeNumber: '77' },
        { name: 'First8 Last8', employeeNumber: 'EMP-77' }
      ]
    }
  ])
  assert.deepEqual(resolution.inactive, [{ raw: '1003', name: 'First3 Last3', status: 'terminated' }])
  assert.deepEqual(resolution.outOfScope, [{ raw: '1004', name: 'First4 Last4' }])
  assert.deepEqual(resolution.alreadyAssigned, [{ raw: '1005', name: 'First5 Last5' }])
  assert.deepEqual(resolution.repeated, ['1001'])
  assert.equal(rules.unassignedCount(resolution), 6)
})

test('resolveAssignees with nothing entered assigns nobody', () => {
  const resolution = rules.resolveAssignees({ entries: [], people: [person(1, '1')], withinScope: () => true, openPersonnelIds: new Set() })

  assert.equal(resolution.assignable.length, 0)
  assert.equal(rules.unassignedCount(resolution), 0)
})

test('personWithinAssignScope: organization covers everyone, location / division their own, own covers nobody', () => {
  const scope = { locationIds: [LOC_A], divisionIds: [DIV_A] }

  assert.equal(rules.personWithinAssignScope('organization', { locationIds: [], divisionIds: [] }, { location_id: null, division_id: null }), true)
  assert.equal(rules.personWithinAssignScope('location', scope, { location_id: LOC_A, division_id: null }), true)
  assert.equal(rules.personWithinAssignScope('location', scope, { location_id: LOC_B, division_id: DIV_A }), false)
  assert.equal(rules.personWithinAssignScope('location', scope, { location_id: null, division_id: null }), false)
  assert.equal(rules.personWithinAssignScope('division', scope, { location_id: LOC_B, division_id: DIV_A }), true)
  assert.equal(rules.personWithinAssignScope('division', scope, { location_id: LOC_A, division_id: null }), false)
  assert.equal(rules.personWithinAssignScope('own', scope, { location_id: LOC_A, division_id: DIV_A }), false)
  assert.equal(rules.personWithinAssignScope('assigned', scope, { location_id: LOC_A, division_id: DIV_A }), false)
  assert.equal(rules.personWithinAssignScope(null, scope, { location_id: LOC_A, division_id: DIV_A }), false)
})

test('assignmentScopeFilter: none for organization, own assignments plus locations / divisions otherwise', () => {
  const user = uuid(1)
  const scope = { locationIds: [LOC_A, LOC_B], divisionIds: [DIV_A] }

  assert.equal(rules.assignmentScopeFilter('organization', user, scope), null)
  assert.equal(rules.assignmentScopeFilter('location', user, scope), `assigned_by.eq.${user},location_id.in.(${LOC_A},${LOC_B})`)
  assert.equal(rules.assignmentScopeFilter('division', user, scope), `assigned_by.eq.${user},division_id.in.(${DIV_A})`)
  assert.equal(rules.assignmentScopeFilter('location', user, { locationIds: [], divisionIds: [] }), `assigned_by.eq.${user}`)
  assert.equal(rules.assignmentScopeFilter('own', user, scope), `assigned_by.eq.${user}`)
})

test('parseDueDate accepts empty or a real calendar date only', () => {
  assert.equal(rules.parseDueDate(''), null)
  assert.equal(rules.parseDueDate(undefined), null)
  assert.equal(rules.parseDueDate('  '), null)
  assert.equal(rules.parseDueDate('2026-12-31'), '2026-12-31')
  assert.equal(rules.parseDueDate('2028-02-29'), '2028-02-29')
  assert.equal(rules.parseDueDate('2027-02-29'), undefined)
  assert.equal(rules.parseDueDate('2026-13-01'), undefined)
  assert.equal(rules.parseDueDate('12/31/2026'), undefined)
  assert.equal(rules.parseDueDate(20261231), null)
})

test('assignmentDisplayStatus marks open assignments past due as overdue', () => {
  const today = '2026-12-16'

  assert.equal(rules.assignmentDisplayStatus({ status: 'open', due_date: '2026-12-15' }, today), 'overdue')
  assert.equal(rules.assignmentDisplayStatus({ status: 'open', due_date: '2026-12-16' }, today), 'open')
  assert.equal(rules.assignmentDisplayStatus({ status: 'open', due_date: null }, today), 'open')
  assert.equal(rules.assignmentDisplayStatus({ status: 'completed', due_date: '2026-01-01' }, today), 'completed')
  assert.equal(rules.assignmentDisplayStatus({ status: 'cancelled', due_date: '2026-01-01' }, today), 'cancelled')
})

test('submissionCompletesAssignment: submitted or waiting on signatures completes, a draft does not', () => {
  assert.equal(rules.submissionCompletesAssignment('submitted'), true)
  assert.equal(rules.submissionCompletesAssignment('pending_signature'), true)
  assert.equal(rules.submissionCompletesAssignment('draft'), false)
  assert.equal(rules.submissionCompletesAssignment('archived'), false)
  assert.equal(rules.submissionCompletesAssignment(null), false)
})

test('compareAssignments: overdue, then open by due date, then closed newest first', () => {
  const rows = [
    { id: 'done-old', status: 'completed', due_date: null, assigned_at: '2026-01-01T00:00:00Z' },
    { id: 'open-none', status: 'open', due_date: null, assigned_at: '2026-12-01T00:00:00Z' },
    { id: 'open-late', status: 'open', due_date: '2026-12-31', assigned_at: '2026-12-01T00:00:00Z' },
    { id: 'overdue', status: 'open', due_date: '2026-12-01', assigned_at: '2026-11-01T00:00:00Z' },
    { id: 'open-soon', status: 'open', due_date: '2026-12-20', assigned_at: '2026-12-02T00:00:00Z' },
    { id: 'done-new', status: 'completed', due_date: null, assigned_at: '2026-06-01T00:00:00Z' }
  ]

  assert.deepEqual(
    rows.sort(rules.compareAssignments('2026-12-16')).map(row => row.id),
    ['overdue', 'open-soon', 'open-late', 'open-none', 'done-new', 'done-old']
  )
})
