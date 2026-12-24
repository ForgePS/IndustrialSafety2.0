/**
 * Unit tests for the materials and test questions on the New Course page.
 * Run: node --experimental-strip-types --test apps/web/tests/training-course-create-content.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeTrainingReportRules.ts'))

const question = change => ({ stem: 'What is LOTO?', choices: ['Energy control', 'A game', '', ''], correct_index: 0, explanation: '', ...change })

test('question cards: blank ones are skipped, partial ones are explained', () => {
  assert.equal(rules.starterQuestionBlank(question({ stem: ' ', choices: ['', ' '] })), true)
  assert.equal(rules.starterQuestionBlank(question({ stem: '' })), false)
  assert.equal(rules.starterQuestionError(question(), 1), null)
  assert.match(rules.starterQuestionError(question({ stem: '' }), 2), /Question 2: enter the question/)
  assert.match(rules.starterQuestionError(question({ choices: ['Only one', ''] }), 3), /at least 2 answers/)
  assert.match(rules.starterQuestionError(question({ correct_index: 2 }), 4), /which answer is correct/)
})

test('material files are checked for type and size', () => {
  const file = change => ({ name: 'guide.pdf', type: 'application/pdf', size: 100, ...change })

  assert.equal(rules.materialFileError(file()), null)
  assert.match(rules.materialFileError(file({ type: 'application/vnd.ms-powerpoint' })), /upload a PDF/)
  assert.match(rules.materialFileError(file({ size: 0 })), /empty/)
  assert.match(rules.materialFileError(file({ size: rules.MATERIAL_MAX_BYTES + 1 })), /50 MB/)
})
