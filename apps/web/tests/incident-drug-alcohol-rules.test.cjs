/**
 * Unit tests for the incident Drug & Alcohol Consent and Test rules (src/lib/forgeDrugAlcoholConsentRules.ts),
 * ported from 1.0 industrial-web lib/drug-alcohol-incident.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/incident-drug-alcohol-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeDrugAlcoholConsentRules.ts'))

const SIGNATURE = 'data:image/png;base64,' + 'A'.repeat(300)
const PERSON = '11111111-1111-4111-8111-111111111111'

const complete = (overrides = {}) => ({
  ...rules.newDrugAlcoholConsent({ employeeName: 'Pat Driver', personnelId: PERSON }),
  consent: Object.fromEntries(rules.DRUG_ALCOHOL_CONSENT_OPTIONS.map(option => [option.id, true])),
  employeeSignature: SIGNATURE,
  employeeSignedAt: '2026-12-16T09:30',
  substances: ['drug', 'alcohol'],
  ...overrides
})

test('1.0 wording and choices are kept', () => {
  assert.equal(rules.DRUG_ALCOHOL_CONSENT_INTRO.length, 3)
  assert.match(rules.DRUG_ALCOHOL_CONSENT_INTRO[0], /^Following a workplace incident, the company may require drug and\/or alcohol testing/)
  assert.deepEqual(rules.DRUG_ALCOHOL_CONSENT_OPTIONS.map(option => option.id), ['informed', 'voluntaryConsent', 'understandsRefusal', 'authorizesResults', 'mayAskQuestions'])
  assert.deepEqual(rules.DRUG_ALCOHOL_REASON_OPTIONS.map(option => option.id), ['post-accident', 'reasonable-suspicion', 'random', 'follow-up', 'return-to-duty', 'other'])
  assert.equal(rules.newDrugAlcoholConsent().reason, 'post-accident')
  assert.equal(rules.newDrugAlcoholConsent().testingRequired, true)
})

test('parsing a 1.0 consent keeps known fields and drops the rest', () => {
  const parsed = rules.parseDrugAlcoholConsent({
    id: 'c1',
    employeeName: ' Pat Driver ',
    testingRequired: true,
    reason: 'post-accident',
    consent: { informed: true, voluntaryConsent: 'true', bogus: true },
    testStatus: 'completed',
    substances: ['alcohol', 'drug', 'meth', 'drug'],
    collectionSite: 'Clinic',
    unknown: 'dropped'
  })

  assert.equal(parsed.id, 'c1')
  assert.equal(parsed.employeeName, 'Pat Driver')
  assert.equal(parsed.consent.informed, true)
  assert.equal(parsed.consent.voluntaryConsent, true)
  assert.equal(parsed.consent.mayAskQuestions, false)
  assert.equal('bogus' in parsed.consent, false)
  assert.deepEqual(parsed.substances, ['drug', 'alcohol'])
  assert.equal('unknown' in parsed, false)
  assert.equal(rules.parseDrugAlcoholConsent({ reason: 'nope', testStatus: 'nope' }).reason, '')
  assert.equal(rules.parseDrugAlcoholConsent({ testStatus: 'nope' }).testStatus, 'not-started')
})

test('untouched forms are dropped when the list is read', () => {
  const list = rules.parseDrugAlcoholConsents([{ id: 'empty' }, { id: 'kept', employeeName: 'Pat' }, null, 'x'])

  assert.deepEqual(list.map(consent => consent.id), ['kept'])
  assert.deepEqual(rules.parseDrugAlcoholConsents(null), [])
})

test('validation follows 1.0, naming the employee', () => {
  assert.equal(rules.drugAlcoholConsentsValidationMessage([complete()]), null)
  assert.equal(rules.drugAlcoholConsentsValidationMessage([complete({ employeeName: '' })]), 'Consent form 1: select or enter the employee.')
  assert.equal(
    rules.drugAlcoholConsentsValidationMessage([complete({ reason: '' })]),
    'Pat Driver: Select a reason for drug and/or alcohol testing.'
  )
  assert.match(rules.drugAlcoholConsentsValidationMessage([complete({ reason: 'other' })]), /Describe the other reason/)
  assert.match(
    rules.drugAlcoholConsentsValidationMessage([complete({ consent: { ...complete().consent, mayAskQuestions: false } })]),
    /Complete all drug & alcohol consent acknowledgments/
  )
  assert.match(rules.drugAlcoholConsentsValidationMessage([complete({ employeeSignature: '' })]), /Employee signature is required/)
  assert.match(rules.drugAlcoholConsentsValidationMessage([complete({ substances: [] })]), /drug, alcohol, or both tests are required/)

  // A refused test needs only what was refused.
  const refused = complete({ testStatus: 'refused', employeeSignature: '', consent: {} })

  assert.equal(rules.drugAlcoholConsentsValidationMessage([rules.parseDrugAlcoholConsent(refused)]), null)
  assert.match(rules.drugAlcoholConsentsValidationMessage([rules.parseDrugAlcoholConsent({ ...refused, substances: [] })]), /were refused/)

  // Testing not required: no consent needed.
  assert.equal(rules.drugAlcoholConsentsValidationMessage([complete({ testingRequired: false, employeeSignature: '', substances: [] })]), null)
})

test('a signature must be a drawn image, and lengths are capped', () => {
  assert.match(rules.drugAlcoholConsentsValidationMessage([complete({ employeeSignature: 'data:image/svg+xml;base64,AAAA' })]), /employee signature could not be read/)
  assert.match(rules.drugAlcoholConsentsValidationMessage([complete({ witnessSignature: 'not an image' })]), /witness signature could not be read/)
  assert.equal(rules.isDrugAlcoholSignature('data:image/jpeg;base64,' + 'B'.repeat(300)), true)
  assert.match(rules.drugAlcoholConsentsValidationMessage([complete({ collectionSite: 'x'.repeat(201) })]), /200 characters or fewer/)
  assert.match(rules.drugAlcoholConsentsValidationMessage([complete({ resultNotes: 'x'.repeat(4001) })]), /4,000 characters or fewer/)

  const many = Array.from({ length: rules.MAX_DRUG_ALCOHOL_CONSENTS + 1 }, () => complete())

  assert.match(rules.drugAlcoholConsentsValidationMessage(many), /at most 25/)
})

test('saving keeps an employee link only for the company\'s people', () => {
  const saved = rules.drugAlcoholConsentsForSave([complete(), complete({ personnelId: '22222222-2222-4222-8222-222222222222' }), { id: 'blank' }], new Set([PERSON]))

  assert.equal(saved.ok, true)
  assert.equal(saved.value.length, 2)
  assert.equal(saved.value[0].personnelId, PERSON)
  assert.equal(saved.value[1].personnelId, '')
  assert.deepEqual(rules.drugAlcoholConsentsForSave([complete({ reason: '' })], new Set()), { ok: false, error: 'Pat Driver: Select a reason for drug and/or alcohol testing.' })
})

test('detail rows show what was recorded', () => {
  const rows = rules.drugAlcoholConsentDetailRows(complete({ testStatus: 'completed', collectionSite: 'Clinic', orderedAt: '2026-12-16T13:05', witnessName: 'Sam Witness' }))
  const byLabel = Object.fromEntries(rows.map(row => [row.label, row.value]))

  assert.equal(byLabel.Reason, 'Post-accident')
  assert.equal(byLabel.Tests, 'Drug, Alcohol')
  assert.equal(byLabel['Test status'], 'Completed')
  assert.equal(byLabel['Consent signed'], 'Yes')
  assert.equal(byLabel['Ordered / scheduled'], '12/16/2026 1:05 PM')
  assert.equal(byLabel.Witness, 'Sam Witness')
  assert.equal('Result / MRO notes' in byLabel, false)
  assert.equal(rules.drugAlcoholReasonLabel(complete({ reason: 'other', reasonOther: 'Client request' })), 'Other: Client request')
})

test('a printout shows every form, or only the one asked for, keeping its number on the incident', () => {
  const forms = [complete({ id: 'first' }), complete({ id: 'second', employeeName: 'Lee Loader' }), complete({ id: 'third' })]

  assert.deepEqual(rules.drugAlcoholConsentsToPrint(forms).map(item => [item.consent.id, item.number]), [['first', 1], ['second', 2], ['third', 3]])
  assert.deepEqual(rules.drugAlcoholConsentsToPrint(forms, 'second').map(item => [item.consent.employeeName, item.number]), [['Lee Loader', 2]])
  assert.deepEqual(rules.drugAlcoholConsentsToPrint(forms, 'missing'), [])
  assert.equal(rules.drugAlcoholConsentsToPrint(forms, '').length, 3)
  assert.equal(rules.drugAlcoholConsentsToPrint([]).length, 0)
})
