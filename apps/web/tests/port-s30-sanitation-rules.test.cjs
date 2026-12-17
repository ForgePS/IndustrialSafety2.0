/**
 * Port slice 30a (Sanitation): unit tests for src/lib/forgeSanitationRules.ts (mirrors of the SQL rules).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s30-sanitation-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeSanitationRules.ts'))

const SECTIONS = [
  {
    id: 'dust',
    title: 'Dust',
    questions: [
      { id: 'floors', label: 'Floors', riskLevel: 'major' },
      { id: 'ledges', label: 'Ledges', riskLevel: 'minor' },
      { id: 'legs', label: 'Leg boots', riskLevel: 'minor', autoFail: true }
    ]
  },
  { id: 'pest', title: 'Pests', questions: [{ id: 'traps', label: 'Traps', riskLevel: 'minor' }] }
]

const all = answer => ({ floors: { answer }, ledges: { answer }, legs: { answer }, traps: { answer } })

test('scoring: a clean inspection passes at 100', () => {
  const result = rules.scoreInspection(SECTIONS, all('pass'), false)

  assert.equal(result.score, 100)
  assert.equal(result.complianceStatus, 'pass')
  assert.equal(result.severityMax, null)
  assert.deepEqual(result.failed, [])
  assert.equal(result.answered, 4)
  assert.equal(result.total, 4)
})

test('scoring: major takes 10, minor 2, and a major failure fails the inspection', () => {
  const minor = rules.scoreInspection(SECTIONS, { ...all('pass'), ledges: { answer: 'fail', notes: 'x' } }, false)

  assert.equal(minor.score, 98)
  assert.equal(minor.complianceStatus, 'pass', 'minor failures alone still pass at 80 or more')
  assert.equal(minor.severityMax, 'minor')

  const major = rules.scoreInspection(SECTIONS, { ...all('pass'), floors: { answer: 'fail', notes: 'x' }, traps: { answer: 'fail', notes: 'y' } }, false)

  assert.equal(major.score, 88)
  assert.equal(major.complianceStatus, 'fail')
  assert.equal(major.severityMax, 'major')
})

test('scoring: an auto-fail question is critical and makes the score 0', () => {
  const result = rules.scoreInspection(SECTIONS, { ...all('pass'), legs: { answer: 'fail', notes: 'packed' } }, false)

  assert.equal(result.score, 0)
  assert.equal(result.complianceStatus, 'critical_fail')
  assert.equal(result.severityMax, 'critical')
  assert.deepEqual(result.failed, [{ questionKey: 'legs', label: 'Leg boots', severity: 'critical' }])
})

test('scoring: pre-op is released with no failures and held with any', () => {
  assert.equal(rules.scoreInspection(SECTIONS, all('pass'), true).complianceStatus, 'released')
  assert.equal(rules.scoreInspection(SECTIONS, { ...all('na') }, true).complianceStatus, 'released')
  assert.equal(
    rules.scoreInspection(SECTIONS, { ...all('pass'), ledges: { answer: 'fail', notes: 'x' } }, true).complianceStatus,
    'production_hold'
  )
})

test('scoring: answers for questions not on the checklist are ignored, and severity comes from the question', () => {
  const result = rules.scoreInspection(
    SECTIONS,
    { ...all('pass'), stray: { answer: 'fail' }, ledges: { answer: 'fail', notes: 'x', severity: 'critical' } },
    false
  )

  assert.equal(result.score, 98)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].severity, 'minor')
})

test('completion needs every answer, notes on failures and a signature', () => {
  const partial = rules.scoreInspection(SECTIONS, { floors: { answer: 'pass' } }, false)

  assert.deepEqual(partial.unanswered, ['ledges', 'legs', 'traps'])
  assert.match(rules.completionProblem(partial, true), /3 left/)

  const noNotes = rules.scoreInspection(SECTIONS, { ...all('pass'), traps: { answer: 'fail', notes: '  ' } }, false)

  assert.deepEqual(noNotes.noNotes, ['traps'])
  assert.match(rules.completionProblem(noNotes, true), /notes/)

  const done = rules.scoreInspection(SECTIONS, all('pass'), false)

  assert.match(rules.completionProblem(done, false), /sign/)
  assert.equal(rules.completionProblem(done, true), null)
})

test('checklist validation matches the database', () => {
  assert.equal(rules.sectionsProblem(SECTIONS), null)
  assert.match(rules.sectionsProblem([]), /at least one section/)
  assert.match(rules.sectionsProblem([{ id: 's', title: 'S', questions: [] }]), /at least one question/)
  assert.match(rules.sectionsProblem([{ id: 's', title: '', questions: [{ id: 'a', label: 'A', riskLevel: 'minor' }] }]), /title/)
  assert.match(
    rules.sectionsProblem([{ id: 's', title: 'S', questions: [{ id: 'A b', label: 'A', riskLevel: 'minor' }] }]),
    /lowercase/
  )
  assert.match(
    rules.sectionsProblem([
      { id: 's', title: 'S', questions: [{ id: 'a', label: 'A', riskLevel: 'minor' }] },
      { id: 't', title: 'T', questions: [{ id: 'a', label: 'B', riskLevel: 'major' }] }
    ]),
    /used twice/
  )
  assert.match(rules.sectionsProblem([{ id: 's', title: 'S', questions: [{ id: 'a', label: 'A', riskLevel: 'high' }] }]), /risk level/)
})

test('question ids are made from labels and kept unique', () => {
  assert.equal(rules.questionId('Floors clear of dust?', []), 'floors-clear-of-dust')
  assert.equal(rules.questionId('Floors clear of dust?', ['floors-clear-of-dust']), 'floors-clear-of-dust-2')
  assert.equal(rules.questionId('!!!', []), 'question')
  assert.equal(rules.questionId('1/8 inch rule', []), '1-8-inch-rule')
})

test('cleanSections keeps known keys and trims text', () => {
  const cleaned = rules.cleanSections([
    { id: ' s ', title: ' S ', extra: 1, questions: [{ id: 'a', label: ' A ', riskLevel: 'bogus', autoFail: 1, junk: true, description: '  ' }] }
  ])

  assert.deepEqual(cleaned, [{ id: 's', title: 'S', questions: [{ id: 'a', label: 'A', riskLevel: 'minor', autoFail: true }] }])
  assert.equal(rules.questionCount(SECTIONS), 4)
})

test('dust: millimetres convert to inches and only priority areas exceed', () => {
  assert.equal(rules.toInches(3.2, 'mm'), 0.126)
  assert.equal(rules.toInches(0.125, 'in'), 0.125)
  assert.equal(rules.dustExceeds(0.126, 0.125, true), true)
  assert.equal(rules.dustExceeds(0.125, 0.125, true), false, 'at the action level is not over it')
  assert.equal(rules.dustExceeds(0.5, 0.125, false), false, 'outside a priority area there is no fixed limit')
  assert.equal(rules.thresholdLabel(0.125), '1/8 in')
  assert.equal(rules.thresholdLabel(0.25), '0.25 in')
  assert.equal(rules.formatInches('0.1260'), '0.126 in')
})

test('findings: start, close and reopen; closing and reopening need a note', () => {
  assert.deepEqual(rules.findingMoves('open'), ['in_progress', 'closed'])
  assert.deepEqual(rules.findingMoves('in_progress'), ['closed'])
  assert.deepEqual(rules.findingMoves('closed'), ['open'])
  assert.deepEqual(rules.findingMoves('other'), [])
  assert.equal(rules.moveNeedsNote('closed'), true)
  assert.equal(rules.moveNeedsNote('open'), true)
  assert.equal(rules.moveNeedsNote('in_progress'), false)
})

test('critical and major findings open a corrective action with a short due date', () => {
  assert.equal(rules.findingNeedsCapa('critical'), true)
  assert.equal(rules.findingNeedsCapa('major'), true)
  assert.equal(rules.findingNeedsCapa('minor'), false)
  assert.equal(rules.findingNeedsCapa('observation'), false)
  assert.equal(rules.capaSeverity('critical'), 'critical')
  assert.equal(rules.capaSeverity('major'), 'high')
  assert.equal(rules.CAPA_DUE_DAYS.critical, 1)
})

test('area status and averages', () => {
  assert.equal(rules.areaStatus({ openCritical: 1, openMajor: 0, openAny: 1, dustAlert: false }), 'critical')
  assert.equal(rules.areaStatus({ openCritical: 0, openMajor: 0, openAny: 0, dustAlert: true }), 'major')
  assert.equal(rules.areaStatus({ openCritical: 0, openMajor: 0, openAny: 2, dustAlert: false }), 'attention')
  assert.equal(rules.areaStatus({ openCritical: 0, openMajor: 0, openAny: 0, dustAlert: false }), 'good')
  assert.equal(rules.averageScore([100, '88', null, 'x']), 94)
  assert.equal(rules.averageScore([]), null)
  assert.equal(rules.isFailedStatus('production_hold'), true)
  assert.equal(rules.isFailedStatus('released'), false)
})

test('input helpers', () => {
  assert.equal(rules.text('  hi  ', 10), 'hi')
  assert.equal(rules.text('   ', 10), null)
  assert.equal(rules.text('abcdef', 3), 'abc')
  assert.equal(rules.uuidOrNull('nope'), null)
  assert.equal(rules.pick('dock', Object.keys(rules.AREA_TYPES), 'area'), 'dock')
  assert.equal(rules.pick('bogus', Object.keys(rules.AREA_TYPES), 'area'), 'area')
  assert.equal(rules.friendly({ message: 'Give the area a name.' }, 'x'), 'Give the area a name.')
  assert.equal(rules.friendly({ message: 'duplicate key value violates unique constraint' }, 'Fallback'), 'Fallback')
})

// Port slice 30b

test('schedule frequencies step like the database', () => {
  const from = new Date('2026-01-31T14:00:00Z')

  assert.equal(rules.advance(from, 'hourly').toISOString(), '2026-01-31T15:00:00.000Z')
  assert.equal(rules.advance(from, 'shift').toISOString(), '2026-01-31T22:00:00.000Z')
  assert.equal(rules.advance(from, 'weekly').toISOString(), '2026-02-07T14:00:00.000Z')
  assert.equal(rules.advance(from, 'monthly').toISOString(), '2026-02-28T14:00:00.000Z')
  assert.equal(rules.advance(from, 'quarterly').toISOString(), '2026-04-30T14:00:00.000Z')
  assert.equal(rules.advance(from, 'annual').toISOString(), '2027-01-31T14:00:00.000Z')
  assert.equal(rules.advance(from, 'bogus').toISOString(), '2026-02-01T14:00:00.000Z')
  assert.equal(Object.keys(rules.FREQUENCIES).length, 9)
})

test('missed periods are skipped, not piled up', () => {
  const due = new Date('2026-03-01T06:00:00Z')
  const now = new Date('2026-03-04T07:00:00Z')

  assert.equal(rules.nextAfter(due, 'daily', now).toISOString(), '2026-03-05T06:00:00.000Z')
  assert.equal(rules.nextAfter(due, 'weekly', now).toISOString(), '2026-03-08T06:00:00.000Z')
  assert.equal(rules.nextAfter(new Date('2026-03-09T00:00:00Z'), 'daily', now).toISOString(), '2026-03-09T00:00:00.000Z')
})

test('cleaning task states', () => {
  const now = new Date('2026-03-04T12:00:00Z')

  assert.equal(rules.taskOverdue({ status: 'scheduled', due_at: '2026-03-04T11:00:00Z' }, now), true)
  assert.equal(rules.taskOverdue({ status: 'reclean_required', due_at: '2026-03-04T11:00:00Z' }, now), true)
  assert.equal(rules.taskOverdue({ status: 'awaiting_verification', due_at: '2026-03-01T11:00:00Z' }, now), false)
  assert.equal(rules.taskOverdue({ status: 'scheduled', due_at: '2026-03-05T11:00:00Z' }, now), false)
  assert.equal(rules.canStartTask('reclean_required'), true)
  assert.equal(rules.canStartTask('awaiting_verification'), false)
  assert.equal(rules.canCancelTask('verified'), false)
  assert.deepEqual(rules.OPEN_TASK_STATUSES, ['scheduled', 'in_progress', 'awaiting_verification', 'reclean_required'])
})

test('independent verification', () => {
  assert.equal(rules.verifierAllowed({ independent: true, completedBy: 'a', verifier: 'a' }), false)
  assert.equal(rules.verifierAllowed({ independent: true, completedBy: 'a', verifier: 'b' }), true)
  assert.equal(rules.verifierAllowed({ independent: false, completedBy: 'a', verifier: 'a' }), true)
})

test('compressed-air approval needs the ignition checks', () => {
  assert.equal(rules.airMissing({}).length, 3)
  assert.equal(rules.airMissing({ equipment_status_confirmed: true, ignition_sources_addressed: true }).length, 1)
  assert.deepEqual(rules.airMissing({ equipment_status_confirmed: true, ignition_sources_addressed: true, other_ignition_controlled: true }), [])
  assert.deepEqual(rules.airMoves('requested'), ['approve', 'deny', 'cancel'])
  assert.deepEqual(rules.airMoves('completed'), ['verify'])
  assert.deepEqual(rules.airMoves('verified'), [])
})

// Port slice 30c

test('spills move forward only, verify and close need verify', () => {
  assert.deepEqual(rules.spillMoves('reported'), ['start', 'cleaned'])
  assert.deepEqual(rules.spillMoves('cleanup_in_progress'), ['cleaned'])
  assert.deepEqual(rules.spillMoves('cleaned'), ['verify'])
  assert.deepEqual(rules.spillMoves('verified'), ['close'])
  assert.deepEqual(rules.spillMoves('closed'), [])
  assert.equal(rules.spillMoveRight('cleaned'), 'clean')
  assert.equal(rules.spillMoveRight('close'), 'verify')
})

test('concerns: 13 types, moves until dealt with', () => {
  assert.equal(Object.keys(rules.CONCERN_TYPES).length, 13)
  assert.deepEqual(rules.concernMoves('open'), ['review', 'resolve', 'dismiss', 'convert'])
  assert.deepEqual(rules.concernMoves('in_review'), ['resolve', 'dismiss', 'convert'])
  assert.deepEqual(rules.concernMoves('converted'), [])
})

test('pest activity severity and device due', () => {
  assert.equal(rules.pestSeverity({ activity: 'low', productExposure: true }), 'critical')
  assert.equal(rules.pestSeverity({ activity: 'high' }), 'major')
  assert.equal(rules.pestSeverity({ activity: 'low', nesting: true }), 'major')
  assert.equal(rules.pestSeverity({ activity: 'moderate' }), 'minor')
  assert.equal(rules.pestSeverity({ activity: 'low' }), null)
  assert.equal(rules.pestSeverity({ activity: 'none' }), null)
  const now = new Date('2026-03-04T12:00:00Z')

  assert.equal(rules.deviceDue({ status: 'active', next_check_at: '2026-03-04T11:00:00Z' }, now), true)
  assert.equal(rules.deviceDue({ status: 'inactive', next_check_at: '2026-03-04T11:00:00Z' }, now), false)
  assert.equal(rules.deviceDue({ status: 'active', next_check_at: null }, now), false)
})

test('failed samples', () => {
  assert.equal(rules.sampleFailSeverity(true), 'critical')
  assert.equal(rules.sampleFailSeverity(false), 'major')
  assert.equal(Object.keys(rules.SAMPLE_TYPES).length, 6)
})
