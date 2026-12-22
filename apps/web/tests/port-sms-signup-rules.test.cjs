/**
 * Unit tests for the emergency text alert sign-up sticker rules (src/lib/forgeSmsSignupRules.ts), ported from 1.0's
 * apps/platform-api/src/modules/industrial/sms-signup.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-sms-signup-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeSmsSignupRules.ts'))
const scan = require(path.join(__dirname, '../src/lib/forgeScanRules.ts'))
const destination = require(path.join(__dirname, '../src/lib/forgeQrDestination.ts'))

test('usMobileDigits takes 10-digit US numbers, with or without the leading 1', () => {
  assert.equal(rules.usMobileDigits('(318) 555-0142'), '3185550142')
  assert.equal(rules.usMobileDigits('+1 318.555.0142'), '3185550142')
  assert.equal(rules.usMobileDigits('13185550142'), '3185550142')
  assert.equal(rules.usMobileDigits('555-0142'), null)
  assert.equal(rules.usMobileDigits('118-555-0142'), null)
  assert.equal(rules.usMobileDigits('018-555-0142'), null)
  assert.equal(rules.usMobileDigits(undefined), null)
  assert.equal(rules.formatUsMobile('3185550142'), '(318) 555-0142')
  assert.equal(rules.maskUsMobile('3185550142'), '(***) ***-0142')
})

test('lastNameMatches ignores case, accents and punctuation, and takes any part of a double surname', () => {
  assert.equal(rules.lastNameMatches('smith', { last_name: 'Smith' }), true)
  assert.equal(rules.lastNameMatches('Pena', { last_name: 'Peña' }), true)
  assert.equal(rules.lastNameMatches("O'Brien", { last_name: 'OBrien' }), true)
  assert.equal(rules.lastNameMatches('Jones', { last_name: 'Smith-Jones' }), true)
  assert.equal(rules.lastNameMatches('Smith Jones', { last_name: 'Smith-Jones' }), true)
  assert.equal(rules.lastNameMatches('Jr', { last_name: 'Smith Jr' }), false)
  assert.equal(rules.lastNameMatches('Smyth', { last_name: 'Smith' }), false)
  assert.equal(rules.lastNameMatches('S', { last_name: 'S' }), false)
  // No last name on the record: the last word of the display name, or what comes before a comma.
  assert.equal(rules.lastNameMatches('Worker', { last_name: '', display_name: 'Pat Worker' }), true)
  assert.equal(rules.lastNameMatches('Worker', { last_name: null, display_name: 'Worker, Pat' }), true)
  assert.equal(rules.lastNameMatches('Pat', { last_name: null, display_name: 'Pat' }), false)
})

test('cleanSmsSignup checks what was typed, in 1.0 order and with its messages', () => {
  const good = { employeeNumber: ' 1042 ', lastName: ' Worker ', phone: '318-555-0142', consent: true, signatureName: ' Pat Worker ' }

  assert.deepEqual(rules.cleanSmsSignup(good), { employeeNumber: '1042', lastName: 'Worker', phone: '3185550142', signatureName: 'Pat Worker' })
  assert.deepEqual(rules.cleanSmsSignup({ ...good, lastName: '' }), { error: 'Employee number and last name are required.' })
  assert.deepEqual(rules.cleanSmsSignup({ ...good, phone: '555-0142' }), { error: 'Enter a valid 10-digit US mobile number.' })
  assert.deepEqual(rules.cleanSmsSignup({ ...good, consent: 'yes' }), { error: 'Check the consent box to sign up for SMS alerts.' })
  assert.deepEqual(rules.cleanSmsSignup({ ...good, signatureName: 'P' }), { error: 'Type your full name to sign the form.' })
  assert.equal(rules.cleanSmsSignup({ ...good, signatureName: 'x'.repeat(300) }).signatureName.length, 200)
})

test('the sign-up sticker opens its form, not a menu, and is named in QR Management and the scan log', () => {
  assert.deepEqual(scan.buildScanActions({ targetType: 'sms_signup', config: scan.parseQrActionConfig({}), forms: [] }), [])
  assert.equal(scan.SCAN_EVENT_LABELS.sms_signup, 'Signed up for emergency texts')
  assert.equal(destination.QR_TARGET_TYPE_LABELS.sms_signup, 'Emergency text alert sign-up (from Forge 1.0)')
})
