/**
 * Unit tests for the incident report printout rules (src/lib/forgeIncidentPrintRules.ts), port of 1.0 platform-api
 * industrial/incident-print.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/incident-print-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeIncidentPrintRules.ts'))

const incident = (overrides = {}) => ({
  incident_number: 'INC-0042',
  summary: 'Forklift struck racking',
  occurred_at: '2026-12-15T16:52:00.000Z',
  status: 'submitted',
  incident_type: 'property_damage',
  severity: 'moderate',
  involves_injury: false,
  involves_vehicle: true,
  property_damage: true,
  locations: { name: 'Main Plant' },
  divisions: { name: 'Shipping' },
  ...overrides
})

test('every form on the printout names its incident', () => {
  const reference = Object.fromEntries(rules.incidentPrintReference(incident()))

  assert.equal(reference.Incident, 'INC-0042 · Forklift struck racking')
  assert.equal(reference.Location, 'Main Plant · Shipping')
  assert.equal(reference.Occurred, new Date('2026-12-15T16:52:00.000Z').toLocaleString('en-US'))
  assert.equal(Object.fromEntries(rules.incidentPrintReference(incident({ occurred_at: null, divisions: null }))).Occurred, '')
  assert.equal(Object.fromEntries(rules.incidentPrintReference(incident({ divisions: null }))).Location, 'Main Plant')
})

test('detail rows use the company labels and fall back to the stored keys', () => {
  const rows = Object.fromEntries(
    rules.incidentPrintDetailRows({ incident: incident(), typeLabel: 'Property Damage', severityLabel: '', statusLabel: 'Submitted', reportedBy: 'Pat Driver' })
  )

  assert.equal(rows['Incident number'], 'INC-0042')
  assert.equal(rows.Type, 'Property Damage')
  assert.equal(rows.Severity, 'moderate')
  assert.equal(rows.Status, 'Submitted')
  assert.equal(rows['Reported by'], 'Pat Driver')
  assert.equal(rows.Division, 'Shipping')
  assert.equal(rows['Review flags'], 'Vehicle, Property Damage')
  assert.equal(rules.incidentReviewFlags(incident({ involves_vehicle: false, property_damage: false })), 'None')
})
