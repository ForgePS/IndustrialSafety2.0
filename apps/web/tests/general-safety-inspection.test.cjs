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
  ...sql.matchAll(new RegExp(`^    \\(${Array(6).fill(TEXT).join(', ')}, (\\d+), (true|false), array\\[(.*?)\\]`, 'gm'))
].map(match => ({
  id: match[1],
  section: match[2],
  prompt: match[4],
  guidance: match[5],
  response_type: match[6],
  sort_order: Number(match[7]),
  is_required: match[8] === 'true',
  finding_on: match[9] ? [match[9].replaceAll("'", '')] : []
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
