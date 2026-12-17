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
