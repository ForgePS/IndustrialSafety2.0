/**
 * Unit tests for the Forge 1.0 → 2.0 field mapping (forge1xMap.ts). No database.
 *
 *   node --experimental-strip-types --test scripts/legacy-migration/forge1xMap.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')

const map = require('./forge1xMap.ts')

test('payloads stored as JSON text are unwrapped, however many times', () => {
  const inner = { category: 'injuries' }

  assert.deepEqual(map.unwrapPayload(inner), inner)
  assert.deepEqual(map.unwrapPayload(JSON.stringify(inner)), inner)
  assert.deepEqual(map.unwrapPayload(JSON.stringify(JSON.stringify(JSON.stringify(inner)))), inner)
  assert.deepEqual(map.unwrapPayload('not json'), {})
  assert.deepEqual(map.unwrapPayload(null), {})
  assert.deepEqual(map.unwrapPayload('[1,2]'), {})
})

test('values: booleans, whole numbers and names', () => {
  assert.equal(map.asBool('Yes'), true)
  assert.equal(map.asBool(0), false)
  assert.equal(map.asBool('maybe'), null)
  assert.equal(map.asInt('1,250'), 1250)
  assert.equal(map.asInt('7.9'), 7)
  assert.equal(map.asInt(''), null)
  assert.equal(map.asInt('n/a'), null)
  assert.equal(map.cleanName('  Main   Mill '), 'Main Mill')
  assert.equal(map.nameKey('Main  MILL'), map.nameKey('main mill'))
  assert.deepEqual(map.distinctNames(['Milling', 'milling ', '', 'Shipping']), ['Milling', 'Shipping'])
})

test('dates: ISO, US with AM/PM and a zone, and invalid ones', () => {
  assert.deepEqual(map.parseDateTime('2025-07-21T16:04'), { date: '2025-07-21', time: '16:04', offsetMinutes: null })
  assert.deepEqual(map.parseDateTime('2025-07-21T16:04:00Z'), { date: '2025-07-21', time: '16:04', offsetMinutes: 0 })
  assert.deepEqual(map.parseDateTime('2025-07-21 16:04-05:00'), { date: '2025-07-21', time: '16:04', offsetMinutes: -300 })
  assert.deepEqual(map.parseDateTime('07/21/2025 04:16 PM CDT'), { date: '2025-07-21', time: '16:16', offsetMinutes: -300 })
  assert.deepEqual(map.parseDateTime('7/4/2025 12:05 AM'), { date: '2025-07-04', time: '00:05', offsetMinutes: null })
  assert.deepEqual(map.parseDateTime('11/12/2025'), { date: '2025-11-12', time: null, offsetMinutes: null })
  assert.equal(map.parseDateTime('2025-02-30').date, null)
  assert.equal(map.parseDateTime('13/01/2025').date, null)
  assert.equal(map.parseDateTime('yesterday').date, null)
  assert.equal(map.asDate(new Date('2025-03-02T00:00:00Z')), '2025-03-02')
})

test('a local time is read in the company time zone, a date alone as noon', () => {
  const chicago = 'America/Chicago'

  assert.equal(map.toInstant(map.parseDateTime('2025-07-21T16:04'), chicago), '2025-07-21T21:04:00.000Z', 'summer: CDT, UTC-5')
  assert.equal(map.toInstant(map.parseDateTime('2025-01-21T16:04'), chicago), '2025-01-21T22:04:00.000Z', 'winter: CST, UTC-6')
  assert.equal(map.toInstant(map.parseDateTime('2025-07-21T16:04Z'), chicago), '2025-07-21T16:04:00.000Z', 'its own offset wins')
  assert.equal(map.toInstant(map.parseDateTime('2025-11-12'), 'America/Los_Angeles'), '2025-11-12T20:00:00.000Z')
  assert.equal(map.toInstant(map.parseDateTime(''), chicago), null)
})

test('clock times', () => {
  assert.equal(map.clockTime('4:04', 'PM'), '16:04')
  assert.equal(map.clockTime('12:30 AM'), '00:30')
  assert.equal(map.clockTime('07:30'), '07:30')
  assert.equal(map.clockTime('13:00', 'PM'), null)
  assert.equal(map.clockTime('noon'), null)
})

test('people: names, employee numbers, status and type', () => {
  assert.deepEqual(map.splitName('Smith, Jo'), { first: 'Jo', last: 'Smith' })
  assert.deepEqual(map.splitName('Mary Ann  Lee'), { first: 'Mary Ann', last: 'Lee' })
  assert.deepEqual(map.splitName('Cher'), { first: 'Cher', last: 'Cher' })
  assert.equal(map.employeeNumberKey('EMP-0042'), map.employeeNumberKey('42'))
  assert.equal(map.employeeNumberKey('000'), '0')
  assert.equal(map.employeeNumberKey('A-17'), 'a-17')
  assert.equal(map.employeeNumberKey(''), null)
  assert.equal(map.employmentStatus('On Leave'), 'leave')
  assert.equal(map.employmentStatus('TERMINATED'), 'terminated')
  assert.equal(map.employmentStatus('something else'), 'active')
  assert.equal(map.employmentType('Full Time'), 'full_time')
  assert.equal(map.employmentType('Intern'), null)
})

test('incident status: closed stays closed, in-workflow is approved, the rest submitted', () => {
  assert.equal(map.incidentStatus('closed'), 'closed')
  assert.equal(map.incidentStatus('In Workflow'), 'approved')
  assert.equal(map.incidentStatus('open'), 'submitted')
  assert.equal(map.incidentStatus(''), 'submitted')
})

test('witness lists are split and placeholders dropped', () => {
  assert.deepEqual(map.splitWitnesses('Kim Diaz, Lee Park & Ana Cruz'), ['Kim Diaz', 'Lee Park', 'Ana Cruz'])
  assert.deepEqual(map.splitWitnesses('N/A'), [])
  assert.deepEqual(map.splitWitnesses(null), [])
})

test('an incident from a spreadsheet import, with no severity', () => {
  const row = {
    id: 'i1',
    created_at: '2025-07-22T10:00:00Z',
    updated_at: '2025-07-22T10:00:00Z',
    source_payload: JSON.stringify(JSON.stringify({ IncidentDateTime: '07/21/2025 04:16 PM CDT', PersonAffected: 'Jo Smith', category: 'near-misses', status: 'in-workflow' }))
  }
  const mapped = map.mapIncident(row, { timeZone: 'America/Chicago', locationId: null, divisionId: null, personnelId: null })

  assert.equal(mapped.incident.status, 'approved')
  assert.equal(mapped.incident.incident_type, 'near_miss')
  assert.equal(mapped.incident.occurred_at, '2025-07-21T21:16:00.000Z')
  assert.equal(mapped.incident.summary, 'Jo Smith - 2025-07-21')
  assert.deepEqual(mapped.people, [{ role: 'involved', personnelId: null, notes: 'Jo Smith' }])
  assert.equal(mapped.problems.length, 0, 'a near miss needs no severity')

  const bare = map.mapIncident({ id: 'i2', created_at: '2025-09-05T14:00:00Z', source_payload: {} }, { timeZone: 'America/Chicago', locationId: null, divisionId: null, personnelId: null })

  assert.equal(bare.incident.incident_type, 'other')
  assert.equal(bare.incident.severity, 'minor')
  assert.equal(bare.incident.occurred_at, '2025-09-05T14:00:00.000Z')
  assert.equal(bare.incident.summary, 'Incident')
  assert.deepEqual(bare.problems.map(problem => problem.split(';')[0]), ['No date it happened', 'No incident type in 1.0', 'No severity in 1.0'])
})

test('OSHA recordability, outcome, type and case number', () => {
  assert.equal(map.recordability({ privacyCase: 'true', recordability: 'NOT_RECORDABLE' }), 'PRIVACY_CASE')
  assert.equal(map.recordability({ recordability: 'not recordable' }), 'NOT_RECORDABLE')
  assert.equal(map.recordability({ recordable: true }), 'RECORDABLE')
  assert.equal(map.recordability({}, false), 'NOT_RECORDABLE', 'from the linked incident')
  assert.equal(map.recordability({}), 'PENDING')
  assert.equal(map.caseOutcome('H'), 'days_away')
  assert.equal(map.caseOutcome('Job transfer'), 'job_transfer_restriction')
  assert.equal(map.caseOutcome('other'), 'other_recordable')
  assert.equal(map.caseOutcome('unknown'), null)
  assert.equal(map.caseType('1'), 'injury')
  assert.equal(map.caseType('(M5)'), 'hearing_loss')
  assert.equal(map.caseType('skin disorder'), 'skin_disorder')
  assert.equal(map.caseType('rash'), null)
  assert.equal(map.caseNumber('7', 2025), '2025-007')
  assert.equal(map.caseNumber('0007', 2025), '2025-007')
  assert.equal(map.caseNumber('2025-007', 2025), '2025-007')
  assert.equal(map.caseNumber('2025007', 2025), '2025-007')
  assert.equal(map.caseNumber('1234', 2025), '2025-1234')
  assert.equal(map.caseNumber('none', 2025), null)
  assert.equal(map.caseNumber('0', 2025), null)
})

test('roles: a draft suggestion, and the mapping file is checked', () => {
  assert.equal(map.suggestRole('tenant_owner'), 'company-owner')
  assert.equal(map.suggestRole('tenant_admin'), 'company-administrator')
  assert.equal(map.suggestRole('site_admin'), 'location-administrator')
  assert.equal(map.suggestRole('safety_manager'), 'supervisor')
  assert.equal(map.suggestRole('viewer'), 'read-only')
  assert.equal(map.suggestRole('worker'), 'employee')

  const known = { locationIds: ['loc-1'], siteIds: ['site-1'], divisions: ['Milling', 'Shipping'], roleCodes: ['tenant_admin', 'worker'] }
  const good = { sourceTenantId: 't', organizationId: 'o', sites: { 'site-1': 'loc-1' }, oshaDivisions: { milling: 'site:site-1', Shipping: 'new' }, roles: { tenant_admin: 'company-administrator' }, defaultRole: 'employee' }

  assert.deepEqual(map.checkMapping(good, known), [], 'division names match without regard to case')
  assert.deepEqual(
    map.checkMapping({ ...good, sites: { 'site-9': 'loc-9' }, oshaDivisions: { Milling: 'site:site-9' }, roles: { tenant_admin: 'boss' }, defaultRole: 'nobody' }, known),
    [
      "sites: site-9 isn't a site of this 1.0 company.",
      "sites: site-9 points at loc-9, which isn't a location of this 2.0 company.",
      'oshaDivisions: "Milling" points at site:site-9, which isn\'t a site of this 1.0 company.',
      'oshaDivisions: "Shipping" has OSHA cases or a Form 300A but no location.',
      'roles: "tenant_admin" maps to "boss", which isn\'t a 2.0 role.',
      'roles: "worker" maps to "nobody", which isn\'t a 2.0 role.',
      'defaultRole: "nobody" isn\'t a 2.0 role.'
    ]
  )
})

test("a privacy case copied as pending keeps the worker's name off the log", () => {
  const context = { locationId: 'loc', divisionId: null, personnelId: null, incidentId: null, linkedIncident: null, personnelName: undefined, today: '2026-12-05' }
  const row = { id: 'c1', created_at: '2025-03-02T00:00:00Z', source_payload: { privacyCase: true, injuryDate: '2025-03-02', employeeName: 'Alex Moore' } }
  const pending = map.mapOshaCase(row, context)

  assert.equal(pending.oshaCase.recordability, 'pending')
  assert.equal(pending.oshaCase.is_privacy_case, false)
  assert.equal(pending.oshaCase.employee_name, 'Privacy Case')
  assert.match(pending.problems.join('\n'), /privacy case in 1\.0/)

  const complete = map.mapOshaCase({ ...row, source_payload: { ...row.source_payload, caseOutcome: 'J', illnessCategory: '1' } }, context)

  assert.equal(complete.oshaCase.is_privacy_case, true, '2.0 masks the name of a flagged privacy case itself')
  assert.equal(complete.oshaCase.employee_name, 'Alex Moore')
})

test('incident files: the stored documents 1.0 lists, once each; names 2.0 can keep', () => {
  const doc = '0b5f2c4e-8f3a-4c1e-9d2a-7a1b2c3d4e5f'
  const row = {
    source_payload: JSON.stringify({
      attachments: [
        { documentId: doc.toUpperCase(), fileName: 'photo.jpg', contentType: 'image/jpeg', uploadedAt: '2025-07-22T10:00:00Z' },
        { documentId: doc, fileName: 'again.jpg' },
        { name: 'old-import.pdf', url: 'https://example.test/old.pdf' },
        'loose text'
      ]
    })
  }

  assert.deepEqual(map.incidentFiles(row), {
    files: [{ documentId: doc, fileName: 'photo.jpg', contentType: 'image/jpeg', uploadedAt: '2025-07-22T10:00:00Z' }],
    unstored: 2
  })
  assert.deepEqual(map.incidentFiles({ source_payload: {} }), { files: [], unstored: 0 })

  assert.equal(map.evidenceFileName('C:\\Users\\pat\\scene.jpg'), 'scene.jpg')
  assert.equal(map.evidenceFileName(''), 'Attachment')
  const long = map.evidenceFileName('x'.repeat(300) + '.docx')

  assert.equal(long.length, 255)
  assert.ok(long.endsWith('.docx'))
  assert.equal(map.evidenceType('image/heic'), 'photo')
  assert.equal(map.evidenceType('application/pdf'), 'document')
})

test('corrective actions: status, severity, source and owner as 1.0 meant them', () => {
  const context = { locationId: 'loc', divisionId: null, personnelId: 'p2' }

  assert.equal(map.capaStatus('ACTIVE', null), 'open', "1.0's manual create writes ACTIVE")
  assert.equal(map.capaStatus('in progress', null), 'in_progress', 'the import kept spaces')
  assert.equal(map.capaStatus('COMPLETED', '2025-08-01'), 'closed')
  assert.equal(map.capaStatus('Cancelled', null), 'canceled')
  assert.equal(map.capaStatus('OPEN', '2025-08-01'), 'open', 'reopened: completed_at is never cleared in 1.0')
  assert.equal(map.capaStatus('WAITING_PARTS', '2025-08-01'), 'closed', 'an unknown status with a completion date is done')
  assert.equal(map.capaStatus('WAITING_PARTS', null), null)
  assert.equal(map.capaStatus('', '2025-08-01'), 'closed', 'no status, but completed')
  assert.equal(map.capaStatus(null, null), 'open')

  const inspection = map.mapCorrectiveAction(
    {
      title: 'Guard missing on conveyor',
      status: 'COMPLETED',
      priority: null,
      parent_entity_type: 'INSPECTION',
      finding: 'No guard on the tail pulley',
      required_action: 'Fit a guard',
      owner_name: 'Pat Lee',
      due_date: '2025-08-15',
      completed_at: '2025-08-10T15:00:00Z',
      closeout_completed_by_name: 'Close-out link',
      evidence_notes: 'Guard fitted',
      source_payload: JSON.stringify({ inspectionTitle: 'Weekly walk', photos: [{ id: 'a', dataUrl: 'data:x' }], closeoutPhotos: [{ id: 'a', dataUrl: 'data:x' }, { id: 'b' }] }),
      created_at: '2025-08-01T12:00:00Z',
      updated_at: '2025-08-10T15:00:00Z'
    },
    context
  )

  assert.equal(inspection.capa.status, 'closed')
  assert.equal(inspection.capa.severity, 'moderate', 'inspection CAPAs have no priority in 1.0; no note for that')
  assert.equal(inspection.capa.source_type, 'inspection')
  assert.equal(inspection.capa.source_reference, 'Inspection in 1.0: Weekly walk')
  assert.equal(inspection.capa.assigned_personnel_id, 'p2')
  assert.equal(inspection.capa.due_at, '2025-08-15T23:59:00.000Z', 'end of the due day, as 2.0 does for inspection findings')
  assert.equal(inspection.capa.closed_at, '2025-08-10T15:00:00.000Z')
  assert.equal(inspection.capa.action_plan, 'Fit a guard')
  assert.match(inspection.capa.description, /Finding: No guard/)
  assert.doesNotMatch(inspection.capa.description, /Owner in 1\.0/, 'the owner has a 2.0 record')
  assert.match(inspection.capa.closure_notes, /Completed in Forge 1\.0 by Close-out link[\s\S]*Guard fitted/)
  assert.deepEqual(inspection.problems, ["2 photo(s) are kept inside 1.0's record (not as files); not copied. They stay in the copied snapshot."])

  const qr = map.mapCorrectiveAction(
    { title: 'x'.repeat(250), status: 'OPEN', priority: 'HIGH', parent_entity_type: 'QR_ISSUE', owner_name: 'Anonymous scanner', source_payload: { category: 'Leak', immediateHazard: true }, created_at: '2025-08-01T12:00:00Z' },
    context
  )

  assert.equal(qr.capa.severity, 'high')
  assert.equal(qr.capa.assigned_personnel_id, null, "a QR report's person is the reporter, not the owner")
  assert.equal(qr.capa.title.length, 200)
  assert.match(qr.capa.description, /^x{250}\n\nReported by: Anonymous scanner \(immediate hazard\)\n\nCategory: Leak$/)
  assert.equal(qr.capa.source_reference, 'QR issue report in 1.0')

  const odd = map.mapCorrectiveAction({ title: 'Odd', status: 'WAITING', priority: 'P1', parent_entity_type: '', created_at: '2025-08-01T12:00:00Z' }, { locationId: null, divisionId: null, personnelId: null, personnelName: 'Sam Ortiz' })

  assert.equal(odd.capa.status, 'open')
  assert.equal(odd.capa.source_type, 'manual')
  assert.equal(odd.capa.source_reference, null)
  assert.match(odd.capa.description, /Owner in 1\.0: Sam Ortiz/)
  assert.deepEqual(odd.problems, ['Status "WAITING" isn\'t a 2.0 status; copied as Open. Review it.', 'Priority "P1" isn\'t a 2.0 severity; set to Moderate. Review it.'])
})
