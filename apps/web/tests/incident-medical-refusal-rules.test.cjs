/**
 * Unit tests for the medical refusal acknowledgment rules (src/lib/forgeMedicalRefusalRules.ts),
 * ported from 1.0's medical-refusal-acknowledgment.test.ts plus the 2.0 patient statement.
 * Run: node --experimental-strip-types --test apps/web/tests/incident-medical-refusal-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeMedicalRefusalRules.ts'))

const SIGNATURE = 'data:image/png;base64,' + 'A'.repeat(400)

const complete = (overrides = {}) => ({
  ...rules.emptyMedicalRefusal(),
  confirmations: Object.fromEntries(rules.MEDICAL_REFUSAL_CONFIRMATION_OPTIONS.map(option => [option.id, true])),
  servicesOffered: ['first-aid', 'clinic'],
  employeeDecision: 'decline-all',
  patientStatement: 'I cut my thumb on the pallet strap. It stopped bleeding and I want to keep working.',
  employeeStatementAck: true,
  employeeSignature: SIGNATURE,
  employeeSignedAt: '2026-12-15T09:30',
  witnessName: 'Pat Lee',
  witnessTitle: 'Supervisor',
  ...overrides
})

test('parse keeps the patient statement and drops unknown values', () => {
  const parsed = rules.parseMedicalRefusal({
    ...complete(),
    patientStatement: '  In my own words.  ',
    servicesOffered: ['first-aid', 'first-aid', 'bogus'],
    employeeDecision: 'nope',
    extra: 'ignored'
  })

  assert.equal(parsed.patientStatement, 'In my own words.')
  assert.deepEqual(parsed.servicesOffered, ['first-aid'])
  assert.equal(parsed.employeeDecision, '')
  assert.equal('extra' in parsed, false)
})

test('parse of a missing value is empty; a statement alone counts as content', () => {
  assert.equal(rules.medicalRefusalHasContent(rules.parseMedicalRefusal(null)), false)
  assert.equal(rules.medicalRefusalHasContent(rules.parseMedicalRefusal({ patientStatement: 'x' })), true)
})

test('a complete acknowledgment passes, with or without a patient statement', () => {
  assert.equal(rules.medicalRefusalValidationMessage(complete()), null)
  assert.equal(rules.medicalRefusalValidationMessage(complete({ patientStatement: '' })), null)
})

test('1.0 checks still apply, in 1.0 order', () => {
  const partial = complete({ confirmations: { ...complete().confirmations, voluntary: false } })
  assert.match(rules.medicalRefusalValidationMessage(partial), /Confirm each acknowledgment/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ servicesOffered: [] })), /medical services offered/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ employeeDecision: '' })), /employee decision/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ employeeDecision: 'other' })), /Other employee decision/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ employeeStatementAck: false })), /acknowledge the employee statement/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ employeeSignature: '' })), /Employee signature is required/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ witnessName: '' })), /witness name/)
})

test('the patient statement has a length limit and signatures must be images', () => {
  const long = 'x'.repeat(rules.MEDICAL_REFUSAL_PATIENT_STATEMENT_MAX + 1)
  assert.match(rules.medicalRefusalValidationMessage(complete({ patientStatement: long })), /patient statement must be/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ employeeSignature: 'javascript:alert(1)' })), /could not be read/)
  assert.match(rules.medicalRefusalValidationMessage(complete({ witnessSignature: 'not-an-image' })), /witness signature/)
})

test('detail rows show the patient statement after the decision', () => {
  const rows = rules.medicalRefusalDetailRows(complete())
  const labels = rows.map(row => row.label)

  assert.ok(labels.indexOf('Patient statement') === labels.indexOf('Employee decision') + 1)
  assert.equal(rows.find(row => row.label === 'Patient statement').value, complete().patientStatement)
  assert.equal(rows.find(row => row.label === 'Employee signed').value, '12/15/2026 9:30 AM')
  assert.equal(rows.find(row => row.label === 'Witness').value, 'Pat Lee (Supervisor)')
})

test('save stores the acknowledgment only on medical refusal incidents', () => {
  assert.deepEqual(rules.medicalRefusalForSave('injury', complete()), { ok: true, value: null })

  const saved = rules.medicalRefusalForSave('medical_refusal', complete())
  assert.equal(saved.ok, true)
  assert.equal(saved.value.patientStatement, complete().patientStatement)

  const refused = rules.medicalRefusalForSave('medical_refusal', {})
  assert.equal(refused.ok, false)
})

test('signatures: 2.0 PNG and the JPEG refusals copied from 1.0 keep; links and other images do not', () => {
  assert.equal(rules.isMedicalRefusalSignature(SIGNATURE), true)
  assert.equal(rules.isMedicalRefusalSignature('data:image/jpeg;base64,' + '/9j/'.repeat(80)), true)
  assert.equal(rules.isMedicalRefusalSignature('data:image/svg+xml;base64,' + 'A'.repeat(400)), false)
  assert.equal(rules.isMedicalRefusalSignature('https://example.com/' + 'a'.repeat(300) + '.png'), false)
  assert.equal(rules.medicalRefusalValidationMessage(complete({ employeeSignature: 'data:image/jpeg;base64,' + 'A'.repeat(400) })), null)
})
