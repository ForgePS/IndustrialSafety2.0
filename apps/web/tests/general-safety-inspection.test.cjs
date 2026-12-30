/**
 * General Workplace Safety Inspection template: every question is Yes / No / N/A, cites an OSHA standard, and needs a
 * reason on No.
 * Run: node --experimental-strip-types --test apps/web/tests/general-safety-inspection.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeScanInspectionRules.ts'))
const sql = fs.readFileSync(
  path.join(__dirname, '../supabase/migrations/20270628100000_general_safety_inspection.sql'),
  'utf8'
)
const TEXT = "'((?:[^']|'')*)'"

const questions = [
  ...sql.matchAll(
    new RegExp(
      `^    \\(${Array(6).fill(TEXT).join(', ')}, (\\d+), (true|false), array\\[(.*?)\\](?:::text\\[\\])?, (?:null|${TEXT})\\)`,
      'gm'
    )
  )
].map(match => ({
  id: match[1],
  section: match[2],
  prompt: match[4],
  guidance: match[5],
  response_type: match[6],
  sort_order: Number(match[7]),
  is_required: match[8] === 'true',
  finding_on: match[9] ? [match[9].replaceAll("'", '')] : [],
  code_note: match[10] ? match[10].replaceAll("''", "'") : null
}))

const choices = questions.filter(item => item.response_type === 'yes_no_na')

test('117 Yes / No / N/A questions with an OSHA reference, then one optional comment', () => {
  assert.equal(choices.length, 117)
  assert.equal(questions.length, 118)
  assert.equal(new Set(questions.map(item => item.id)).size, 118)
  assert.deepEqual(
    questions.map(item => item.sort_order),
    questions.map((_, index) => (index + 1) * 10)
  )
  for (const item of choices) assert.match(item.guidance, /^OSHA 29 CFR 19\d\d\.\d+/, item.id)
  for (const item of choices) assert.ok(item.is_required, item.id)
})

test('No needs a reason; Yes and N/A do not', () => {
  const answer = (value, notes) => Object.fromEntries(choices.map(item => [item.id, { value, notes }]))

  assert.equal(Object.keys(rules.validateScanAnswers(questions, answer('no', '  '))).length, 117)
  assert.deepEqual(rules.validateScanAnswers(questions, answer('no', 'Pallet in the aisle')), {})
  assert.deepEqual(rules.validateScanAnswers(questions, answer('yes', null)), {})
  assert.deepEqual(rules.validateScanAnswers(questions, answer('na', null)), {})
  assert.equal(rules.scanInspectionResult(questions, answer('no', 'x')), 'fail')
})

test('No puts the code description in the notes, and the reason is still required', () => {
  for (const item of choices) {
    assert.ok(item.guidance.startsWith(item.code_note.split(': ')[0] + '.'), item.id)
    assert.ok(item.code_note.length < 300, item.id)
  }

  const [item] = choices
  const no = rules.notesForAnswer(item, 'no', null)

  assert.equal(no, item.code_note + '\n\n')
  assert.deepEqual(rules.validateScanAnswers([item], { [item.id]: { value: 'no', notes: no } }), {
    [item.id]: 'Describe the problem in the notes.'
  })

  const explained = no + 'Pallets stacked in the aisle'

  assert.deepEqual(rules.validateScanAnswers([item], { [item.id]: { value: 'no', notes: explained } }), {})
  assert.equal(rules.notesForAnswer(item, 'no', explained), explained)
  assert.equal(rules.notesForAnswer(item, 'yes', explained), 'Pallets stacked in the aisle')
  assert.equal(rules.notesForAnswer(item, 'na', no), null)

  // The description with its end deleted is not a reason; a short reason that repeats its words is.
  assert.equal(rules.answerReason(item, item.code_note.slice(0, -5)), '')
  assert.equal(rules.answerReason(item, 'storerooms'), 'storerooms')
  // Only the description on top is taken out, never the person's own words.
  assert.equal(
    rules.answerReason({ code_note: 'Use PPE' }, 'The sign saying Use PPE is missing.'),
    'The sign saying Use PPE is missing.'
  )
  // A long reason is kept whole.
  assert.equal(rules.notesForAnswer(item, 'no', 'x'.repeat(1950)), 'x'.repeat(1950))
})

test('questions without a code description keep their notes as they are', () => {
  const item = { finding_on: ['fail'] }

  assert.equal(rules.notesForAnswer(item, 'fail', null), null)
  assert.equal(rules.notesForAnswer(item, 'pass', ' as typed '), ' as typed ')
  assert.equal(rules.answerReason(item, ' Bent guard '), 'Bent guard')
})

test('submitting raises a finding for each No that has none yet, and only those', () => {
  const saved = (id, response_value, finding_on = ['no']) => ({ id, response_value, finding_on })
  const items = [
    saved('a', 'no'),
    saved('b', 'no'),
    saved('c', 'yes'),
    saved('d', 'na'),
    saved('e', null),
    saved('f', 'no', [])
  ]

  assert.deepEqual(
    rules.unraisedItems(items, []).map(item => item.id),
    ['a', 'b']
  )
  assert.deepEqual(
    rules.unraisedItems(items, ['a', null]).map(item => item.id),
    ['b']
  )
  assert.deepEqual(rules.unraisedItems(items, ['a', 'b']), [])
})
