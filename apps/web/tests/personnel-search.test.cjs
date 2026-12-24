/**
 * Unit tests for src/app/(back)/personnel/personnelSearch.ts: which people the Personnel directory search finds, and
 * that name and employee number matches rank ahead of job title and other matches.
 * Run: node --experimental-strip-types --test apps/web/tests/personnel-search.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const { RANK_DETAILS, RANK_IDENTITY, rankPerson, searchWords } = require(
  path.join(__dirname, '../src/app/(back)/personnel/personnelSearch.ts')
)

const person = fields => ({
  first_name: 'Test',
  last_name: 'Person',
  employee_number: null,
  job_title: null,
  jobTitleText: null,
  positionName: null,
  email: null,
  locationName: null,
  divisionName: null,
  departmentName: null,
  ...fields
})

const rank = (who, query) => rankPerson(who, searchWords(query))

const kentrall = person({ first_name: 'KENTRALL D', last_name: 'POWELL', employee_number: 'EMP-22488' })
const operator = person({ first_name: 'COREY', last_name: 'EUBANKS', employee_number: 'EMP-18443', job_title: 'POWER CURVE OPERATOR-CR' })

test('a name match ranks ahead of a job title match', () => {
  assert.equal(rank(kentrall, 'powe'), RANK_IDENTITY)
  assert.equal(rank(operator, 'powe'), RANK_DETAILS)
  assert.equal(rank(operator, 'powell'), null)
})

test('names match in either order, with or without a comma or middle initial', () => {
  for (const query of ['kentrall powell', 'powell, kentrall', 'Powell Kent', 'powell d', '  POWELL  ']) {
    assert.equal(rank(kentrall, query), RANK_IDENTITY, query)
  }

  assert.equal(rank(kentrall, 'powell aaron'), null)
})

test('text in the middle of a word does not match', () => {
  assert.equal(rank(operator, 'bank'), null)
  assert.equal(rank(operator, 'rator'), null)
})

test('employee numbers match with or without the prefix, and by any three digits', () => {
  for (const query of ['EMP-18443', 'emp18443', '18443', '184', '443', '18']) {
    assert.equal(rank(operator, query), RANK_IDENTITY, query)
  }

  assert.equal(rank(operator, '43'), null)
})

test('a short number beside other words is not taken from the employee number', () => {
  const plantOne = person({ employee_number: 'EMP-22130', locationName: 'PRM Stuttgart 1' })
  const plantTwo = person({ employee_number: 'EMP-17151', locationName: 'PRM Stuttgart 2' })

  assert.equal(rank(plantOne, 'stuttgart 1'), RANK_DETAILS)
  assert.equal(rank(plantTwo, 'stuttgart 1'), null)
})

test('words can be spread across name, job title, department and location', () => {
  const who = person({ last_name: 'Smith', job_title: 'Operator', departmentName: 'Shipping', divisionName: 'Rice', locationName: 'Stuttgart' })

  assert.equal(rank(who, 'smith operator shipping rice stutt'), RANK_DETAILS)
  assert.equal(rank(who, 'smith operator receiving'), null)
})

test('a full email address, accents, apostrophes and hyphens match', () => {
  assert.equal(rank(person({ email: 'jo.smith@example.com' }), 'jo.smith@example.com'), RANK_DETAILS)
  assert.equal(rank(person({ first_name: 'José' }), 'jose'), RANK_IDENTITY)
  assert.equal(rank(person({ last_name: "O'Brien" }), 'obrien'), RANK_IDENTITY)
  assert.equal(rank(person({ last_name: 'O’Brien' }), "o'brien"), RANK_IDENTITY)
  assert.equal(rank(person({ last_name: 'Smith-Jones' }), 'jones'), RANK_IDENTITY)
})

test('an empty or punctuation-only search matches everyone', () => {
  assert.equal(rank(operator, ''), RANK_IDENTITY)
  assert.equal(rank(operator, ' , '), RANK_IDENTITY)
})
