/**
 * Field slice F3 (inspections, reports, corrective actions): unit tests for the F3 part of src/lib/forgeFieldRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f3-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFieldRules.ts'))

const field = (key, over = {}) => ({ key, label: key, fieldType: 'text', sectionKey: 'main', sectionLabel: 'Main', required: false, readOnly: false, lookupOptions: [], ...over })

const INCIDENT_FIELDS = [
  field('incident_type', { fieldType: 'select', required: true, lookupOptions: ['injury', 'near_miss', 'security', 'medical_refusal', 'drug_alcohol', 'other'].map(key => ({ key, label: key })) }),
  field('occurred_at', { fieldType: 'datetime', required: true }),
  field('location_id', { fieldType: 'location', sectionKey: 'where', sectionLabel: 'Where', required: true }),
  field('division_id', { fieldType: 'division', sectionKey: 'where', sectionLabel: 'Where' }),
  field('summary', { fieldType: 'textarea', sectionKey: 'what', sectionLabel: 'What happened', required: true }),
  field('involves_injury', { fieldType: 'switch', sectionKey: 'what', sectionLabel: 'What happened' }),
  field('internal_ref', { readOnly: true, sectionKey: 'what', sectionLabel: 'What happened' })
]

test('every report type maps to its module, and unknown slugs to nothing', () => {
  assert.deepEqual(
    rules.FIELD_REPORT_KINDS.map(kind => [kind.slug, kind.module]),
    [
      ['incident', 'incident'],
      ['near-miss', 'incident'],
      ['security', 'incident'],
      ['hazard', 'observation'],
      ['observation', 'observation']
    ]
  )
  assert.equal(rules.fieldReportKind('nope'), null)
  assert.equal(rules.fieldReportPermission(rules.fieldReportKind('hazard')), 'observations.create')
  assert.equal(rules.fieldReportModuleRoute(rules.fieldReportKind('near-miss')), '/incidents')
})

test('report steps follow the form sections, hide presets and read-only fields, and drop desktop-only types', () => {
  const incident = rules.fieldReportSteps(INCIDENT_FIELDS, rules.fieldReportKind('incident'))

  assert.deepEqual(
    incident.map(step => [step.key, step.fields.map(f => f.key)]),
    [
      ['main', ['incident_type', 'occurred_at']],
      ['where', ['location_id', 'division_id']],
      ['what', ['summary', 'involves_injury']]
    ]
  )
  assert.deepEqual(
    incident[0].fields[0].lookupOptions.map(option => option.key),
    ['injury', 'other'],
    'near miss and security have their own report; refusals and testing need the full form'
  )

  const nearMiss = rules.fieldReportSteps(INCIDENT_FIELDS, rules.fieldReportKind('near-miss'))

  assert.deepEqual(nearMiss[0].fields.map(f => f.key), ['occurred_at'], 'the type is preset, not asked')
})

test('defaults come from context, drafts win, presets win over drafts', () => {
  const kind = rules.fieldReportKind('near-miss')
  const context = { locationId: 'loc-1', divisionId: null, nowLocal: '2026-12-18T09:05' }
  const values = rules.fieldReportDefaults(INCIDENT_FIELDS, kind, context)

  assert.equal(values.location_id, 'loc-1')
  assert.equal(values.occurred_at, '2026-12-18T09:05')
  assert.equal(values.involves_injury, false)
  assert.equal(values.incident_type, 'near_miss')

  const restored = rules.fieldReportDefaults(INCIDENT_FIELDS, kind, context, { summary: 'Forklift backed out fast', incident_type: 'injury', unknown: 'x', location_id: 7 })

  assert.equal(restored.summary, 'Forklift backed out fast')
  assert.equal(restored.incident_type, 'near_miss')
  assert.equal(restored.location_id, 'loc-1', 'non-text draft values are ignored')
  assert.equal('unknown' in restored, false)
})

test('missing required answers are listed; switches never count as missing', () => {
  const steps = rules.fieldReportSteps(INCIDENT_FIELDS, rules.fieldReportKind('incident'))

  assert.deepEqual(rules.missingRequired(steps[2].fields, { summary: '  ', involves_injury: false }), ['summary'])
  assert.deepEqual(rules.missingRequired(steps[2].fields, { summary: 'Slipped', involves_injury: false }), [])
})

test('local date-times and the photo window', () => {
  assert.equal(rules.localDateTime(new Date(2026, 11, 8, 7, 4)), '2026-12-08T07:04')

  const now = new Date('2026-12-18T12:00:00Z')

  assert.equal(rules.withinReportPhotoWindow('2026-12-18T11:30:00Z', now), true)
  assert.equal(rules.withinReportPhotoWindow('2026-12-17T12:30:00Z', now), true, 'photos taken offline may follow for a day (F7a)')
  assert.equal(rules.withinReportPhotoWindow('2026-12-17T11:30:00Z', now), false)
  assert.equal(rules.withinReportPhotoWindow(null, now), false)
  assert.equal(rules.withinReportPhotoWindow('not a date', now), false)
})

test('inspections group by date and status', () => {
  const today = '2026-12-18'

  assert.equal(rules.fieldInspectionGroup({ status: 'draft', inspection_date: '2026-12-17' }, today), 'overdue')
  assert.equal(rules.fieldInspectionGroup({ status: 'in_progress', inspection_date: today }, today), 'today')
  assert.equal(rules.fieldInspectionGroup({ status: 'returned', inspection_date: '2026-12-20' }, today), 'upcoming')
  assert.equal(rules.fieldInspectionGroup({ status: 'submitted', inspection_date: '2026-12-01' }, today), 'completed')
  assert.equal(rules.fieldInspectionGroup({ status: 'canceled', inspection_date: today }, today), null)
})

test('corrective action completion', () => {
  const can = new Set(['corrective_actions.submit'])

  assert.equal(rules.canCompleteCapa('open', can), true)
  assert.equal(rules.canCompleteCapa('in_progress', can), true)
  assert.equal(rules.canCompleteCapa('pending_verification', can), false)
  assert.equal(rules.canCompleteCapa('open', new Set()), false)
  assert.match(rules.validateCompletionNote('  '), /what was done/i)
  assert.equal(rules.validateCompletionNote('Replaced the guard'), null)
  assert.match(rules.validateCompletionNote('x'.repeat(4001)), /4,000/)
})

test('Home links to the Field inspections hub and my corrective actions', () => {
  const byKey = Object.fromEntries(rules.FIELD_QUICK_ACTIONS.map(link => [link.key, link.href]))

  assert.equal(byKey.inspect, '/field/inspections')
  assert.equal(byKey.actions, '/field/actions')
  assert.equal(rules.fieldInspectionPath('i1'), '/field/inspections/i1')
  assert.equal(rules.fieldActionPath('c1'), '/field/actions/c1')
})

test('observations start as named; the reporter can choose anonymous', () => {
  const fields = [field('reporting_mode', { fieldType: 'select', required: true }), field('title', { required: true })]

  assert.equal(rules.fieldReportDefaults(fields, rules.fieldReportKind('observation'), { locationId: null, nowLocal: '' }).reporting_mode, 'named')
  assert.equal(rules.fieldReportDefaults(fields, rules.fieldReportKind('hazard'), { locationId: null, nowLocal: '' }, { reporting_mode: 'anonymous' }).reporting_mode, 'anonymous')
  assert.equal(rules.fieldReportSteps(fields, rules.fieldReportKind('hazard'))[0].fields.some(f => f.key === 'reporting_mode'), true)
})

test('a blank draft value never replaces a default', () => {
  const values = rules.fieldReportDefaults(INCIDENT_FIELDS, rules.fieldReportKind('incident'), { locationId: 'loc-1', nowLocal: '2026-12-18T09:05' }, { location_id: '', summary: 'x' })

  assert.equal(values.location_id, 'loc-1')
  assert.equal(values.summary, 'x')
})

test('steps follow the configured field order, not the section labels', () => {
  const fields = [
    field('assigned_to_personnel_id', { sectionKey: 'assignment', sectionLabel: 'Assignment', sortOrder: 110 }),
    field('observation_type', { sectionKey: 'classification', sectionLabel: 'Classification', sortOrder: 30 }),
    field('description', { sectionKey: 'identity', sectionLabel: 'Observation', sortOrder: 20 }),
    field('title', { sectionKey: 'identity', sectionLabel: 'Observation', sortOrder: 10 })
  ]

  assert.deepEqual(
    rules.fieldReportSteps(fields, rules.fieldReportKind('observation')).map(step => [step.key, step.fields.map(f => f.key)]),
    [
      ['identity', ['title', 'description']],
      ['classification', ['observation_type']],
      ['assignment', ['assigned_to_personnel_id']]
    ]
  )
})
