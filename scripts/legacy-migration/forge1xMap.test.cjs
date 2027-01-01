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

test('a 1.0 medical refusal is a Medical Refusal with its signed acknowledgment', () => {
  // 1.0's signature pad saved JPEG data URLs.
  const employeeSignature = 'data:image/jpeg;base64,' + '/9j/'.repeat(80)
  const witnessSignature = 'data:image/jpeg;base64,' + 'QUJD'.repeat(80)
  const acknowledgment = {
    confirmations: { voluntary: true, askedQuestions: true, understandsRisks: true, documentsDecision: true, mayRequestLater: true, doesNotWaiveRights: 'true' },
    servicesOffered: ['clinic', 'ambulance', 'not-a-service'],
    servicesOther: '',
    employeeDecision: 'decline-ambulance',
    employeeDecisionOther: '',
    employeeStatementAck: true,
    employeeSignature,
    employeeSignedAt: '2025-08-02T10:15',
    witnessName: 'Sam Ortiz',
    witnessTitle: 'Supervisor',
    witnessSignature,
    witnessSignedAt: '2025-08-02T10:20',
    additionalComments: 'Will see own doctor.',
    patientStatement: 'not a 1.0 field'
  }
  const row = {
    id: 'mr1',
    created_at: '2025-08-02T15:30:00Z',
    source_payload: JSON.stringify({ category: 'medical-refusals', severity: 'low', dateOccurred: '2025-08-02T10:00', personAffected: 'Jo Smith', medicalRefusalAcknowledgment: acknowledgment })
  }
  const mapped = map.mapIncident(row, { timeZone: 'America/Chicago', locationId: null, divisionId: null, personnelId: null })

  assert.equal(mapped.incident.incident_type, 'medical_refusal')
  assert.deepEqual(mapped.problems, [])
  assert.deepEqual(mapped.incident.medical_refusal, {
    confirmations: { voluntary: true, askedQuestions: true, understandsRisks: true, documentsDecision: true, mayRequestLater: true, doesNotWaiveRights: true },
    servicesOffered: ['clinic', 'ambulance'],
    servicesOther: '',
    employeeDecision: 'decline-ambulance',
    employeeDecisionOther: '',
    patientStatement: '',
    employeeStatementAck: true,
    employeeSignature,
    employeeSignedAt: '2025-08-02T10:15',
    witnessName: 'Sam Ortiz',
    witnessTitle: 'Supervisor',
    witnessSignature,
    witnessSignedAt: '2025-08-02T10:20',
    additionalComments: 'Will see own doctor.'
  })
  assert.equal(map.incidentMedicalRefusal(row).value.patientStatement, '', '1.0 had no patient statement')

  // A signature kept as a link, and a form missing its employee signature: copied as 1.0 had it, and reported.
  const linked = map.incidentMedicalRefusal({
    source_payload: { category: 'medical-refusals', medicalRefusalAcknowledgment: { ...acknowledgment, employeeSignature: '', witnessSignature: 'https://example.com/sig.png' } }
  })

  assert.equal(linked.value.witnessSignature, '')
  assert.equal(linked.value.witnessName, 'Sam Ortiz')
  assert.match(linked.problems[0], /witness signature .* not copied/)
  assert.match(linked.problems[1], /incomplete \(Employee signature is required\.\)/)

  // A refusal with no form at all (a spreadsheet import): the type, no form.
  const bare = map.mapIncident({ id: 'mr2', created_at: '2025-08-02T15:30:00Z', source_payload: { category: 'medical-refusals', severity: 'low' } }, { timeZone: 'UTC', locationId: null, divisionId: null, personnelId: null })

  assert.equal(bare.incident.incident_type, 'medical_refusal')
  assert.equal(bare.incident.medical_refusal, null)
  assert.match(bare.problems.join('\n'), /no signed acknowledgment in 1\.0/)

  // Other types carry no form, whatever the payload holds.
  const injury = map.mapIncident({ id: 'i3', created_at: '2025-08-02T15:30:00Z', source_payload: { category: 'injuries', severity: 'low', medicalRefusalAcknowledgment: acknowledgment } }, { timeZone: 'UTC', locationId: null, divisionId: null, personnelId: null })

  assert.equal(injury.incident.medical_refusal, null)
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

  // Where OSHA cases nothing places go: skip, a 2.0 location, or a 1.0 site.
  assert.deepEqual(map.checkMapping({ ...good, oshaUnplaced: { pending: 'skip', recordable: 'site:site-1', notRecordable: 'loc-1' } }, known), [])
  assert.deepEqual(map.checkMapping({ ...good, autoSignatures: ['form-1'] }, known), [])
  assert.deepEqual(map.checkMapping({ ...good, autoSignatures: 'form-1' }, known), ['autoSignatures: must be a list of 1.0 form ids.'])
  const listed = files => map.checkMapping({ ...good, firebaseFiles: { business: 'business-1', files } }, known)

  assert.deepEqual(listed({ 'tenants/t/dot/a.pdf': { size: 10, contentType: 'application/pdf' } }), [])
  assert.match(listed({ 'tenants/other/dot/a.pdf': { size: 10, contentType: 'application/pdf' }, 'tenants/t/dot/b.pdf': { size: 0, contentType: 'application/pdf' } })[0], /^firebaseFiles: 2 file\(s\)/)
  assert.match(map.checkMapping({ ...good, firebaseFiles: ['a.pdf'] }, known)[0], /^firebaseFiles: must be an object/)
  assert.deepEqual(map.checkMapping({ ...good, oshaUnplaced: { pending: 'site-1' } }, known), [], 'a bare 1.0 site id')
  assert.deepEqual(map.checkMapping({ ...good, oshaUnplaced: { pending: 'loc-9', voided: 'skip' } }, known), [
    'oshaUnplaced: "pending" is "loc-9", which is neither "skip", a location of this 2.0 company nor a site of this 1.0 company.',
    'oshaUnplaced: "voided" isn\'t one of pending, recordable, notRecordable.'
  ])
  assert.deepEqual(map.checkMapping({ ...good, oshaUnplaced: 'skip' }, known), ['oshaUnplaced: must be an object such as { "pending": "skip", "recordable": "skip" }.'])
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
  assert.deepEqual(inspection.problems, [], 'photos are copied as evidence by migrate-tenant, not noted here')
  assert.deepEqual(
    map.capaPhotoLists(map.unwrapPayload(JSON.stringify({ photos: [{ id: 'a' }], closeoutPhotos: [{ id: 'b' }] }))).map(list => [list.values.length, list.label]),
    [
      [1, 'Photo from Forge 1.0'],
      [1, 'Close-out photo from Forge 1.0']
    ]
  )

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

test('OSHA placement: an establishment naming exactly one mapped site or division', () => {
  const places = [
    { names: ['Main  Mill', 'MM'], locationId: 'loc-mill' },
    { names: ['North Yard', 'NY'], locationId: 'loc-yard' },
    { names: ['Stuttgart Milling Operations'], locationId: 'loc-stuttgart', division: 'Stuttgart Milling Operations' },
    { names: ['Unmapped'], locationId: null }
  ]

  assert.equal(map.caseEstablishment({ establishment: '', establishmentName: ' Main   Mill ' }), 'Main Mill')
  assert.deepEqual(map.placeFromEstablishment('main mill', places), { locationId: 'loc-mill', division: null }, 'a site by name, without case or spaces')
  assert.deepEqual(map.placeFromEstablishment('NY', places), { locationId: 'loc-yard', division: null }, 'a site by its key')
  assert.deepEqual(map.placeFromEstablishment('Producers Rice Mill / Stuttgart Milling Operations / Packing', places), { locationId: 'loc-stuttgart', division: 'Stuttgart Milling Operations' }, 'a path naming a division')
  assert.deepEqual(map.placeFromEstablishment('Stuttgart Milling Operations - 5th Floor', places), { locationId: 'loc-stuttgart', division: 'Stuttgart Milling Operations' })
  assert.equal(map.placeFromEstablishment('5th Floor', places), null, 'a room name places nothing')
  assert.equal(map.placeFromEstablishment('Packing', places), null)
  assert.equal(map.placeFromEstablishment('Main Mill / North Yard', places), null, 'two places is no answer')
  assert.equal(map.placeFromEstablishment('Unmapped', places), null, 'a place with no 2.0 location')
  assert.equal(map.placeFromEstablishment('', places), null)
  assert.equal(map.placeFromEstablishment('Main Millwright shop', places), null, 'only whole parts count')

  assert.equal(map.unplacedGroup('pending'), 'pending')
  assert.equal(map.unplacedGroup('recordable'), 'recordable')
  assert.equal(map.unplacedGroup('not_recordable'), 'notRecordable')
})

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

test('inline photos: what each 1.0 photo entry is', () => {
  assert.deepEqual(map.readInlinePhoto({ id: 'p1', fileName: 'a.png', contentType: 'image/png', dataUrl: `data:image/png;base64,${PNG}` }), { kind: 'data', fileName: 'a.png', contentType: 'image/png', dataUrl: `data:image/png;base64,${PNG}` })
  assert.equal(map.readInlinePhoto(`data:image/jpeg;base64,${PNG}`).fileName, 'photo.jpg', 'a bare data URL is named by its type')
  assert.deepEqual(map.readInlinePhoto({ id: 'q', fileName: 'shelf.jpg', contentType: 'image/jpeg', objectKey: 'tenants/t/sanitation/i/q.jpg', sizeBytes: 5120 }), {
    kind: 'object',
    fileName: 'shelf.jpg',
    contentType: 'image/jpeg',
    objectKey: 'tenants/t/sanitation/i/q.jpg',
    sizeBytes: 5120
  })
  assert.equal(map.readInlinePhoto('tenants/t/x/y.jpg').kind, 'object', 'a bare storage key')
  assert.equal(map.readInlinePhoto({ documentId: 'A0000000-0000-4000-8000-000000000001' }).documentId, 'a0000000-0000-4000-8000-000000000001')
  assert.equal(map.readInlinePhoto({ url: 'https://firebasestorage.googleapis.com/x.jpg' }).kind, 'link')
  assert.equal(map.readInlinePhoto('Photo of the guard').kind, 'unknown')
  assert.equal(map.readInlinePhoto({ id: 'b' }).kind, 'unknown')
})

test('inline photos: data URLs are decoded and checked as 2.0 checks an upload', () => {
  const png = map.decodePhotoDataUrl(`data:image/png;base64,${PNG}`)

  assert.equal(png.contentType, 'image/png')
  assert.equal(png.bytes.length, 70)
  assert.equal(map.decodePhotoDataUrl(`data:image/jpg;name=a.jpg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64')}`).contentType, 'image/jpeg', 'image/jpg and extra parameters')
  assert.deepEqual(map.decodePhotoDataUrl('data:image/jpeg;base64,AAAA'), { error: "its bytes aren't a image/jpeg image" })
  assert.deepEqual(map.decodePhotoDataUrl('data:text/plain;base64,AAAA'), { error: '"text/plain" isn\'t an image type 2.0 keeps' })
  assert.deepEqual(map.decodePhotoDataUrl('data:image/png,abc'), { error: "it isn't a base64 data URL" })
  assert.deepEqual(map.decodePhotoDataUrl('data:image/png;base64,'), { error: 'it is empty' })
  assert.match(map.decodePhotoDataUrl(`data:image/png;base64,${Buffer.alloc(map.MAX_INLINE_PHOTO_BYTES + 1, 0x89).toString('base64')}`).error, /over 2\.0's 10 MB/)
  assert.equal(map.photoExtension('image/webp'), 'webp')
  assert.equal(map.photoExtension('application/pdf'), null)
})

test('training records: course, dates, score, certificates as 1.0 lists them', () => {
  const record = map.readTrainingRecord(
    {
      id: 'r1',
      title: 'Forklift',
      course_name: ' Forklift   Operator ',
      completed_at: '2025-03-04T15:00:00Z',
      expires_at: '2028-03-04T05:00:00Z',
      status: 'ACTIVE',
      source_collection: 'training_database_xlsx',
      source_payload: JSON.stringify({ percent: 92, courseCode: 'FL-1', instructorName: 'Dana Reyes', notes: 'Hands-on', certificateNumber: 'C-778', employeeNumber: 'EMP-0042', attemptNumber: 2, certificateUploads: [{ documentId: 'B0000000-0000-4000-8000-000000000001', fileName: 'card.pdf', contentType: 'application/pdf' }, { documentId: 'not-an-id' }] }),
      created_at: '2025-03-04T15:00:00Z'
    },
    'America/Chicago'
  )

  assert.equal(record.courseTitle, 'Forklift Operator')
  assert.equal(record.courseCode, 'FL-1')
  assert.equal(record.employeeNumber, 'EMP-0042')
  assert.equal(record.archived, false)
  assert.deepEqual(
    { ...record.completion, notes: undefined },
    { completed_at: '2025-03-04T15:00:00.000Z', expires_at: '2028-03-03', score: 92, result: 'passed', instructor: 'Dana Reyes', certificate_number: 'C-778', notes: undefined, source: 'manual', approval_status: 'approved', approved_at: '2025-03-04T15:00:00.000Z', created_at: '2025-03-04T15:00:00.000Z', updated_at: '2025-03-04T15:00:00.000Z' },
    'expiry is the day it ends on the company clock (05:00 UTC is still the 3rd in Chicago)'
  )
  assert.match(record.completion.notes, /Hands-on[\s\S]*Attempt 2 in 1\.0[\s\S]*training spreadsheet/)
  assert.deepEqual(record.certificates.map(file => file.documentId), ['b0000000-0000-4000-8000-000000000001'])
  assert.deepEqual(record.problems, [])

  const odd = map.readTrainingRecord({ id: 'r2', title: 'Ladders', completed_at: null, expires_at: null, source_payload: { completedAt: '06/01/2024', scorePercent: 140, result: 'failed' }, created_at: '2024-06-01T00:00:00Z' }, 'America/Chicago')

  assert.equal(odd.completion.completed_at, '2024-06-01T17:00:00.000Z', 'a date in the payload, at noon company time')
  assert.equal(odd.completion.score, null)
  assert.equal(odd.completion.result, 'failed')
  assert.deepEqual(odd.problems, ['Score "140" isn\'t between 0 and 100; copied without a score.'])

  const backwards = map.readTrainingRecord({ id: 'r3', title: 'X', completed_at: '2025-05-01T12:00:00Z', expires_at: '2025-04-01T12:00:00Z', source_payload: {} }, 'UTC')

  assert.equal(backwards.completion.expires_at, null)
  assert.equal(backwards.completion.result, 'completed', 'no result and no score: completed, as 1.0 shows it')
  assert.match(backwards.problems[0], /expires \(2025-04-01\) before it was completed/)
  assert.equal(map.readTrainingRecord({ title: 'Y', source_payload: {} }, 'UTC').completion, null, 'no completion date')
  assert.equal(map.readTrainingRecord({ title: 'Y', archived_at: '2025-01-01', source_payload: {} }, 'UTC').archived, true)
})

test('training records: a person 1.0 knows only by employee number becomes an inactive 2.0 person', () => {
  const read = map.readTrainingRecord({ title: 'PPE policy', completed_at: '2024-01-02T12:00:00Z', source_payload: { employeeNumber: 'EMP-0500', importEmployeeName: 'Morgan,  Riley' } }, 'UTC')

  assert.equal(read.employeeNumber, 'EMP-0500')
  assert.equal(read.employeeName, 'Morgan, Riley')
  assert.equal(map.readTrainingRecord({ title: 'PPE policy', source_payload: {} }, 'UTC').employeeName, null)
  assert.deepEqual(map.mapTrainingOnlyPerson('EMP-0500', read.employeeName), {
    first_name: 'Riley',
    last_name: 'Morgan',
    employee_number: 'EMP-0500',
    employment_status: 'inactive',
    custom_data: { source_system: 'forge_1x', created_from: 'training_records', note: map.TRAINING_ONLY_PERSON_NOTE }
  })
  const nameless = map.mapTrainingOnlyPerson('EMP-0501', null)

  assert.equal(`${nameless.first_name} ${nameless.last_name}`, 'Employee EMP-0501', 'no name on the records: named by the number')
})

test('training LMS: courses, assignments and graded completions', () => {
  assert.deepEqual(map.mapTrainingCourse({ id: 's1', title: 'Lockout', edition: '2024', description: 'LOTO basics', status: 'PUBLISHED', created_at: '2025-01-01T00:00:00Z' }), {
    title: 'Lockout',
    description: 'LOTO basics\n\nEdition: 2024',
    is_active: true,
    custom_data: { source_system: 'forge_1x', source_id: 's1' },
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2025-01-01T00:00:00.000Z'
  })
  assert.equal(map.mapTrainingCourse({ title: 'Old', status: 'ARCHIVED' }).is_active, false)

  const assignment = { title: 'Lockout 2025', due_at: '2025-02-01T05:59:00Z', created_at: '2025-01-05T12:00:00Z' }

  assert.equal(map.assignmentStatus({ status: 'NOT_STARTED' }, assignment), 'assigned')
  assert.equal(map.assignmentStatus({ status: 'IN_PROGRESS' }, assignment), 'in_progress')
  assert.equal(map.assignmentStatus({ status: 'FAILED' }, assignment), 'in_progress', 'a failed attempt can be retried')
  assert.equal(map.assignmentStatus({ status: 'PASSED' }, assignment), 'completed')
  assert.equal(map.assignmentStatus({ status: 'NOT_STARTED', completed_at: '2025-01-09' }, assignment), 'completed')
  assert.equal(map.assignmentStatus({ status: 'NOT_STARTED' }, { ...assignment, archived_at: '2025-03-01T00:00:00Z' }), 'canceled')

  const mapped = map.mapTrainingAssignment({ status: 'NOT_STARTED', created_at: '2025-01-06T12:00:00Z' }, assignment, 'America/Chicago')

  assert.equal(mapped.due_date, '2025-01-31', "due at 23:59 Chicago time is that day")
  assert.equal(mapped.assigned_at, '2025-01-06T12:00:00.000Z')
  assert.equal(mapped.canceled_at, null)
  const canceled = map.mapTrainingAssignment({ status: 'NOT_STARTED' }, { ...assignment, archived_at: '2025-03-01T00:00:00Z' }, 'UTC')

  assert.equal(canceled.canceled_at, '2025-03-01T00:00:00.000Z')
  assert.match(canceled.cancel_reason, /Archived in Forge 1\.0/)

  assert.deepEqual(map.mapTrainingCompletion({ score_percent: 85, passing_percent: 80, result: 'PASSED', attempt_number: 2, completed_at: '2025-01-09T15:00:00Z', created_at: '2025-01-09T15:00:00Z' }), {
    completed_at: '2025-01-09T15:00:00.000Z',
    score: 85,
    result: 'passed',
    notes: 'Attempt 2 in 1.0, passing mark 80%',
    source: 'online',
    approval_status: 'approved',
    approved_at: '2025-01-09T15:00:00.000Z',
    created_at: '2025-01-09T15:00:00.000Z'
  })
  assert.equal(map.mapTrainingCompletion({ score_percent: 60, passing_percent: 80, completed_at: '2025-01-09T15:00:00Z' }).result, 'failed', 'no result word: by the passing mark')
  assert.equal(map.trainingResult('Incomplete'), 'incomplete')
  assert.equal(map.trainingResult(''), 'completed')
})

test('scan: where a 1.0 QR goes in 2.0, its status and access', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  assert.equal(map.scanPlacement('LOCATION', id).placement.type, 'location')
  assert.deepEqual(map.scanPlacement('machine', id).placement, { type: 'asset', sourceTable: 'industrial_equipment', targetTable: 'forge_assets', waitsFor: 'equipment' })
  assert.equal(map.scanPlacement('VEHICLE', id).placement.targetTable, 'forge_fleet_vehicles')
  assert.deepEqual(map.scanPlacement('loto procedure', id).placement, { type: 'asset', sourceTable: 'industrial_loto_procedures', targetTable: 'forge_loto_procedures', waitsFor: 'LOTO procedure' })
  assert.match(map.scanPlacement('SUPPLY_KIT', id).reason, /request stations/)
  // The emergency text sign-up sticker is placed on the company itself (migrate-tenant.cjs), not by scanPlacement.
  assert.equal(map.scanTargetKey('emergency sms signup'), map.SMS_SIGNUP_TARGET)
  assert.match(map.scanPlacement('WIDGET', id).reason, /no QR code for a widget/)
  assert.match(map.scanPlacement('EQUIPMENT', '').reason, /points at nothing/)

  assert.equal(map.scanAccessMode('PUBLIC_ACTION'), 'public_report', '1.0 let anyone report an issue on public QRs')
  assert.equal(map.scanAccessMode('public-limited'), 'public_report')
  assert.equal(map.scanAccessMode('EMPLOYEE_NUMBER'), 'employee_number')
  assert.equal(map.scanAccessMode('AUTHENTICATED_RECORD'), 'employee_number')
  assert.equal(map.scanAccessMode('AUTHENTICATED_ONLY'), 'signed_in')
  assert.equal(map.scanAccessMode(null), 'signed_in', "1.0's default")

  assert.equal(map.scanStatus({ status: 'ACTIVE' }), 'active')
  assert.equal(map.scanStatus({ status: 'LOST' }), 'disabled')
  assert.equal(map.scanStatus({ status: 'REPLACED' }), 'disabled')
  assert.equal(map.scanStatus({ status: 'ARCHIVED' }), 'archived')
  assert.equal(map.scanStatus({ status: 'ACTIVE', archived_at: '2025-01-01' }), null, 'deleted in 1.0')
  assert.equal(map.isLiveScanQr({ status: 'ACTIVE', token_hash: 'ab' }), true)
  assert.equal(map.isLiveScanQr({ status: 'ACTIVE', token_hash: null }), false, 'never issued a token: no sticker')
  assert.equal(map.isLiveScanQr({ status: 'INACTIVE', token_hash: 'ab' }), false)

  assert.equal(map.scanQrNumber('qr-a1b2c3'), 'QR-A1B2C3', 'the code printed on the sticker')
  assert.equal(map.scanQrNumber(''), null)
  assert.equal(map.scanQrNumber('has spaces'), null)
})

test("scan: a 1.0 QR's action menu as 2.0's", () => {
  const plain = map.mapScanConfig({})

  assert.deepEqual(plain.config, {
    reportIssue: true,
    inspectionTemplates: {},
    markOutOfService: true,
    returnToService: true,
    employeeReturnToService: false,
    outOfServiceOnFailedInspection: true,
    history: true,
    lotoView: true,
    formTemplateIds: []
  }, 'a switch 1.0 left unset is on, as in 2.0')
  assert.deepEqual(plain.notes, [])

  const set = map.mapScanConfig({ report_issue: 'false', allowHistoryAccess: false, viewLoto: 0, returnToService: true, dailyInspection: true, weeklyInspection: false, inspectionTemplates: { DAILY: 't-1', weekly: 't-2' }, jsaId: 'j-1' }, { employeeReturnToService: true })

  assert.equal(set.config.reportIssue, false)
  assert.equal(set.config.history, false)
  assert.equal(set.config.lotoView, false)
  assert.equal(set.config.employeeReturnToService, true, 'the mapping file kept 1.0 behaviour')
  assert.deepEqual(set.config.inspectionTemplates, {}, "1.0's checklists aren't copied")
  assert.deepEqual(set.notes, [
    "Its daily inspection checklist in 1.0 isn't copied (1.0's inspection templates aren't): choose a 2.0 checklist on the QR code.",
    "It linked to a JSA in 1.0, which 2.0's scan menu doesn't carry."
  ], 'the weekly checklist was turned off, so no note')
  assert.equal(map.mapScanConfig({ returnToService: false }, { employeeReturnToService: true }).config.employeeReturnToService, false, 'no return to service at all')
  assert.equal(map.scanQrSettings({ label: 'A', scan_count: 1, updated_at: 'x' }), map.scanQrSettings({ label: 'A', scan_count: 9, updated_at: 'y' }), 'a scan is not a change')
  assert.notEqual(map.scanQrSettings({ label: 'A' }), map.scanQrSettings({ label: 'B' }))
})

test('scan: the scan log, equipment status changes and issue reports', () => {
  const event = map.mapScanEvent({ id: 'e1', action: 'REPORT_ISSUE', result: 'OK', anonymous: true, metadata: { correctiveActionId: 'ca-1', markOutOfService: false }, scanned_at: '2025-08-03T12:00:00Z' })

  assert.equal(event.action, 'report_issue')
  assert.equal(event.result, 'ok')
  assert.equal(event.correctiveActionId, 'ca-1')
  assert.deepEqual(event.metadata, { correctiveActionId: 'ca-1', markOutOfService: false, forge_1x_id: 'e1', forge_1x_action: 'REPORT_ISSUE', anonymous: true })
  assert.equal(event.scanned_at, '2025-08-03T12:00:00.000Z')
  assert.equal(map.mapScanEvent({ id: 'e2', action: 'CONTEXT' }).action, 'open', "the scan menu opening is 2.0's scan")
  assert.equal(map.mapScanEvent({ id: 'e3', action: null, response_status: 404 }).result, 'failed', 'Firebase-era entries have no action')
  assert.equal(map.mapScanEvent({ id: 'e4', action: 'SMS_SIGNUP', result: 'DENIED' }).result, 'denied')
  assert.equal(map.mapScanEvent({ id: 'e5', action: 'SOMETHING_NEW' }).action, 'something_new')

  assert.deepEqual(map.scanStatusChange({ event_type: 'ASSET_MARKED_OUT_OF_SERVICE', event_at: '2025-08-03T12:00:00Z', details: { reason: 'Leak', personnelId: 'p1', personnelName: 'Sam Ortiz', source: 'QR_ISSUE' } }), {
    from_status: 'active',
    to_status: 'out_of_service',
    reason: 'Leak',
    notes: null,
    source: 'qr_issue',
    personnelId: 'p1',
    actor_name: 'Sam Ortiz',
    changed_at: '2025-08-03T12:00:00.000Z'
  })
  assert.equal(map.scanStatusChange({ event_type: 'ASSET_RETURNED_TO_SERVICE', details: { notes: 'Fixed' }, event_at: '2025-08-04T12:00:00Z' }).to_status, 'active')
  assert.equal(map.scanStatusChange({ event_type: 'TOKEN_ISSUED' }), null)

  const issue = { id: 'ca-1', parent_entity_type: 'QR_ISSUE', parent_entity_id: 'qr-1', title: 'Leak at pump 3', description: 'Oil on the floor', priority: 'HIGH', assigned_personnel_id: 'p1', source_payload: JSON.stringify({ source: 'QR_ISSUE', qrLinkId: 'qr-1', category: 'Leak', immediateHazard: true, reporterName: 'Sam Ortiz', reporterPersonnelId: 'p1' }), created_at: '2025-08-03T12:00:00Z' }

  assert.equal(map.isScanIssue(issue), true)
  assert.equal(map.isScanIssue({ parent_entity_type: 'INSPECTION' }), false)
  assert.equal(map.scanIssueQrId(issue), 'qr-1')
  assert.equal(map.scanIssueQrId({ parent_entity_type: 'QR_ISSUE', parent_entity_id: 'qr-2', source_payload: {} }), 'qr-2')
  assert.deepEqual(map.mapScanIssue(issue), {
    title: 'Leak at pump 3',
    description: 'Oil on the floor',
    priority: 'high',
    category: 'Leak',
    immediate_hazard: true,
    anonymous: false,
    reporter_name: 'Sam Ortiz',
    reporterPersonnelId: 'p1',
    created_at: '2025-08-03T12:00:00.000Z'
  })
  const anonymous = map.mapScanIssue({ title: '', priority: 'P1', source_payload: { anonymous: true, reporterName: 'Anonymous scanner' } })

  assert.equal(anonymous.anonymous, true)
  assert.equal(anonymous.reporter_name, null, "1.0's placeholder name isn't a name")
  assert.equal(anonymous.priority, 'medium')
  assert.equal(anonymous.description, 'Issue reported from a QR scan', 'the title stands in for a missing description')
})

test('scan: the mapping file settings', () => {
  const base = { sourceTenantId: 't', organizationId: 'o', sites: {}, oshaDivisions: {}, roles: {}, defaultRole: 'employee' }
  const known = { locationIds: [], siteIds: [], divisions: [], roleCodes: [] }

  assert.deepEqual(map.checkMapping(base, known), [], 'both are optional')
  assert.deepEqual(map.checkMapping({ ...base, scanUnplaced: 'location', scanEmployeeReturnToService: true }, known), [])
  assert.deepEqual(map.checkMapping({ ...base, scanUnplaced: 'skip', scanEmployeeReturnToService: 'yes' }, known), [
    'scanUnplaced: "skip" isn\'t one of wait, leave, location.',
    'scanEmployeeReturnToService: must be true or false.'
  ])
})

test('equipment: a 1.0 equipment row as 1.0 shows it', () => {
  const typed = map.readEquipment({ name: 'Pump 3', equipment_number: 'P-3', equipment_type: 'Pump', source_payload: { manufacturer: 'Goulds', serialNumber: 'SN1', areaName: 'Boiler room', notes: 'Seal replaced 2024' } })

  assert.equal(typed.name, 'Pump 3')
  assert.equal(typed.tag, 'P-3')
  assert.equal(typed.type, 'Pump')
  assert.equal(typed.manufacturer, 'Goulds')
  assert.equal(typed.model, null)
  assert.equal(typed.serialNumber, 'SN1')
  assert.equal(typed.area, 'Boiler room')
  assert.equal(typed.notes, 'Seal replaced 2024')

  // Imported from Firebase: a placeholder name, the rest in a payload stored as JSON text, a number for a tag.
  const imported = map.readEquipment({ name: 'imported-abc', equipment_number: null, equipment_type: null, source_payload: JSON.stringify({ equipmentName: 'Bagger  2', assetTag: 1042, category: 'Packing', make: 'Premier', locationDetail: 'Line 2' }) })

  assert.equal(imported.name, 'Bagger 2', "the payload's name replaces 1.0's placeholder")
  assert.equal(imported.tag, '1042')
  assert.equal(imported.type, 'Packing')
  assert.equal(imported.manufacturer, 'Premier')
  assert.equal(imported.area, 'Line 2')
})

test('equipment: status, condition, type and number', () => {
  assert.equal(map.equipmentStatus({ status: 'ARCHIVED', archived_at: null }), null, 'deleted in 1.0')
  assert.equal(map.equipmentStatus({ status: 'ACTIVE', archived_at: '2025-01-01' }), null)
  assert.deepEqual(map.equipmentStatus({ status: 'ACTIVE', source_payload: {} }), { status: 'active', note: null })
  assert.deepEqual(map.equipmentStatus({ status: 'Out of Service' }), { status: 'out_of_service', note: null })
  assert.deepEqual(map.equipmentStatus({ status: 'ACTIVE', source_payload: { outOfService: true } }), { status: 'out_of_service', note: null }, "a scan's flag wins")
  assert.deepEqual(map.equipmentStatus({ status: 'under-repair' }), { status: 'maintenance', note: null })
  assert.deepEqual(map.equipmentStatus({ status: 'DECOMMISSIONED' }), { status: 'retired', note: null })
  assert.deepEqual(map.equipmentStatus({ status: 'Spare' }), { status: 'active', note: 'Its 1.0 status "Spare" isn\'t one of 2.0\'s; copied as active.' })

  assert.deepEqual(map.equipmentCondition(''), { condition: 'good', note: null })
  assert.deepEqual(map.equipmentCondition('Needs repair'), { condition: 'poor', note: null })
  assert.deepEqual(map.equipmentCondition('broken'), { condition: 'unserviceable', note: null })
  assert.equal(map.equipmentCondition('Meh').condition, 'good')

  assert.equal(map.suggestAssetType('Forklift'), 'forklift')
  assert.equal(map.suggestAssetType('Overhead Crane'), 'crane')
  assert.equal(map.suggestAssetType('Conveyor'), 'machine')
  assert.equal(map.suggestAssetType('Fire Extinguisher'), 'safety_device')
  assert.equal(map.suggestAssetType('Air Compressor'), 'facility_system')
  assert.equal(map.suggestAssetType('Pump'), 'equipment')
  assert.equal(map.suggestAssetType(''), 'equipment')

  assert.equal(map.assetTypeFor({ forklift: 'forklift' }, 'FORKLIFT'), 'forklift', 'matched by name, any case')
  assert.equal(map.assetTypeFor({ Pump: 'not-a-type' }, 'Pump'), 'equipment')
  assert.equal(map.assetTypeFor(undefined, 'Pump'), 'equipment')

  assert.equal(map.assetNumberOf(' P-3 '), 'P-3')
  assert.equal(map.assetNumberOf(''), null)
  assert.equal(map.assetNumberOf('x'.repeat(41)), null, 'too long to be a tag')
})

test('equipment: the mapping file setting', () => {
  const base = { sourceTenantId: 't', organizationId: 'o', sites: {}, oshaDivisions: {}, roles: {}, defaultRole: 'employee' }
  const known = { locationIds: [], siteIds: [], divisions: [], roleCodes: [] }

  assert.deepEqual(map.checkMapping({ ...base, equipmentTypes: { Forklift: 'forklift', Pump: 'equipment' } }, known), [])
  assert.deepEqual(map.checkMapping({ ...base, equipmentTypes: { Pump: 'pumps' } }, known), [
    'equipmentTypes: "Pump" maps to "pumps", which isn\'t one of equipment, forklift, crane, machine, tool, ppe, safety_device, facility_system, vehicle_equipment, technology, other.'
  ])
  assert.deepEqual(map.checkMapping({ ...base, equipmentTypes: ['forklift'] }, known), ['equipmentTypes: must be an object such as { "Forklift": "forklift" }.'])
})

test("an incident's drug & alcohol consent forms come across with their signatures and employee links", () => {
  const employeeSignature = 'data:image/jpeg;base64,' + '/9j/'.repeat(80)
  const consent = {
    id: 'da-1',
    employeeName: 'Pat Driver',
    personnelId: '0198aaaa-0000-7000-8000-000000000001',
    testingRequired: true,
    reason: 'post-accident',
    reasonOther: '',
    consent: { informed: true, voluntaryConsent: true, understandsRefusal: true, authorizesResults: true, mayAskQuestions: true },
    employeeSignature,
    employeeSignedAt: '2025-08-02T10:15',
    witnessName: 'Sam Ortiz',
    witnessSignature: 'https://example.com/sig.png',
    witnessSignedAt: '',
    testStatus: 'completed',
    substances: ['drug', 'alcohol'],
    collectionSite: 'Stuttgart clinic',
    orderedAt: '2025-08-02T11:00',
    completedAt: '2025-08-02T12:30',
    resultNotes: 'Negative',
    additionalComments: ''
  }
  const copied = new Map([['0198aaaa-0000-7000-8000-000000000001', '22222222-2222-4222-8222-222222222222']])
  const row = {
    id: 'da',
    created_at: '2025-08-02T15:30:00Z',
    source_payload: { category: 'vehicle', severity: 'low', dateOccurred: '2025-08-02T10:00', drugAlcoholConsents: [consent, { id: 'untouched' }] }
  }
  const mapped = map.mapIncident(row, { timeZone: 'UTC', locationId: null, divisionId: null, personnelId: null, personnelIdOf: id => copied.get(id) || null })

  assert.equal(mapped.incident.drug_alcohol_consents.length, 1, 'an untouched form is dropped')
  const [form] = mapped.incident.drug_alcohol_consents

  assert.equal(form.personnelId, '22222222-2222-4222-8222-222222222222')
  assert.equal(form.employeeSignature, employeeSignature)
  assert.equal(form.witnessSignature, '', 'a signature kept as a link is not copied')
  assert.equal(form.resultNotes, 'Negative')
  assert.deepEqual(form.substances, ['drug', 'alcohol'])
  assert.match(mapped.problems.join('\n'), /Pat Driver: the witness signature on the drug & alcohol consent isn't a drawn image/)

  // The older single form (payload.drugAlcohol) belongs to the person affected.
  const legacy = map.incidentDrugAlcoholConsents(
    { source_payload: { personAffected: 'Jo Smith', personnelId: 'p-1', drugAlcohol: { testingRequired: false, reason: 'post-accident', testStatus: 'completed' } } },
    { personnelId: '33333333-3333-4333-8333-333333333333' }
  )

  assert.equal(legacy.value.length, 1)
  assert.equal(legacy.value[0].employeeName, 'Jo Smith')
  assert.equal(legacy.value[0].personnelId, '33333333-3333-4333-8333-333333333333')

  // Nothing filled in: no forms.
  assert.deepEqual(map.incidentDrugAlcoholConsents({ source_payload: { drugAlcohol: { testingRequired: false, testStatus: 'not-started' } } }).value, [])
  assert.deepEqual(map.mapIncident({ id: 'x', created_at: '2025-08-02T15:30:00Z', source_payload: { category: 'injury' } }, { timeZone: 'UTC', locationId: null, divisionId: null, personnelId: null }).incident.drug_alcohol_consents, [])
})

test('a 1.0 Drug/Alcohol incident becomes Drug & Alcohol with its reasonable suspicion observation', () => {
  const observerSignature = 'data:image/jpeg;base64,' + '/9j/'.repeat(80)
  const reasonableSuspicion = {
    observedAt: '2025-09-04T07:40',
    indicators: ['odor-alcohol', 'unsteady-gait', 'not-a-sign'],
    indicatorsOther: '',
    observationNarrative: 'Strong odor of alcohol at the scale house; swaying while standing.',
    dotCovered: 'yes',
    observerName: 'Sam Ortiz',
    observerTitle: 'Supervisor',
    observerTrained: true,
    observerSignature,
    observerSignedAt: '2025-09-04T07:55',
    secondObserverName: 'Lee Park',
    secondObserverTitle: 'Lead',
    secondObserverSignature: 'https://example.com/sig.png',
    removedFromDuty: true,
    removedFromDutyAt: '2025-09-04T07:45',
    transportation: 'company-escort',
    transportationOther: '',
    employeeStatement: 'Says it was from last night.',
    followUpNotes: ''
  }
  const mapped = map.mapIncident(
    { id: 'rs', created_at: '2025-09-04T13:00:00Z', source_payload: { category: 'drug-alcohol', severity: 'low', dateOccurred: '2025-09-04T07:40', reasonableSuspicion } },
    { timeZone: 'UTC', locationId: null, divisionId: null, personnelId: null }
  )

  assert.equal(mapped.incident.incident_type, 'drug_alcohol')
  assert.deepEqual(mapped.incident.reasonable_suspicion.indicators, ['odor-alcohol', 'unsteady-gait'])
  assert.equal(mapped.incident.reasonable_suspicion.dotCovered, true)
  assert.equal(mapped.incident.reasonable_suspicion.observerSignature, observerSignature)
  assert.equal(mapped.incident.reasonable_suspicion.secondObserverSignature, '', 'a signature kept as a link is not copied')
  assert.match(mapped.problems.join('\n'), /second observer signature .* not copied/)
  assert.equal(map.mapIncident({ id: 'x', created_at: '2025-09-04T13:00:00Z', source_payload: { category: 'injuries' } }, { timeZone: 'UTC', locationId: null, divisionId: null, personnelId: null }).incident.reasonable_suspicion, null)

  // No observation in 1.0: the type, no observation.
  const bare = map.incidentReasonableSuspicion({ source_payload: { category: 'drug-alcohol' } })

  assert.equal(bare.value, null)
  assert.match(bare.problems[0], /no reasonable suspicion observation/)
})

test('disciplinary actions: types, categories, rescinds and write-ups', () => {
  const row = { action_type: 'FINAL_WARNING', category: 'PPE', action_date: '2025-05-02', reason: ' No glasses ', status: 'ACTIVE', created_at: '2025-05-02T15:00:00Z', attachments: [{ documentId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', fileName: 'w.pdf' }, { documentId: 'nope' }] }
  const mapped = map.mapDisciplinaryAction(row)

  assert.equal(mapped.action.action_type, 'final_warning')
  assert.equal(mapped.action.category, 'ppe')
  assert.equal(mapped.action.reason, 'No glasses')
  assert.equal(mapped.action.status, 'active')
  assert.equal(mapped.action.rescinded_reason, null)
  assert.deepEqual(mapped.notes, [])
  assert.equal(map.mapDisciplinaryAction({ ...row, action_type: 'DEMOTION' }), null, 'a type 2.0 lacks is not copied')
  assert.equal(map.mapDisciplinaryAction({ ...row, category: 'Odd' }).action.category, 'other')
  assert.equal(map.mapDisciplinaryAction({ ...row, category: 'Odd' }).notes.length, 1)
  assert.equal(map.mapDisciplinaryAction({ ...row, reason: '' }).action.reason, 'No reason was recorded in Forge 1.0.')

  const rescinded = map.mapDisciplinaryAction({ ...row, status: 'RESCINDED', updated_at: '2025-05-03T10:00:00Z' }).action

  assert.equal(rescinded.status, 'rescinded')
  assert.equal(rescinded.rescinded_at, '2025-05-03T10:00:00.000Z', 'no rescinded date falls back to the last change')
  assert.equal(rescinded.rescinded_reason, 'Rescinded in Forge 1.0 (no reason recorded).')
  assert.deepEqual(map.disciplineAttachments(row), [{ documentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', fileName: 'w.pdf', contentType: '' }])
  assert.deepEqual(map.disciplineAttachments({ attachments: 'not json' }), [])
})

test('LOTO: status, energy types and photos', () => {
  assert.equal(map.lotoStatus({ status: 'ACTIVE' }).status, 'approved')
  assert.equal(map.lotoStatus({ status: 'approved' }).status, 'approved', "1.0's legacy APPROVED")
  assert.equal(map.lotoStatus({ status: 'NEEDS_CORRECTION' }).status, 'draft')
  assert.equal(map.lotoStatus({ status: 'PENDING_APPROVAL' }).status, 'review')
  assert.equal(map.lotoStatus({ status: 'CLOSED' }).status, 'retired')
  assert.equal(map.lotoStatus({ status: 'ACTIVE', archived_at: '2025-01-01' }), null, 'deleted in 1.0')
  assert.match(map.lotoStatus({ status: 'WEIRD' }).note, /isn't one of 2\.0's; copied as a draft/)

  assert.equal(map.lotoEnergyType('Electrical', ''), 'electrical')
  assert.equal(map.lotoEnergyType('', 'H-2'), 'hydraulic', 'the tag code decides when there is no name')
  assert.equal(map.lotoEnergyType('Controlled Gravity', 'CG-1'), 'gravity')
  assert.equal(map.lotoEnergyType('Stored energy', ''), 'stored_energy')
  assert.equal(map.lotoEnergyType('Water', 'W-1'), 'other', '2.0 has no water type; the W tag code keeps its badge')

  assert.deepEqual(
    map.lotoPhotos([{ imageUrl: 'data:image/png;base64,AA', fileName: 'a.png', annotations: [{ x1: 0, y1: 0, x2: 2, y2: 0.5 }, { x1: 0.1, y1: 0.1, x2: 0.1, y2: 0.1 }] }, { fileName: 'empty' }]),
    [{ url: 'data:image/png;base64,AA', fileName: 'a.png', caption: null, annotations: [{ id: 'a0', x1: 0, y1: 0, x2: 1, y2: 0.5 }] }],
    'arrows clamped to the photo, zero-length ones dropped, entries with no image skipped'
  )
  assert.deepEqual(map.lotoPhotos([], { url: 'https://x/y.jpg', fileName: 'y.jpg' }).map(photo => photo.url), ['https://x/y.jpg'], "older single-photo fields")
  assert.equal(map.lotoPhotoKind('data:image/png;base64,AA'), 'data')
  assert.equal(map.lotoPhotoKind('https://firebasestorage.example/x.jpg'), 'link')
  assert.equal(map.lotoPhotoKind('tenants/t/loto/x.jpg'), 'stored')
})

test('LOTO: a procedure, its precautions, sequences and equipment', () => {
  const fields = map.readLotoProcedure({
    title: '  Pump   3 lockout ',
    procedure_number: null,
    revision: 'Rev 4',
    scope: '[object Object]',
    source_payload: JSON.stringify({
      procedureNumber: 'P-9',
      description: 'Seal swaps',
      notes: [{ id: 'a', category: 'Thermal', text: 'Hot.' }, { id: 'a', text: 'Hot again.' }, { shortName: 'Fans' }, { text: '' }],
      shutdownSequence: [{ step: 'Stop', description: '' }, { step: '', description: 'Lock it.' }, {}],
      restorationChecks: ['Area clear', { checkKey: 'guards', label: 'Guards on' }],
      equipmentId: 'not-a-uuid',
      equipmentNumber: 'P-3',
      equipmentName: 'Pump 3',
      reviewReturnNotes: 'Fix step 2',
      equipmentImageUrl: 'data:image/png;base64,AA'
    })
  })

  assert.equal(fields.title, 'Pump 3 lockout')
  assert.equal(fields.number, 'P-9')
  assert.equal(fields.revisionNumber, 4)
  assert.equal(fields.scope, 'Seal swaps', 'an object array written as text is not a scope')
  assert.deepEqual(fields.precautions.precautions, [
    { key: 'a', category: 'Thermal', text: 'Hot.' },
    { key: 'custom-fans', category: 'General', text: 'Fans' }
  ])
  assert.equal(fields.precautions.given, 3, 'the repeated key is counted, so the report says it was left out')
  assert.deepEqual(fields.shutdown.sequence, [{ step: 'Stop', description: 'Stop' }, { step: 'Step 2', description: 'Lock it.' }])
  assert.deepEqual(fields.restorationChecks, [{ key: 'area-clear', label: 'Area clear' }, { key: 'guards', label: 'Guards on' }])
  assert.deepEqual(fields.equipment, { id: '', tag: 'P-3', name: 'Pump 3', type: '' })
  assert.deepEqual(fields.returns, [{ notes: 'Fix step 2', at: null, userId: null, name: null }])
  assert.equal(fields.equipmentPhotos.length, 1)
  assert.equal(map.readLotoProcedure({ title: '', source_payload: { equipmentName: 'Mixer' } }).title, 'Mixer LOTO', "1.0's title when none was given")
  assert.equal(map.readLotoProcedure({ title: 'x', revision: 'B' }).revisionNumber, null)
})

test('LOTO: lockout points and steps, from child rows or from the payload', () => {
  const procedure = { id: 'p', source_payload: {} }
  const fromRows = map.lotoContent(procedure, {
    energySources: [
      { id: 'e1', energy_type: 'Electrical', magnitude: '480V', description: 'Feed', sort_order: 0 },
      { id: 'e2', energy_type: 'Pneumatic', sort_order: 1 },
      { id: 'e3', energy_type: 'Gone', sort_order: 2, archived_at: '2025-01-01' }
    ],
    isolationPoints: [{ id: 'i1', energy_source_id: 'e1', label: 'Breaker 4', location_description: 'MCC', isolation_method: 'Open and lock', source_payload: { descriptionCode: 'E-1', lockoutDeviceName: 'Lock' } }],
    steps: [
      { id: 's2', step_phase: 'VERIFICATION', step_number: 2, instruction: 'Verify zero energy: Try start', isolation_point_id: 'i1', is_verification: true },
      { id: 's1', step_phase: 'ISOLATION', step_number: 1, instruction: 'Open breaker 4', isolation_point_id: 'i1', is_verification: false }
    ]
  })

  assert.deepEqual(
    fromRows.points.map(point => [point.energy_type, point.energy_code, point.source_name, point.isolation_location, point.isolation_device, point.lockout_device, point.verification_method, point.sourceIds.map(([, id]) => id).join(',')]),
    [
      ['electrical', 'E-1', 'Electrical', 'MCC', 'Open and lock', 'Lock', 'Try start', 'i1,e1'],
      ['pneumatic', null, 'Pneumatic', 'Not recorded in Forge 1.0', null, null, 'Not recorded in Forge 1.0', 'e2']
    ],
    'an energy source no point names is a point of its own; deleted rows are left out'
  )
  assert.deepEqual(fromRows.points[1].missing, ['where it is isolated', 'how zero energy is verified'])
  assert.deepEqual(
    fromRows.steps.map(step => [step.sourceId, step.step_type, step.title, step.verification_required]),
    [
      ['s1', 'isolate', 'Isolate energy: Breaker 4', false],
      ['s2', 'verify', 'Verify isolation: Breaker 4', true]
    ]
  )

  const fromPayload = map.lotoContent({ source_payload: { steps: [{ energySourceName: 'Hydraulic', isolationLocationText: 'Pump room', verificationMethodName: 'Gauge at 0', stepNumber: 2 }, {}, { energySourceName: 'Electrical', printedProcedureDescription: 'Open the disconnect', stepNumber: 1 }] } }, { energySources: [], isolationPoints: [], steps: [] })

  assert.deepEqual(fromPayload.points.map(point => point.energy_type), ['electrical', 'hydraulic'], 'in step order; an empty step is skipped')
  assert.deepEqual(
    fromPayload.steps.map(step => `${step.step_type}: ${step.instructions}`),
    ['isolate: Open the disconnect', 'isolate: Isolate Hydraulic at Pump room', 'verify: Verify zero energy: Gauge at 0']
  )
})

test('scan: the LOTO procedure a QR links to', () => {
  assert.equal(map.scanLotoProcedureId({ viewLoto: true, lotoProcedureId: 'abc' }), 'abc')
  assert.equal(map.scanLotoProcedureId(null), '')
  assert.deepEqual(map.mapScanConfig({ lotoProcedureId: 'abc' }).notes, ["It linked to a LOTO procedure in 1.0, which 2.0's scan menu doesn't carry."])
  assert.deepEqual(map.mapScanConfig({ lotoProcedureId: 'abc' }, { lotoCopied: true }).notes, [], 'copied onto the same asset: its menu opens it')
})

test('sanitation checklists: 1.0 sections become 2.0 sections, answers keyed to them, with extras kept', () => {
  const template = { description: 'Daily', sections: [{ id: 'hk', title: 'Housekeeping', questions: [{ id: 'HK Dust', label: 'Dust', riskLevel: 'CRITICAL', autoFail: true }, { id: 'hk-floor', label: 'Floor', riskLevel: 'MAJOR' }] }] }
  const checklist = map.sanitationSections(JSON.stringify(template))

  assert.equal(checklist.description, 'Daily')
  assert.equal(checklist.sections[0].questions[0].riskLevel, 'critical')
  const dustId = checklist.ids.get('HK Dust')

  assert.match(dustId, /^[a-z0-9][a-z0-9_-]*$/, "1.0's id becomes one 2.0 accepts")
  assert.equal(checklist.ids.get('hk-floor'), 'hk-floor')

  const answers = map.sanitationResponses(
    { 'HK Dust': { result: 'FAIL', notes: 'Ledges', photos: [{ objectKey: 'tenants/t/sanitation/a.jpg', sizeBytes: 10 }] }, 'hk-floor': 'PASS', retired: { answer: 'N/A', label: 'Old question', severity: 'MAJOR' } },
    checklist.sections,
    checklist.ids
  )

  assert.deepEqual(answers.responses[dustId], { answer: 'fail', notes: 'Ledges' })
  assert.equal(answers.responses['hk-floor'].answer, 'pass')
  assert.equal(answers.photos[dustId].length, 1)
  assert.equal(answers.sections.length, 2, 'an answer to a question no longer on the checklist is kept')
  assert.equal(answers.sections[1].questions[0].label, 'Old question')
  assert.equal(answers.sections[1].questions[0].riskLevel, 'major')
  assert.equal(answers.responses.retired.answer, 'na')

  const done = map.mapSanitationInspection({ status: 'COMPLETED', completed_at: '2025-04-01T12:00:00Z', created_at: '2025-04-01T11:00:00Z' }, answers.sections, answers.responses, false)

  assert.equal(done.status, 'completed')
  assert.equal(done.compliance_status, 'critical_fail', 'scored as 2.0 scores when 1.0 kept no result')
  assert.equal(done.score_percent, 0)
  assert.equal(done.failed_count, 1)
  assert.equal(map.mapSanitationInspection({ status: 'COMPLETED', score_percent: 92.5, compliance_status: 'PASS' }, answers.sections, answers.responses, false).score_percent, 92.5)
  const cancelled = map.mapSanitationInspection({ status: 'CANCELLED', updated_at: '2025-04-02T00:00:00Z' }, answers.sections, answers.responses, false)

  assert.equal(cancelled.status, 'discarded')
  assert.equal(cancelled.discard_reason, 'Cancelled in Forge 1.0.')
  assert.equal(map.mapSanitationInspection({ status: 'IN_PROGRESS' }, [], {}, false).status, 'in_progress')
  assert.equal(map.mapSanitationTemplate({ template_json: { sections: [] } }), null)
  assert.equal(map.mapSanitationTemplate({ name: 'Mine', category: 'PRE_OP', template_json: template }).template.category, 'preop')
})

test('sanitation signatures: drawn when 1.0 kept the image, typed in the signer name otherwise', () => {
  const drawn = map.sanitationSignature([{ name: 'Pat', dataUrl: 'data:image/png;base64,AAAA', signedAt: '2025-01-01T00:00:00Z' }], 'Other', null)

  assert.deepEqual(drawn, { kind: 'drawn', name: 'Pat', value: 'data:image/png;base64,AAAA', signed_at: '2025-01-01T00:00:00.000Z' })
  assert.deepEqual(map.sanitationSignature(null, 'Sam', '2025-01-02T00:00:00Z'), { kind: 'typed', name: 'Sam', value: null, signed_at: '2025-01-02T00:00:00.000Z' })
  assert.equal(map.sanitationSignature('[]', '', null).name, 'Signed in Forge 1.0')
})

test('sanitation records: statuses, numbers and the rules 2.0 checks', () => {
  assert.equal(map.mapSanitationFinding({ status: 'RESOLVED', severity: 'HIGH', recurrence_count: 3, category: 'Dust Control' }).status, 'closed')
  const finding = map.mapSanitationFinding({ status: 'OPEN', severity: 'MAJOR', recurrence_count: 0, regulation_refs: '["OSHA 1910.272", "OSHA 1910.272"]' })

  assert.deepEqual([finding.severity, finding.recurrence_count, finding.is_recurring, finding.regulation_refs], ['major', 1, false, ['OSHA 1910.272']])
  assert.equal(map.mapSanitationFinding({ category: 'Dust Control' }).category, 'dust_control')

  const dust = map.mapSanitationDust({ dust_depth: 4, unit: 'MM', is_priority_area: true, exceeds_action_level: false }, 0.125)

  assert.equal(dust.dust.depth_in, 0.1575)
  assert.equal(dust.dust.exceeds, true, 'over the action level is worked out as 2.0 does')
  assert.equal(dust.notes.length, 1)
  assert.ok(map.mapSanitationDust({ dust_depth: null }, 0.125).error)

  const schedule = map.mapSanitationSchedule({ title: 'Legs', frequency: 'CUSTOM', frequency_custom: 'Every 10 days', ppe_required: '["Gloves"]', verification_method: 'ATP_SWAB' })

  assert.equal(schedule.schedule.frequency, 'monthly')
  assert.match(schedule.notes[0], /Every 10 days/)
  assert.equal(schedule.schedule.verification_method, 'atp')
  assert.deepEqual(schedule.schedule.ppe, ['Gloves'])
  assert.equal(map.mapSanitationSchedule({ frequency: 'BI_WEEKLY' }).schedule.frequency, 'biweekly')

  const task = map.mapSanitationTask({ status: 'COMPLETED', completed_at: '2025-05-01T10:00:00Z', verification_required: true }, 'Jo')

  assert.equal(task.status, 'awaiting_verification')
  assert.equal(task.signature.name, 'Jo')
  assert.equal(map.mapSanitationTask({ status: 'COMPLETED', verification_required: false, updated_at: '2025-05-01T10:00:00Z' }, 'Jo').status, 'closed')
  assert.equal(map.mapSanitationTask({ status: 'SKIPPED' }, '').cancel_reason, 'Skipped in Forge 1.0.')

  const atp = map.mapSanitationVerification({ method: 'ATP', result: 'FAIL' }, 'Vi')

  assert.equal(atp.verification.method, 'other', 'ATP with no reading is recorded as Other')
  assert.match(atp.verification.notes, /Reclean required/)
  assert.equal(map.mapSanitationVerification({ method: 'ATP', result: 'PASS', result_data: { rlu: 12 } }, 'Vi').verification.atp_rlu, 12)

  assert.ok(map.mapSanitationAirRequest({ status: 'APPROVED', equipment_status_confirmed: true }).error, 'approved without the ignition checks is not copied')
  assert.equal(map.mapSanitationAirRequest({ status: 'DENIED', denial_reason: 'Running' }).request.decision_note, 'Running')

  const spill = map.mapSanitationSpill({ status: 'CLOSED', building: 'Mill', area: 'Bay 2', product: '', reported_at: '2025-03-01T00:00:00Z' })

  assert.deepEqual([spill.status, spill.exact_location, spill.product, spill.close_note], ['closed', 'Mill - Bay 2', 'Not recorded in Forge 1.0', 'Closed in Forge 1.0.'])
  assert.ok(spill.cleaned_at && spill.verified_at, 'a closed spill has every step before it')

  const pest = map.mapSanitationPestCheck({ activity_level: 'MEDIUM', number_observed: 3 })

  assert.deepEqual([pest.activity_level, pest.pest_category], ['moderate', 'other'])
  assert.equal(map.mapSanitationPestCheck({}).activity_level, 'none')
  assert.equal(map.mapSanitationPestDevice({ device_type: 'BAIT', pest_type: 'MICE' }).device_type, 'bait_station')

  const sample = map.mapSanitationSample({ pass_fail: 'FAIL', sample_type: 'LISTERIA', collected_at: '2025-02-01T00:00:00Z' })

  assert.deepEqual([sample.status, sample.sample_type, sample.result], ['failed', 'swab', 'Fail'])
  assert.equal(map.mapSanitationConcern({ status: 'CONVERTED' }, true).status, 'converted')
  assert.equal(map.mapSanitationConcern({ status: 'CONVERTED' }, false).status, 'resolved', 'converted to a finding that was not copied')
  assert.equal(map.sanitationChemicalPurpose('Food contact sanitizer'), 'sanitizer')
  assert.equal(map.matchSanitationChemical({ name: ' Quat  Sanitizer', manufacturer: 'Acme' }, [{ id: 'a', product_name: 'quat sanitizer', manufacturer: 'ACME' }, { id: 'b', product_name: 'Other' }]), 'a')
  assert.equal(map.matchSanitationChemical({ name: 'Quat Sanitizer' }, [{ id: 'a', product_name: 'Quat Sanitizer' }, { id: 'b', product_name: 'Quat Sanitizer' }]), null, 'two products of that name: no match')

  const taken = new Set(['san-2025-000001'])

  assert.deepEqual(map.sanitationNumber('SAN-2025-000002', 'abcdef12-0000', taken, 'SAN'), { number: 'SAN-2025-000002', changed: false })
  assert.deepEqual(map.sanitationNumber('SAN-2025-000001', 'abcdef12-0000', taken, 'SAN'), { number: 'SAN-2025-000001-1X-ABCDEF', changed: true })
  assert.deepEqual(map.sanitationCounters(['SAN-2025-000002', 'SAN-2025-000010', 'FND-2024-000003', 'SAN-2025-000001-1X-ABCDEF']), [
    { kind: 'SAN', year: 2025, last: 10 },
    { kind: 'FND', year: 2024, last: 3 }
  ])
  assert.equal(map.mapSanitationProfile({ dust_action_threshold_inches: 50, facility_types: ['grain elevator'] }).profile.dust_threshold_in, 0.125)
  assert.deepEqual(map.mapSanitationProfile({ facility_types: ['grain elevator'] }).profile.facility_types, ['Grain Elevator'])
})

test('scan: what a 1.0 QR points at, and a supply request station as 2.0 keeps one', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  assert.deepEqual(map.scanEffectiveTarget({ target_type: 'loto-procedure', target_id: id }), { type: 'LOTO_PROCEDURE', id })
  assert.deepEqual(map.scanEffectiveTarget({ target_type: 'LOTO_PROCEDURE', target_id: null, action_config: { lotoProcedureId: id } }), { type: 'LOTO_PROCEDURE', id }, 'a LOTO sticker kept without a target opens the procedure its settings name')
  assert.deepEqual(map.scanEffectiveTarget({ target_type: null, target_id: null, action_config: { viewLoto: true } }), { type: '', id: '' }, 'points at nothing')
  assert.deepEqual(map.scanEffectiveTarget({ target_type: 'EQUIPMENT', target_id: null, action_config: { formOnly: true, formDefinitionId: id } }), { type: 'FORM', id }, 'a sticker for the form its settings name')
  assert.deepEqual(map.scanEffectiveTarget({ target_type: 'EQUIPMENT', target_id: 'pump', action_config: { formDefinitionId: id } }), { type: 'EQUIPMENT', id: 'pump' }, 'its target comes first')
  assert.deepEqual(map.scanEffectiveTarget({ target_type: 'EQUIPMENT', target_id: null, action_config: { viewForms: false, formDefinitionId: id } }), { type: 'EQUIPMENT', id: '' }, 'its form is turned off')

  const direct = map.mapScanConfig({ formOnly: true, formDefinitionId: id }, { formCopied: true })

  assert.equal(direct.config.formOnly, true)
  assert.deepEqual(direct.notes, [])
  assert.match(map.mapScanConfig({ formDefinitionId: id }).notes.join(), /linked to a form in 1\.0/)

  const defaults = map.mapSupplyStation({ label: ' Break  room ', action_config: {} })

  assert.equal(defaults.station.name, 'Break room')
  assert.equal(defaults.accessMode, 'employee_number', "1.0's default: an employee ID is required")
  assert.equal(defaults.station.catalog_mode, 'requestable')
  assert.equal(defaults.station.stock_display, 'availability')
  assert.deepEqual(defaults.notes, [])

  const open = map.mapSupplyStation({
    label: 'Shop',
    action_config: {
      supplyRequestStation: {
        allowAnonymous: true,
        allowContractors: 'true',
        allowAttachments: true,
        catalogMode: 'LOCATION_ONLY',
        inventoryVisibility: 'EXACT',
        allowUrgent: false,
        categoryIds: ['c1'],
        itemIds: ['i1', 'i2'],
        notifyUserIds: ['u2', 'u1'],
        primaryRecipientUserId: 'u1',
        workArea: 'Dryer'
      }
    }
  })

  assert.equal(open.accessMode, 'public_report', 'anonymous requests allowed: anyone')
  assert.equal(map.mapSupplyStation({ action_config: { requireEmployeeId: false } }).accessMode, 'public_report', 'no employee ID required: anyone')
  assert.equal(open.station.allow_contractors, true)
  assert.equal(open.station.allow_urgent, false)
  assert.equal(open.station.catalog_mode, 'in_stock')
  assert.equal(open.station.stock_display, 'exact')
  assert.equal(open.station.work_area, 'Dryer')
  assert.deepEqual(open.notifyUserIds, ['u1', 'u2'], 'the primary recipient first, once')
  assert.deepEqual([open.categoryIds, open.itemIds], [['c1'], ['i1', 'i2']])
  assert.match(open.notes[0], /photos/)
})

// ---- Labels & Printing (port slice 32e) ------------------------------------------------------------------------

test('label template codes: kept when free, cleaned of characters 2.0 refuses, -1X-<id> when taken', () => {
  const taken = new Set(['asset-4x2'])

  assert.deepEqual(map.labelTemplateCode('LOTO-TAG', 'a1b2c3d4-0000', taken), { code: 'LOTO-TAG', changed: false, taken: false })
  assert.deepEqual(map.labelTemplateCode('Supply Bin #3', 'x', taken), { code: 'Supply-Bin-3', changed: true, taken: false })
  assert.deepEqual(map.labelTemplateCode('ASSET-4X2', 'a1b2c3d4-0000', taken), { code: 'ASSET-4X2-1X-A1B2C3', changed: true, taken: true })
  assert.equal(map.labelTemplateCode('  ', 'x', taken).code, 'LABEL')
})

test('label versions: the newest published stays published, the newest draft a draft, the rest archived', () => {
  const statuses = map.labelVersionStatuses([
    { id: 'v1', version: 1, status: 'PUBLISHED' },
    { id: 'v2', version: 2, status: 'PUBLISHED' },
    { id: 'v3', version: 3, status: 'DRAFT' },
    { id: 'v4', version: 4, status: 'DRAFT' },
    { id: 'v5', version: 5, status: 'ARCHIVED' }
  ])

  assert.deepEqual(Object.fromEntries(statuses), { v1: 'archived', v2: 'published', v3: 'archived', v4: 'draft', v5: 'archived' })
})

test("a label version keeps 1.0's layout and its field rows become 2.0's fields", () => {
  const layout = { kind: 'ELEMENTS', elements: [{ id: 'e1', type: 'dynamicText', fieldKey: 'assetTag', x: 0.1, y: 0.1, width: 2, height: 0.4 }] }
  const mapped = map.mapLabelVersion({ version: 2, width_inches: 4, height_inches: 2, dpi: 300, layout_json: JSON.stringify(layout) }, [
    { field_key: 'assetTag', field_type: 'string', label: 'Asset tag', required: true, default_value: null },
    { field_key: 'assetTag', field_type: 'string' },
    { field_key: 'bad key!', field_type: 'string' }
  ])

  assert.equal(mapped.version.version, 2)
  assert.deepEqual([mapped.version.width_in, mapped.version.height_in, mapped.version.dpi], [4, 2, 300])
  assert.equal(mapped.version.layout.kind, 'ELEMENTS')
  assert.equal(mapped.version.layout.elements[0].fieldKey, 'assetTag')
  assert.deepEqual(mapped.version.fields, [{ key: 'assetTag', type: 'string', label: 'Asset tag', required: true, defaultValue: null }])
  assert.match(mapped.notes[0], /2 of its fields/)
  assert.match(map.mapLabelVersion({ version: 1, width_inches: 30, height_inches: 2 }, []).skip, /24 inches/)
  assert.match(map.mapLabelVersion({ version: 1, width_inches: 4, height_inches: 2, dpi: 50, layout_json: {} }, []).notes[0], /300/)
  assert.equal(map.mapLabelVersion({ version: 1, width_inches: 4, height_inches: 2, layout_json: { kind: 'HTML', html: '<b>x</b>' } }, []).version.layout.html, '<b>x</b>')
})

test('media profiles: sizes up to 24 inches, printable area inside the label, known orientations', () => {
  const { media } = map.mapPrintMedia({ name: 'B-427 2x1', manufacturer: 'Brady', printer_model: 'i4311', width_inches: 2, height_inches: 1, printable_width: 3, printable_height: 0.9, orientation: 'LANDSCAPE' })

  assert.deepEqual([media.width_in, media.height_in, media.printable_width_in, media.printable_height_in, media.orientation], [2, 1, null, 0.9, 'landscape'])
  assert.match(map.mapPrintMedia({ name: 'x', width_inches: 0, height_inches: 1 }).skip, /size/)
  assert.match(map.mapPrintMedia({ width_inches: 1, height_inches: 1 }).skip, /no name/)
})

test('bridges stay paired with their token hash, come across offline, and need pairing to finish first', () => {
  const hash = 'AB'.repeat(32)
  const paired = map.mapPrintBridge({ name: 'Shipping PC', device_id: 'DEVICE-SHIP-1', status: 'ONLINE', enabled: true, access_token_hash: hash })

  assert.equal(paired.bridge.access_token_hash, hash.toLowerCase())
  assert.equal(paired.bridge.status, 'OFFLINE', 'online once it reaches 2.0')
  assert.deepEqual(paired.notes, [])
  assert.equal(map.mapPrintBridge({ device_id: 'D', status: 'DISABLED', enabled: false, access_token_hash: hash }).bridge.status, 'DISABLED')
  assert.match(map.mapPrintBridge({ device_id: 'D', status: 'ONLINE', access_token_hash: 'bcrypt$x' }).notes[0], /pair it again/)
  assert.match(map.mapPrintBridge({ device_id: 'D', status: 'PAIRING' }).skip, /never finished pairing/)
})

test('printers: device id, DPI from the profile, offline until reported, settings 2.0 lacks noted', () => {
  const { printer, bluetooth, notes } = map.mapPrinter(
    { name: 'Brady i4311', windows_queue_name: 'BRADY-I4311', transport_type: 'WINDOWS_SPOOLER', dpi: 203, online: true, ready: true, is_default: true, battery_percent: 140, division_id: 'd' },
    { dpi: 300, darkness: 12, default_copies: 2 }
  )

  assert.equal(printer.device_identifier, 'BRADY-I4311')
  assert.equal(printer.dpi, 300)
  assert.equal(printer.is_default, true)
  assert.equal(printer.battery_percent, 100)
  assert.equal('online' in printer, false, 'its bridge reports it')
  assert.equal(bluetooth, false)
  assert.match(notes[0], /darkness, 2 copies by default/)
  assert.match(notes[1], /location/)
  assert.equal(map.mapPrinter({ name: 'M211', transport_type: 'BRADY_WEB_BLUETOOTH', bluetooth_saved_id: 'bt-1' }, null).bluetooth, true)
})

test("groups try the primary first, then 1.0's order; strategies other than failover are noted", () => {
  const order = map.printerGroupOrder([
    { id: 'm1', printer_id: 'p1', sort_order: 1 },
    { id: 'm2', printer_id: 'p2', sort_order: 0 },
    { id: 'm3', printer_id: 'p3', sort_order: 5, is_primary: true },
    { id: 'm4', printer_id: 'p2', sort_order: 9 }
  ])

  assert.deepEqual(order, ['p3', 'p2', 'p1'])
  assert.equal(map.printerGroupStrategyNote('PRIMARY_FAILOVER'), null)
  assert.match(map.printerGroupStrategyNote('ROUND_ROBIN'), /round robin/)
})

test("routing rules read 1.0's conditions and action", () => {
  const site = '11111111-1111-4111-8111-111111111111'
  const printer = '22222222-2222-4222-8222-222222222222'
  const rule = map.mapPrintRoutingRule({ name: 'Mill LOTO', priority: 5000, conditions_json: JSON.stringify({ locationId: site, module: 'loto' }), action_json: { printerId: printer } })

  assert.deepEqual(rule, { name: 'Mill LOTO', priority: 1000, enabled: true, siteId: site, departmentId: null, module: 'loto', recordType: null, printerId: printer, groupId: null })
})

test('supplies: types 2.0 has, critical at or below low, alert people listed once', () => {
  const mapped = map.mapPrintSupply({ name: 'Ribbon', supply_type: 'ribbon', estimated_remaining: -4, warning_threshold: 10, critical_threshold: 20, alert_user_ids: ['u1', 'u1', 'u2'] })

  assert.equal(mapped.supply.supply_type, 'RIBBON')
  assert.equal(mapped.supply.estimated_remaining, 0)
  assert.equal(mapped.supply.critical_threshold, 10)
  assert.deepEqual(mapped.alertUsers, ['u1', 'u2'])
  assert.match(mapped.notes[0], /critical level/)
  assert.equal(map.mapPrintSupply({ name: 'Wax', supply_type: 'WAX' }).supply.supply_type, 'OTHER')
})

test('print jobs: finished ones as they were, unfinished ones expired so 2.0 never prints them', () => {
  const done = map.mapPrintJob(
    { status: 'COMPLETED', copies: 3, orientation: 'landscape', artifact_type: 'PNG', artifact_storage_key: 'tenants/t/print-jobs/j.png', artifact_sha256: 'A'.repeat(64), module: 'equipment', created_at: '2026-03-01T10:00:00Z', completed_at: '2026-03-01T10:00:09Z' },
    { template: { name: 'Asset tag' }, version: { width_inches: 3, height_inches: 1, dpi: 203 } }
  )

  assert.equal(done.unfinished, null)
  assert.equal(done.job.status, 'COMPLETED')
  assert.equal(done.job.label_name, 'Asset tag')
  assert.deepEqual([done.job.width_in, done.job.height_in, done.job.dpi], [3, 1, 203], "the template version's size when 1.0 left it out")
  assert.equal(done.job.orientation, 'LANDSCAPE')
  assert.equal(done.job.artifact_sha256, 'a'.repeat(64))
  assert.equal(done.job.legacy_artifact_key, 'tenants/t/print-jobs/j.png')
  assert.equal(done.job.queued_at, '2026-03-01T10:00:00Z')
  assert.equal(done.job.expires_at, '2026-03-02T10:00:00.000Z')

  const stuck = map.mapPrintJob({ status: 'QUEUED', created_at: '2026-03-01T10:00:00Z' })

  assert.equal(stuck.job.status, 'EXPIRED')
  assert.equal(stuck.unfinished, 'QUEUED')
  assert.equal(stuck.job.error_code, 'NOT_FINISHED_IN_1X')
  assert.match(stuck.job.error_message, /was queued in Forge 1.0/)
  assert.equal(stuck.job.label_name, 'Label from Forge 1.0')
  assert.equal(map.mapPrintJob({ status: 'PRINT_RESULT_UNKNOWN', created_at: '2026-03-01T10:00:00Z' }).job.status, 'EXPIRED')
})

test('print job events and batches', () => {
  assert.deepEqual(map.mapPrintJobEvent({ event: 'job.completed', status: 'COMPLETED', source: 'Bridge', metadata_json: '{"ms":12}', created_at: 't' }), {
    event: 'job.completed',
    status: 'COMPLETED',
    message: null,
    source: 'bridge',
    metadata: { ms: 12 },
    created_at: 't'
  })
  assert.equal(map.mapPrintJobEvent({ event: 'x', source: 'api', metadata_json: { big: 'x'.repeat(20000) } }).metadata.truncated, true)
  assert.equal(map.mapPrintJobEvent({ event: 'x', source: 'api' }).source, 'system')
  assert.deepEqual(map.mapPrintBatch({ name: null, copies_per_item: 400, created_at: 'c', completed_at: 'd' }), { name: 'Batch from Forge 1.0', copies_per_item: 100, stop_on_fail: true, created_at: 'c', finished_at: 'd' })
})

test("autoEhsSignature reads 1.0's form setting; savedSignatureImage reads a person's saved signature", () => {
  const user = '019ffacf-684d-7531-9624-117246bbcf58'

  assert.deepEqual(map.autoEhsSignature(JSON.stringify({ autoEhsSignature: { userId: user, enabledAt: '2026-12-09T13:22:36.305Z', includeSupervisor: true } })), {
    userId: user,
    enabledAt: '2026-12-09T13:22:36.305Z',
    includeSupervisor: true
  })
  assert.equal(map.autoEhsSignature({ autoEhsSignature: { userId: 'nobody', enabledAt: 'x' } }), null)
  assert.equal(map.autoEhsSignature({ autoEhsSignature: { userId: user } }), null)
  assert.equal(map.autoEhsSignature({}), null)

  assert.deepEqual(map.savedSignatureImage({ signature_url: 'data:image/jpeg;base64,/9j/AA==' }), { image: 'data:image/jpeg;base64,/9j/AA==' })
  assert.deepEqual(map.savedSignatureImage({ signature_url: null, source_payload: { signatureUrl: 'data:image/png;base64,iVBO' } }), { image: 'data:image/png;base64,iVBO' })
  assert.match(map.savedSignatureImage({ signature_url: 'https://example.test/sig.png' }).reason, /isn't a PNG or JPEG image/)
  assert.match(map.savedSignatureImage({ signature_url: 'data:image/png;base64,' + 'A'.repeat(300000) }).reason, /larger than 2\.0 keeps/)
  assert.equal(map.savedSignatureImage({ signature_url: '' }), null)
})

// ---- calendar (port slice 31c) --------------------------------------------------------------------------------------

const TZ = 'America/Chicago'

test('calendar categories: colors, order, archived ones left out', () => {
  assert.deepEqual(map.calendarColor('#03C3EC'), { color: '#03c3ec', changed: false })
  assert.deepEqual(map.calendarColor('#abc'), { color: '#aabbcc', changed: false })
  assert.deepEqual(map.calendarColor('blue'), { color: '#696cff', changed: true })
  const mapped = map.mapCalendarCategory({ name: ' Meeting ', color: 'red', sort_order: 20000, created_at: '2025-01-01T00:00:00Z' })

  assert.deepEqual(mapped.category, { name: 'Meeting', color: '#696cff', sort_order: 10000, created_at: '2025-01-01T00:00:00.000Z', updated_at: '2025-01-01T00:00:00.000Z' })
  assert.match(mapped.notes[0], /isn't one 2.0 reads/)
  assert.equal(map.mapCalendarCategory({ name: 'Old', archived_at: '2025-01-01T00:00:00Z' }), null)
  assert.equal(map.mapCalendarCategory({ name: '  ' }), null)
})

test('calendar events: times, all day in the company time zone, repeats and cancelled ones', () => {
  const timed = map.mapCalendarEvent({ title: 'Toolbox talk', starts_at: '2026-03-02T15:00:00Z', ends_at: '2026-03-02T15:30:00Z', recurrence_rule: 'FREQ=WEEKLY', recurrence_until: '2026-04-01T04:59:59Z', recurrence_count: 500 }, TZ)

  assert.deepEqual(
    { ...timed.event, created_at: undefined },
    { title: 'Toolbox talk', description: null, starts_at: '2026-03-02T15:00:00.000Z', ends_at: '2026-03-02T15:30:00.000Z', all_day: false, repeat: 'weekly', repeat_until: '2026-03-31', repeat_count: 366, created_at: undefined, archived_at: null }
  )

  // 1.0 all day kept the typed times: 9:00 to 17:00 on March 3 becomes the whole local day.
  const allDay = map.mapCalendarEvent({ title: 'Audit', all_day: true, starts_at: '2026-03-03T15:00:00Z', ends_at: '2026-03-03T23:00:00Z' }, TZ).event

  assert.deepEqual([allDay.starts_at, allDay.ends_at], ['2026-03-03T06:00:00.000Z', '2026-03-04T06:00:00.000Z'])
  // Ending at local midnight after the last day doesn't add a day; across daylight saving the day is 23 hours.
  const two = map.mapCalendarEvent({ title: 'Shutdown', all_day: true, starts_at: '2026-03-07T06:00:00Z', ends_at: '2026-03-09T05:00:00Z' }, TZ).event

  assert.deepEqual([two.starts_at, two.ends_at], ['2026-03-07T06:00:00.000Z', '2026-03-09T05:00:00.000Z'])

  const odd = map.mapCalendarEvent({ title: '', starts_at: '2026-03-02T15:00:00Z', ends_at: '2026-03-01T15:00:00Z', recurrence_rule: 'FREQ=YEARLY', recurrence_until: '2026-01-01T00:00:00Z', status: 'CANCELLED', updated_at: '2026-03-05T00:00:00Z' }, TZ)

  assert.equal(odd.event.title, 'Event from Forge 1.0')
  assert.equal(odd.event.ends_at, odd.event.starts_at)
  assert.deepEqual([odd.event.repeat, odd.event.repeat_until, odd.event.repeat_count], ['none', null, null])
  assert.equal(odd.cancelled, true)
  assert.equal(odd.event.archived_at, '2026-03-05T00:00:00.000Z')
  assert.equal(odd.notes.length, 2)
  assert.equal(map.mapCalendarEvent({ title: 'x', recurrence_rule: 'FREQ=DAILY', starts_at: '2026-03-02T15:00:00Z', ends_at: '2026-03-02T16:00:00Z', recurrence_until: '2026-01-01T00:00:00Z' }, TZ).event.repeat_until, '2026-03-02', 'until before the start')
  assert.match(map.mapCalendarEvent({ title: 'x', starts_at: 'nope' }, TZ).error, /start time/)
  assert.match(map.mapCalendarEvent({ title: 'Long', starts_at: '2026-01-01T15:00:00Z', ends_at: '2027-06-01T15:00:00Z' }, TZ).notes[0], /366 days/)
})

test('calendar reminders: before each time, set times, sent, cancelled and late ones', () => {
  const now = new Date('2026-03-01T12:00:00Z')
  const weekly = { starts_at: '2026-02-23T15:00:00.000Z', ends_at: '2026-02-23T15:30:00.000Z', all_day: false, repeat: 'weekly', repeat_until: null, repeat_count: null, cancelled: false }
  const before = map.mapCalendarReminder({ remind_at: '2026-02-23T14:45:00Z', status: 'PENDING', channel: 'BOTH', title: 'Reminder: Toolbox talk' }, { event: weekly, timeZone: TZ, now, hasTask: false })

  assert.deepEqual(before.reminder, {
    title: null,
    channel: 'both',
    created_at: null,
    kind: 'before',
    offset_minutes: 15,
    next_at: '2026-03-02T14:45:00.000Z',
    occurrence_at: '2026-03-02T15:00:00.000Z',
    status: 'pending'
  })

  const sent = map.mapCalendarReminder({ remind_at: '2026-02-23T14:45:00Z', status: 'SENT', sent_at: '2026-02-23T14:46:00Z' }, { event: weekly, timeZone: TZ, now, hasTask: false })

  assert.deepEqual([sent.reminder.kind, sent.reminder.status, sent.reminder.sent_count, sent.reminder.last_sent_at], ['at', 'sent', 1, '2026-02-23T14:46:00.000Z'])
  assert.equal(map.mapCalendarReminder({ remind_at: '2026-04-01T00:00:00Z', status: 'PENDING', archived_at: '2026-02-01T00:00:00Z' }, { event: null, timeZone: TZ, now, hasTask: false }).reminder.status, 'cancelled')
  assert.equal(map.mapCalendarReminder({ remind_at: '2026-04-01T00:00:00Z', status: 'PENDING' }, { event: { ...weekly, cancelled: true }, timeZone: TZ, now, hasTask: false }).reminder.status, 'cancelled')

  // On a task 2.0 doesn't have, or on its own: at its time, with a title; late ones are cancelled, not sent.
  const task = map.mapCalendarReminder({ remind_at: '2026-04-01T13:00:00Z', status: 'PENDING', channel: 'TEXT' }, { event: null, timeZone: TZ, now, hasTask: true })

  assert.deepEqual([task.reminder.kind, task.reminder.title, task.reminder.channel, task.reminder.status], ['at', 'Task reminder from Forge 1.0', 'in_app', 'pending'])
  assert.match(task.notes[0], /channel/)
  const late = map.mapCalendarReminder({ remind_at: '2026-02-01T13:00:00Z', status: 'PENDING', title: 'x'.repeat(250) }, { event: null, timeZone: TZ, now, hasTask: false })

  assert.equal(late.reminder.status, 'cancelled')
  assert.equal(late.reminder.title.length, 200)

  // A one-off event that is over: nothing more to remind; after its start (negative minutes): at its time.
  const once = { ...weekly, repeat: 'none' }

  assert.equal(map.mapCalendarReminder({ remind_at: '2026-02-23T14:45:00Z', status: 'PENDING' }, { event: once, timeZone: TZ, now, hasTask: false }).reminder.status, 'cancelled')
  const after = map.mapCalendarReminder({ remind_at: '2026-03-10T16:00:00Z', status: 'PENDING' }, { event: { ...once, starts_at: '2026-03-10T15:00:00.000Z', ends_at: '2026-03-10T15:30:00.000Z' }, timeZone: TZ, now, hasTask: false })

  assert.deepEqual([after.reminder.kind, after.reminder.status], ['at', 'pending'])
  assert.match(map.mapCalendarReminder({ remind_at: 'nope' }, { event: null, timeZone: TZ, now, hasTask: false }).error, /no time/)
})

// ---------------------------------------------------------------------------
// Workers' comp (port slice 34)
// ---------------------------------------------------------------------------

const WC_CONTEXT = { today: '2026-03-01', personName: null, incidentDate: null, locationName: 'Main Mill' }
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

test("workers' comp cases: what was saved on the case wins over its import, except the stage", () => {
  const read = map.mapWcCase(
    {
      case_number: 'CLM-88',
      status: 'OPEN',
      severity: 'Lost Time',
      workflow_stage: 'INTAKE',
      reported_at: '2025-07-22T12:00:00+00:00',
      days_away: 5,
      claim_summary: { claimNumber: 'CLM-88', adjuster: 'Rae Fox', dateOfInjury: '2025-07-21', bodyParts: 'Left hand', notes: 'Saved note', carrierName: 'Acme Mutual', lostTimeStart: '2025-07-22' },
      source_payload: JSON.stringify({
        workerName: 'Pat  Lee',
        workflowStage: 'Return to work',
        locationText: 'Bagging line',
        notes: 'Imported note',
        oshaRecordable: 'true',
        oshaCaseOutcome: 'DAYS_AWAY',
        oshaIllnessCategory: '2',
        restrictedDays: '3',
        claim: { claimNumber: 'OLD-1', carrierName: 'Other', adjusters: [{ name: 'Old', phone: '555-0100' }] },
        intake: { incidentDate: '2025-07-19', bodyPart: 'Foot' },
        nextAction: { label: 'Call clinic', dueDate: '2025-08-01', owner: 'Dana', priority: 'URGENT' }
      }),
      created_at: '2025-07-22T12:00:00Z'
    },
    WC_CONTEXT
  )

  assert.deepEqual(read.notes, [])
  assert.deepEqual(
    [read.wcCase.employee_name, read.wcCase.injury_date, read.wcCase.reported_date, read.wcCase.status, read.wcCase.stage, read.wcCase.severity, read.wcCase.claim_number, read.wcCase.adjuster_name, read.wcCase.adjuster_phone, read.wcCase.body_parts],
    ['Pat Lee', '2025-07-21', '2025-07-22', 'active', 'return_to_work', 'lost_time', 'CLM-88', 'Rae Fox', '555-0100', 'Left hand']
  )
  assert.equal(read.wcCase.claim_notes, 'Saved note\nImported note\nPlace in Forge 1.0: Bagging line')
  assert.deepEqual([read.wcCase.next_action_label, read.wcCase.next_action_due, read.wcCase.next_action_priority], ['Call clinic (Dana)', '2025-08-01', 'high'])
  assert.deepEqual(read.carrier, { id: '', name: 'Acme Mutual', selfPay: false })
  assert.deepEqual(read.osha, { recordable: true, privacy: false, caseId: '', type: 'skin_disorder', outcome: 'days_away' })
  assert.deepEqual([read.lostTime, read.typedDays], [{ start: '2025-07-22', end: null }, { away: 5, restricted: 3 }])
})

test("workers' comp cases: closed, archived, and fields 2.0 can't take", () => {
  const base = { created_at: '2025-05-02T12:00:00Z', updated_at: '2025-06-02T12:00:00Z' }
  const closed = map.mapWcCase({ ...base, status: 'CLOSED', workflow_stage: 'TREATMENT', case_number: 'WC-2025-0004', claim_summary: { dateOfInjury: '2025-05-01', carrierName: 'Self-pay' } }, { ...WC_CONTEXT, personName: 'Sam Ortiz' })

  assert.deepEqual([closed.wcCase.status, closed.wcCase.stage, closed.wcCase.closed_at, closed.wcCase.claim_number, closed.sourceNumber], ['closed', 'closed', '2025-06-02T12:00:00.000Z', null, 'WC-2025-0004'], "2.0's own number isn't a claim number")
  assert.deepEqual(closed.carrier, { id: '', name: '', selfPay: true })
  assert.equal(map.mapWcCase({ ...base, status: 'OPEN', workflow_stage: 'Closed' }, WC_CONTEXT).wcCase.status, 'closed', 'a closed stage closes the case, as in 1.0')
  assert.equal(map.mapWcCase({ ...base, archived_at: '2025-07-01T00:00:00Z' }, WC_CONTEXT).wcCase.status, 'archived')

  const odd = map.mapWcCase({ ...base, severity: 'Severe', workflow_stage: 'Limbo', reported_at: '2025-04-01T12:00:00Z', claim_summary: { dateOfInjury: '2027-01-01' } }, { ...WC_CONTEXT, incidentDate: '2025-05-01' })

  assert.deepEqual([odd.wcCase.injury_date, odd.wcCase.reported_date, odd.wcCase.stage, odd.wcCase.severity, odd.wcCase.employee_name], ['2025-05-01', null, 'intake', null, 'Unknown employee'])
  assert.equal(odd.notes.length, 5)
  assert.match(odd.notes[0], /in the future; copied with its incident's date/)
})

test("workers' comp work status: 1.0's words, dates, and overlaps settled to one status a day", () => {
  const injury = '2025-07-21'
  const period = (id, status, start, end, created = '2025-08-01T00:00:00Z') => map.mapWcPeriod({ id, status, start_date: start, end_date: end, created_at: created }, injury).period

  assert.equal(period('a', 'LOST_TIME', '2025-07-22', null).work_status, 'off_work')
  assert.equal(period('a', 'Returned', '2025-07-22', null).work_status, 'full_duty')
  assert.match(map.mapWcPeriod({ status: 'No Change' }, injury).error, /isn't a work status/)
  assert.match(map.mapWcPeriod({ status: 'OFF_WORK', start_date: '2025-01-01', end_date: '2025-01-05' }, injury).error, /before the injury/)
  assert.equal(period('a', 'OFF_WORK', '2025-07-01', null).start_date, injury)

  const days = settled => settled.periods.map(item => `${item.sourceId}:${item.start_date}..${item.end_date || ''}`)

  // An open one ends when the next starts; a bounded one carries on after a shorter one inside it.
  assert.deepEqual(days(map.settleWcPeriods([period('b', 'RESTRICTED', '2025-08-01', null), period('a', 'OFF_WORK', '2025-07-22', null)])), ['a:2025-07-22..2025-07-31', 'b:2025-08-01..'])
  const inside = map.settleWcPeriods([period('a', 'RESTRICTED', '2025-07-22', '2025-08-31'), period('b', 'OFF_WORK', '2025-08-04', '2025-08-06')])

  assert.deepEqual(days(inside), ['a:2025-07-22..2025-08-03', 'b:2025-08-04..2025-08-06', 'a:2025-08-07..2025-08-31'])
  assert.deepEqual(inside.trimmed, ['a'])
  // Entered twice for the same days: the later entry holds.
  const twice = map.settleWcPeriods([period('a', 'OFF_WORK', '2025-07-22', '2025-07-25', '2025-08-01T00:00:00Z'), period('b', 'RESTRICTED', '2025-07-22', '2025-07-25', '2025-08-02T00:00:00Z')])

  assert.deepEqual([days(twice), twice.replaced, twice.trimmed], [['b:2025-07-22..2025-07-25'], ['a'], []])
  assert.deepEqual(days(map.settleWcPeriods([period('a', 'OFF_WORK', '2025-07-22', '2025-07-25'), period('b', 'RESTRICTED', '2025-07-26', null)])), ['a:2025-07-22..2025-07-25', 'b:2025-07-26..'])
})

test("workers' comp restrictions: 1.0's checklist, with what 2.0 has no field for in the description", () => {
  const { restriction, notes } = map.mapWcRestriction(
    {
      description: 'Light duty',
      start_date: '2025-08-01',
      end_date: '2025-07-01',
      status: 'ENDED',
      created_at: '2025-08-01T00:00:00Z',
      source_payload: {
        accommodations: { standWalk: '4-6', sit: 'all day', liftingLevel: 'light', upperExtremities: ['no-vibratory', 'no-vibratory', 'juggling'], pushPullLimitLbs: '25 lbs', lowerExtremities: ['no-ladders'], injurySides: ['left'], injuryParts: ['hand'], transitionalHours: '4', transitionalWeeks: '2', transitionalAbleRemaining: 'yes', notes: 'Recheck soon' }
      }
    },
    '2025-07-21'
  )

  assert.deepEqual(
    [restriction.status, restriction.end_date, restriction.stand_walk_hours, restriction.sit_hours, restriction.lifting_level, restriction.upper_extremity, restriction.push_pull_limit_lbs, restriction.lower_extremity, restriction.transitional_hours_per_day],
    ['lifted', '2025-08-01', '4-6', null, 'light', ['no-vibratory'], 25, ['no-ladders'], 4]
  )
  assert.equal(restriction.description, 'Light duty\nInjury: left, hand\nTransitional duty for 2 week(s)\nAble to work the remaining hours: yes\nRecheck soon')
  assert.equal(notes.length, 1)

  const loose = map.mapWcRestriction({ status: 'ACTIVE', created_at: '2025-08-02T00:00:00Z', source_payload: { liftingLevel: 'heavy', pushPullLimitLbs: 'as tolerated', transitionalNotApplicable: true, transitionalHours: '4' } }, '2025-07-21').restriction

  assert.deepEqual([loose.start_date, loose.lifting_level, loose.push_pull_limit_lbs, loose.transitional_hours_per_day], ['2025-08-02', 'heavy', null, null])
  assert.equal(loose.description, 'Push/pull limit: as tolerated\nTransitional duty: not applicable')
})

test("workers' comp visits and weekly notes; notes never repeat what a visit says", () => {
  const row = {
    appointment_date: null,
    provider: 'Dr. Yu',
    diagnosis: 'SECRET-DIAGNOSIS',
    notes: 'SECRET-NOTE',
    created_at: '2025-08-02T00:00:00Z',
    restricted_payload: { diagnosis: 'SECRET-DIAGNOSIS', followUp: 'SECRET-FOLLOWUP' },
    source_payload: { createdByUserId: 'u1', workStatus: { status: 'OFF_WORK', startDate: '2025-08-02' } }
  }
  const read = map.mapWcEncounter(row, { hasPeriod: false })

  assert.equal(read.encounter.notes, 'SECRET-NOTE\nWork status: off work from 2025-08-02\nfollowUp: SECRET-FOLLOWUP')
  assert.equal(map.mapWcEncounter(row, { hasPeriod: true }).encounter.notes, 'SECRET-NOTE\nfollowUp: SECRET-FOLLOWUP')
  assert.deepEqual([read.encounter.encounter_date, read.author], ['2025-08-02', 'u1'])
  assert.equal(read.notes.length, 1)
  assert.doesNotMatch(read.notes.join(' '), /SECRET/)

  const weeks = map.wcWeeklyNotes([
    { week_of: '2025-08-07', notes: 'On plan', created_at: '2025-08-07T00:00:00Z' },
    { week_of: '2025-08-04', notes: 'Saw clinic', created_at: '2025-08-08T00:00:00Z' },
    { week_of: '2025-08-14', notes: '  ', created_at: '2025-08-14T00:00:00Z' }
  ])

  assert.deepEqual(weeks.map(week => [week.week_of, week.notes, week.rows.length]), [['2025-08-07', 'On plan\nSaw clinic', 2]])
})

test("workers' comp forms: fields, the date signed, voiding and emails", () => {
  const signed = map.mapWcForm(
    {
      form_key: 'HIPAA_AUTHORIZATION',
      status: 'VOID',
      form_data: { patientName: 'Pat Lee', dateOfBirth: '1988-02-03', providerName: 'Mill Clinic', initials: { releaseRecords: 'PL', postalOrFax: '' }, signerName: 'Chris Lee', signerRelationship: 'Spouse', signedDate: '2025-07-22' },
      signature_data_url: PIXEL,
      signer_name: 'Chris Lee',
      signer_relationship: 'Spouse',
      signed_at: '2025-07-23T15:00:00Z',
      created_at: '2025-07-23T15:00:00Z',
      voided_at: '2025-07-24T15:00:00Z',
      void_reason: 'x',
      email_log: [{ at: '2025-07-23T16:00:00Z', byUserId: 'u1', to: [{ email: 'a@b.test', accepted: true }, { email: 'c@d.test', accepted: false }] }]
    },
    'America/Chicago'
  )

  assert.deepEqual(signed.form.field_data, { patient_name: 'Pat Lee', date_of_birth: '1988-02-03', provider_name: 'Mill Clinic', initial_release_records: 'PL' })
  assert.deepEqual([signed.form.signer_name, signed.form.signer_relationship, signed.form.signed_at], ['Chris Lee', 'Spouse', '2025-07-22T17:00:00.000Z'], 'noon in Chicago on the date the form shows')
  assert.deepEqual(signed.voided, { at: '2025-07-24T15:00:00.000Z', reason: 'Voided in Forge 1.0.' })
  assert.deepEqual(signed.emails, [{ at: '2025-07-23T16:00:00.000Z', by: 'u1', recipients: [{ to: 'a@b.test', ok: true }, { to: 'c@d.test', ok: false }] }])
  assert.match(map.mapWcForm({ form_key: 'OTHER' }, 'UTC').error, /no form/)
  assert.match(map.mapWcForm({ form_key: 'INJURY_GUIDELINES_ACK', signature_data_url: 'nope' }, 'UTC').error, /signature/)
  assert.deepEqual([...map.wcCaseCounters(['WC-2025-0004', 'wc-2025-9', 'WC-2025-0011', 'CLM-88'])], [[2025, 11]])
  assert.deepEqual(map.mapWcCarrier({ name: 'Acme Mutual', status: 'ACTIVE', contact: { phone: '555-0101', adjuster: 'Rae Fox' }, source_payload: { name: 'Acme Mutual' }, created_at: '2025-01-01T00:00:00Z' }), {
    name: 'Acme Mutual',
    policy_number: null,
    contact_name: 'Rae Fox',
    phone: '555-0101',
    email: null,
    claims_address: null,
    is_active: true,
    created_at: '2025-01-01T00:00:00.000Z'
  })
})

test('inspection templates: 1.0 template rows are recognized and their checklists read in any of 1.0 shapes', () => {
  assert.equal(map.isInspectionTemplate({ source_collection: 'inspectionTemplates', status: 'ACTIVE', source_payload: {} }), true)
  assert.equal(map.isInspectionTemplate({ status: 'TEMPLATE', source_payload: {} }), true)
  assert.equal(map.isInspectionTemplate({ status: 'COMPLETED', source_payload: JSON.stringify(JSON.stringify({ isTemplate: 'true' })) }), true)
  assert.equal(map.isInspectionTemplate({ status: 'COMPLETED', source_payload: { items: [] } }), false)

  const nested = map.inspectionChecklist({
    sections: [
      { title: 'Equipment', questions: [{ id: 'guards', question: 'Guards in place?' }, { prompt: 'Lockout tags hung?', required: false }] },
      { name: 'Housekeeping', items: ['Floors clear', { text: 'Floors clear' }] }
    ]
  })
  assert.deepEqual(
    nested.map(item => [item.item_key, item.section_key, item.section_label, item.prompt, item.is_required]),
    [
      ['guards', 'equipment', 'Equipment', 'Guards in place?', true],
      ['q_lockout_tags_hung_2', 'equipment', 'Equipment', 'Lockout tags hung?', false],
      ['q_floors_clear_3', 'housekeeping', 'Housekeeping', 'Floors clear', true],
      ['q_floors_clear_4', 'housekeeping', 'Housekeeping', 'Floors clear', true]
    ]
  )
  assert.equal(map.inspectionChecklist({ templateJson: JSON.stringify({ checks: [{ label: 'Exit lit' }] }) })[0].prompt, 'Exit lit')
  const dupes = map.inspectionChecklist({ items: [{ id: 'a', label: 'One' }, { id: 'a', label: 'Two' }] })
  assert.deepEqual(dupes.map(item => item.item_key), ['a', 'a_2'])

  const template = map.mapInspectionTemplate('  Weekly   area ', { items: [{ id: 'exit', label: 'Exits clear', section: 'Egress' }] }, true)
  assert.deepEqual(template.template, { name: 'Weekly area', description: null, inspection_type: 'general', version: 1, is_active: true, settings: { source: 'forge_1x' } })
  assert.deepEqual(template.items[0], { item_key: 'exit', section_key: 'egress', section_label: 'Egress', prompt: 'Exits clear', is_required: true, sort_order: 10, response_type: 'yes_no_na', finding_on: ['no'], guidance: null })
  assert.equal(map.mapInspectionTemplate('', { items: [{ label: 'x' }] }, true).error, 'it has no name')
  assert.equal(map.mapInspectionTemplate('Empty', { items: [] }, true).error, 'it has no questions')
})

test('inspections: answers, findings for each "no", status, result, dates and signatures', () => {
  const row = {
    id: 'i1',
    title: '26-11-03 Mill, Packaging',
    status: 'COMPLETED',
    completed_at: '2026-11-03T21:02:00Z',
    created_at: '2026-11-03T14:00:00Z',
    updated_at: '2026-11-03T21:02:00Z',
    source_payload: {
      title: '26-11-03 Mill, Packaging',
      inspectionDate: '2026-11-03',
      templateName: 'Packaging weekly',
      performerPersonnelId: 'p1',
      performerName: 'A. Lee',
      responsiblePersonnelId: 'p2',
      responsibleName: 'J. Doe',
      signature: 'typed:A. Lee',
      inspectionFrequency: 'WEEKLY',
      targetType: 'equipment',
      targetId: 'e1',
      qrLinkId: 'q1',
      assetOutOfService: true,
      outOfServiceReason: 'Failed inspection: Guards',
      closeoutToken: 'secret-token',
      items: [
        { id: 'guards', label: 'Guards in place', section: 'Equipment', answer: 'NO', notes: 'Guard missing', photos: [{ dataUrl: 'data:image/png;base64,AA==' }], correctiveActionId: 'ca1', closeoutToken: 'secret-token' },
        { id: 'exits', label: 'Exits clear', answer: 'YES' },
        { id: 'lights', label: 'Lights', answer: 'NA' },
        { id: 'odd', label: 'Odd one', answer: 'Mostly' }
      ]
    }
  }
  const mapped = map.mapInspection(row, 'America/Chicago')

  assert.equal(mapped.status, 'closed')
  assert.equal(mapped.year, 2026)
  assert.deepEqual(
    { ...mapped.inspection },
    {
      inspection_date: '2026-11-03',
      template_name_snapshot: 'Packaging weekly',
      result: 'fail',
      started_at: '2026-11-03T14:00:00.000Z',
      completed_at: '2026-11-03T21:02:00.000Z',
      submitted_at: '2026-11-03T21:02:00.000Z',
      closed_at: '2026-11-03T21:02:00.000Z',
      inspection_frequency: 'weekly',
      notes: 'Took the asset out of service in 1.0: Failed inspection: Guards',
      created_at: '2026-11-03T14:00:00.000Z',
      updated_at: '2026-11-03T21:02:00.000Z'
    }
  )
  assert.deepEqual(mapped.items.map(item => [item.item_key, item.section_label, item.value, item.notes]), [
    ['guards', 'Equipment', 'no', 'Guard missing'],
    ['exits', 'General', 'yes', null],
    ['lights', 'General', 'na', null],
    ['odd', 'General', null, 'Answered in 1.0: Mostly']
  ])
  assert.equal(mapped.items[0].photos.length, 1)
  assert.deepEqual(mapped.findings, [{ itemKey: 'guards', title: 'Guards in place', description: 'Guard missing', correctiveActionId: 'ca1' }])
  assert.deepEqual(mapped.people, { performer: 'p1', responsible: 'p2', signer: 'A. Lee' })
  assert.equal(mapped.signature, null, 'a typed signature is a name, not an image')
  assert.deepEqual(mapped.custom, { signed_by_name: 'A. Lee', responsible_name: 'J. Doe', performed_by_name: 'A. Lee', asset_out_of_service: true })
  assert.deepEqual(mapped.target, { type: 'EQUIPMENT', id: 'e1', qrLinkId: 'q1' })
  assert.match(mapped.notes.join('\n'), /"Odd one" was answered "Mostly"/)
  assert.doesNotMatch(JSON.stringify(mapped), /secret-token/, 'close-out tokens never come across')

  // In progress: no result or completion; a drawn signature is kept as an image.
  const open = map.mapInspection({ ...row, status: 'IN_PROGRESS', completed_at: null, source_payload: { ...row.source_payload, signature: 'data:image/png;base64,AA==', items: [{ id: 'a', label: 'A' }] } }, 'America/Chicago')
  assert.equal(open.status, 'in_progress')
  assert.equal(open.inspection.result, null)
  assert.equal(open.inspection.completed_at, null)
  assert.equal(open.signature, 'data:image/png;base64,AA==')
  assert.deepEqual(open.findings, [])

  // All good: pass. Approved in 1.0 stays approved.
  const passed = map.mapInspection({ ...row, status: 'APPROVED', source_payload: { items: [{ id: 'a', label: 'A', answer: 'YES' }] } }, 'America/Chicago')
  assert.equal(passed.status, 'approved')
  assert.equal(passed.inspection.result, 'pass')
  assert.equal(passed.inspection.closed_at, null)

  // Firebase-imported: a JSON string with wrapped timestamps, lower-case status, no checklist. The date is the day it
  // was completed in the company's zone.
  const imported = map.mapInspection(
    { id: 'f1', status: 'completed', completed_at: null, created_at: '2025-03-04T03:00:00Z', updated_at: '2025-03-04T03:00:00Z', source_payload: JSON.stringify({ title: 'Old one', completedAt: { type: 'timestamp', value: '2025-03-04T03:30:00Z' } }) },
    'America/Chicago'
  )
  assert.equal(imported.status, 'closed')
  assert.equal(imported.inspection.inspection_date, '2025-03-03')
  assert.equal(imported.inspection.completed_at, '2025-03-04T03:30:00.000Z')
  assert.match(imported.notes.join('\n'), /kept no checklist/)

  // Unknown status, deleted, and fleet inspections.
  assert.match(map.mapInspection({ ...row, status: 'WEIRD', completed_at: null }, 'UTC').notes.join('\n'), /"WEIRD" isn't one 2\.0 has/)
  assert.equal(map.mapInspection({ ...row, archived_at: '2026-11-04T00:00:00Z' }, 'UTC').skip, 'deleted in 1.0')
  assert.equal(map.mapInspection({ ...row, status: 'DELETED' }, 'UTC').skip, 'deleted in 1.0')
  assert.match(map.mapInspection({ ...row, status: 'OPEN', source_payload: { parentEntityType: 'FLEET_ASSET' } }, 'UTC').skip, /fleet/)
  assert.equal(map.inspectionAnswer('n/a'), 'na')
  assert.equal(map.firestoreValue({ type: 'timestamp', value: 'x' }), 'x')
})

test('observations: types, categories, risk bands, statuses and the risk register rows', () => {
  assert.equal(map.observationType1x('Good catch'), 'GOOD_CATCH')
  assert.equal(map.observationType1x('unsafe'), 'UNSAFE_BEHAVIOR')
  assert.equal(map.observationType1x('Unsafe condition'), 'UNSAFE_CONDITION')
  assert.equal(map.observationType1x('Weird'), '')
  assert.deepEqual(['SAFE_BEHAVIOR', 'GOOD_CATCH', 'NEAR_MISS', 'HAZARD', 'ENVIRONMENTAL'].map(type => map.OBSERVATION_TYPE_2X[type]), ['SAFE', 'SAFE', 'NEAR_MISS', 'UNSAFE', 'UNSAFE'])
  assert.deepEqual(map.observationCategory('PPE', 'UNSAFE_BEHAVIOR'), { key: 'ppe', kept: null })
  assert.deepEqual(map.observationCategory('Ergonomics', 'UNSAFE_BEHAVIOR'), { key: 'unsafe_act', kept: 'Ergonomics' })
  assert.deepEqual(map.observationCategory('', 'GOOD_CATCH'), { key: 'positive_recognition', kept: null })
  assert.deepEqual(['low', 'Medium', 'moderate', 'high', 'severe', 'none'].map(map.observationRiskBand), ['low', 'moderate', 'moderate', 'high', 'critical', null])
  assert.deepEqual(['ACTIVE', 'In progress', 'resolved', 'ARCHIVED', 'odd'].map(map.observationStatus1x), ['OPEN', 'IN_PROGRESS', 'CLOSED', 'ARCHIVED', 'OPEN'])
  assert.equal(map.isRiskRegisterRow({}, { title: 'Silo entry', status: 'OPEN', ownerName: 'Pat', details: {} }), true)
  assert.equal(map.isRiskRegisterRow({}, { observationType: 'HAZARD', details: {} }), false)
  assert.equal(map.isRiskRegisterRow({ observation_type: 'HAZARD' }, {}), false)
  assert.equal(map.isRiskRegisterRow({}, { description: 'Spill', category: 'Chemical' }), false)
})

test('observations: a closed one with its follow-up, people, photos and an anonymous report', () => {
  const closed = map.mapObservation(
    {
      id: 'o1',
      title: 'Unsafe behavior · Lifting: Twisting while lifting',
      status: 'CLOSED',
      observer_personnel_id: 'p1',
      created_at: '2025-07-01T15:00:00Z',
      updated_at: '2025-07-03T15:00:00Z',
      source_payload: {
        observationType: 'UNSAFE_BEHAVIOR',
        category: 'Lifting',
        description: 'Twisting while lifting\nbags at the dock',
        riskLevel: 'high',
        observedAt: '2025-07-01T09:30',
        area: 'Dock 2',
        immediateActions: 'Stopped the job',
        reportedBy: 'Dana Ray',
        createdByUserId: 'u1',
        assignedToPersonnelId: 'p2',
        assignedToName: 'Sam Ortiz',
        peopleObserved: [{ name: 'Jo Who', personnelId: null }, { name: 'Kim Diaz', atFault: false }],
        photos: [{ dataUrl: 'data:image/png;base64,AAAA' }],
        followUp: { rootCause: 'Procedure not followed', correctiveAction: 'Retrained', employeeCoached: 'yes', completedByName: 'Sam Ortiz', completedDate: '2025-07-03', completedAt: '2025-07-03T14:00:00Z', completedVia: 'link', afterPhotos: [{ dataUrl: 'x' }], signatureDataUrl: 'data:image/png;base64,BBBB' },
        followUpTokens: [{ hash: 'SECRETHASH' }]
      }
    },
    'America/Chicago'
  )

  assert.equal(closed.observation.status, 'closed')
  assert.equal(closed.observation.observation_type, 'UNSAFE')
  assert.equal(closed.observation.category_key, 'unsafe_act')
  assert.equal(closed.observation.initial_risk_band_key, 'high')
  assert.equal(closed.observation.occurred_at, '2025-07-01T14:30:00.000Z', "a time without a zone is the company's")
  assert.equal(closed.observation.closed_at, '2025-07-03T14:00:00.000Z')
  assert.equal(closed.observation.description, 'Twisting while lifting\nbags at the dock')
  assert.equal(closed.observation.closure_summary, 'Root cause: Procedure not followed\nCorrective action: Retrained\nEmployee coached: Yes\nCompleted by: Sam Ortiz\nCompleted: 2025-07-03')
  assert.equal(closed.observation.reporting_mode, 'named')
  assert.deepEqual([closed.reporterUserId, closed.reporterPersonnelId, closed.assigneePersonnelId], ['u1', 'p1', 'p2'])
  assert.deepEqual(closed.custom, { source: 'forge_1x', type_in_1x: 'UNSAFE_BEHAVIOR', category_in_1x: 'Lifting', reported_by_name: 'Dana Ray', assigned_to_name: 'Sam Ortiz', people_observed: [{ name: 'Jo Who', at_fault: true }, { name: 'Kim Diaz', at_fault: false }], follow_up_by: 'Sam Ortiz', follow_up_via: 'link' })
  assert.equal(closed.photos.length, 1)
  assert.equal(closed.afterPhotos.length, 1)
  assert.match(closed.signature, /^data:image\/png/)
  assert.equal(closed.year, 2025)

  const snapshot = JSON.stringify(map.observationSnapshot({ id: 'o1', source_payload: { photos: [{ dataUrl: 'data:image/png;base64,AAAA' }], followUp: { signatureDataUrl: 'data:image/png;base64,BBBB', afterPhotos: [{ dataUrl: 'x' }], notes: 'kept' }, followUpTokens: [{ hash: 'SECRETHASH' }] } }))

  assert.doesNotMatch(snapshot, /SECRETHASH|base64/)
  assert.match(snapshot, /kept/)

  const anonymous = map.mapObservation({ id: 'o2', status: 'OPEN', created_at: '2025-08-01T15:00:00Z', updated_at: '2025-08-01T15:00:00Z', source_payload: JSON.stringify({ observationType: 'Good catch', description: 'Caught a frayed sling', anonymous: true, reportedBy: 'Hidden Name', createdByUserId: 'u9' }) }, 'America/Chicago')

  assert.equal(anonymous.observation.status, 'submitted')
  assert.equal(anonymous.observation.observation_type, 'SAFE')
  assert.equal(anonymous.observation.reporting_mode, 'anonymous')
  assert.equal(anonymous.observation.title, 'Caught a frayed sling')
  assert.equal(anonymous.observation.closure_summary, null)
  assert.equal(anonymous.custom.reported_by_name, undefined, "an anonymous report doesn't name its reporter")

  assert.equal(map.mapObservation({ id: 'o3', status: 'IN_PROGRESS', created_at: '2025-08-01T15:00:00Z', source_payload: { observationType: 'Odd', riskLevel: 'scary' } }, 'UTC').observation.status, 'action_required')
  assert.deepEqual(map.mapObservation({ id: 'o3', status: 'IN_PROGRESS', created_at: '2025-08-01T15:00:00Z', source_payload: { observationType: 'Odd', riskLevel: 'scary' } }, 'UTC').notes, [`1.0's type "Odd" isn't one 2.0 has; it is copied as unsafe.`, `1.0's risk level "scary" isn't one 2.0 has; it is copied without one.`])
  const archived = map.mapObservation({ id: 'o4', status: 'ARCHIVED', created_at: '2025-08-01T15:00:00Z', updated_at: '2025-08-09T15:00:00Z', source_payload: { observationType: 'HAZARD', description: 'x' } }, 'UTC')

  assert.deepEqual([archived.observation.status, archived.observation.archived_at, archived.observation.closure_summary], ['closed', '2025-08-09T15:00:00.000Z', 'Closed in Forge 1.0.'])
  assert.deepEqual(map.mapObservation({ id: 'o5', archived_at: '2025-08-01T00:00:00Z', source_payload: {} }, 'UTC'), { skip: 'deleted in 1.0' })
})

test('risk register rows become risks', () => {
  const open = map.mapRisk({ id: 'r1', title: 'Silo entry', status: 'OPEN', created_at: '2024-03-01T12:00:00Z', updated_at: '2024-03-02T12:00:00Z', source_payload: { title: 'Silo entry', status: 'OPEN', ownerName: 'Pat  Lee', details: {} } })

  assert.deepEqual(open.risk, { title: 'Silo entry', description: 'Silo entry', status: 'active', source_type: 'forge_1x', source_reference: 'Risk register in Forge 1.0', closed_at: null, closure_summary: null, created_at: '2024-03-01T12:00:00.000Z', updated_at: '2024-03-02T12:00:00.000Z' })
  assert.equal(open.ownerName, 'Pat Lee')
  assert.equal(open.year, 2024)
  const closed = map.mapRisk({ id: 'r2', title: 'Dust', status: 'CLOSED', created_at: '2024-03-01T12:00:00Z', updated_at: '2024-05-01T12:00:00Z', source_payload: { details: { control: 'Vacuum' } } })

  assert.deepEqual([closed.risk.status, closed.risk.closed_at, closed.risk.description], ['closed', '2024-05-01T12:00:00.000Z', 'control: Vacuum'])
  assert.deepEqual(map.mapRisk({ id: 'r3', archived_at: '2024-01-01', source_payload: {} }), { skip: 'deleted in 1.0' })
})

test('JSAs: lists, sign-offs, and a draft for review whatever 1.0 said', () => {
  assert.deepEqual(map.jsaList(['Lock out', { label: 'Open the cover' }, { text: '' }, '  ']), ['Lock out', 'Open the cover'])
  assert.deepEqual(map.jsaList('Gloves\nGlasses; Hard hat'), ['Gloves', 'Glasses', 'Hard hat'])
  assert.deepEqual(map.jsaList(null), [])

  const signs = map.jsaSignOffs([
    { personnelId: 'p1', name: 'Pat Lee', signature: 'data:image/png;base64,AAAA', acknowledgedAt: '2025-06-01T13:00:00Z' },
    { personnelId: null, signature: 'typed:Sam Ortiz', acknowledgedAt: { type: 'timestamp', value: '2025-06-01T13:05:00Z' } },
    { name: 'Jo', signature: '' },
    {}
  ])

  assert.deepEqual(signs.map(sign => [sign.name, sign.personnelId, sign.at, sign.signedBy, Boolean(sign.drawing)]), [
    ['Pat Lee', 'p1', '2025-06-01T13:00:00.000Z', 'drawn', true],
    ['Sam Ortiz', null, '2025-06-01T13:05:00.000Z', 'typed', false],
    ['Jo', null, null, 'confirmed', false]
  ])

  const jsa = map.mapJsa({
    id: 'j1',
    title: 'Change the auger',
    status: 'ACKNOWLEDGED',
    job_title: null,
    created_at: '2025-05-01T12:00:00Z',
    updated_at: '2025-06-01T13:05:00Z',
    source_payload: {
      title: 'Change the auger',
      task: 'Replace the auger flighting',
      location: 'Bin 4',
      steps: ['Lock out', 'Remove the cover'],
      hazards: ['Pinch points', 'Falling parts'],
      controls: ['LOTO', 'Gloves'],
      ppe: 'Gloves\nGlasses',
      acknowledgments: [{ personnelId: 'p1', name: 'Pat Lee', signature: 'data:image/png;base64,AAAA', acknowledgedAt: '2025-06-01T13:00:00Z' }]
    }
  })

  assert.equal(jsa.jsa.status, 'draft')
  assert.deepEqual([jsa.jsa.title, jsa.jsa.task_name, jsa.jsa.description, jsa.jsa.work_area, jsa.jsa.archived_at], ['Change the auger', 'Replace the auger flighting', 'Replace the auger flighting', 'Bin 4', null])
  assert.deepEqual(jsa.steps.map(step => [step.step_number, step.title]), [[1, 'Lock out'], [2, 'Remove the cover'], [3, map.JSA_UNASSIGNED_STEP]])
  assert.deepEqual(jsa.hazards.map(hazard => hazard.hazard_description), ['Pinch points', 'Falling parts'])
  assert.deepEqual(jsa.controls.map(control => [control.title, Boolean(control.description)]), [['LOTO', true], ['Gloves', true]])
  assert.deepEqual(jsa.ppe.map(item => [item.label, item.required]), [['Gloves', true], ['Glasses', true]])
  assert.deepEqual(jsa.custom, { source: 'forge_1x', status_in_1x: 'ACKNOWLEDGED', location_in_1x: 'Bin 4', crew_sign_offs_1x: [{ name: 'Pat Lee', at: '2025-06-01T13:00:00.000Z', signed: 'drawn' }] })
  assert.match(jsa.notes.join('\n'), /didn't say which hazard each of its 2 control/)
  assert.equal(jsa.year, 2025)

  const one = map.mapJsa({ id: 'j2', status: 'ARCHIVED', created_at: '2024-01-01T00:00:00Z', updated_at: '2024-02-01T00:00:00Z', source_payload: JSON.stringify({ title: 'Grease', hazards: ['Hot surface'], controls: ['Let it cool'] }) })

  assert.equal(one.jsa.archived_at, '2024-02-01T00:00:00.000Z')
  assert.deepEqual(one.steps.map(step => step.title), [map.JSA_UNASSIGNED_STEP])
  assert.equal(one.controls[0].description, null, 'with one hazard, its controls are its own')
  assert.deepEqual(one.notes, [])
  const bare = map.mapJsa({ id: 'j3', title: 'Empty', created_at: '2024-01-01T00:00:00Z', source_payload: { controls: ['Gloves'] } })

  assert.deepEqual(bare.hazards.map(hazard => hazard.hazard_description), ['Hazards not listed in Forge 1.0 (1.0 listed only controls)'])
  assert.deepEqual(bare.notes, ['1.0 kept no steps or hazards for it; it is copied as a draft to fill in.'])
  assert.equal(bare.controls[0].description, null)
  assert.deepEqual(map.mapJsa({ id: 'j4', archived_at: '2024-01-01', source_payload: {} }), { skip: 'deleted in 1.0' })

  const snapshot = JSON.stringify(map.jsaSnapshot({ id: 'j1', source_payload: { acknowledgments: [{ name: 'Pat', signature: 'data:image/png;base64,AAAA' }, { signature: 'typed:Sam' }], acknowledgment: { signature: 'data:image/png;base64,AAAA' } } }))

  assert.doesNotMatch(snapshot, /base64/)
  assert.match(snapshot, /typed:Sam/)
})

test('DVIR stickers and sanitation labels: the sha256 of a live token, and never the token', () => {
  const token = 'Ab3_x-9QzLm2Pq7Rs1Tu4Vw6Xy8Za0Bc'
  const hash = require('crypto').createHash('sha256').update(token).digest('hex')

  assert.deepEqual(map.dvirStickerHash({ dvir_public_token_hash: hash.toUpperCase() }), { hash })
  assert.deepEqual(map.dvirStickerHash({ dvir_public_token_hash: null }), { hash: null })
  assert.deepEqual(map.dvirStickerHash({ dvir_public_token_hash: hash, archived_at: '2025-01-01' }), { hash: null }, '1.0 refuses the sticker of a deleted vehicle')
  assert.match(map.dvirStickerHash({ dvir_public_token_hash: 'nope' }).problem, /sha256/)

  assert.deepEqual(map.sanitationLabelHash({ qr_token: token }), { hash })
  assert.deepEqual(map.sanitationLabelHash({}), { hash: null })
  assert.deepEqual(map.sanitationLabelHash({ qr_token: token, archived_at: '2025-01-01' }), { hash: null })
  assert.match(map.sanitationLabelHash({ qr_token: 'DOCK-1' }).problem, /isn't one 1\.0 made/)
  assert.deepEqual(map.sanitationLabelSnapshot({ id: 'a', qr_token: token, name: 'Dock' }), { id: 'a', name: 'Dock' })
})

test('fleet vehicles: status, type, insurance from the payload, what 2.0 has no field for in the notes', () => {
  assert.equal(map.vehicleStatus({ status: 'ACTIVE' }), 'active')
  assert.equal(map.vehicleStatus({ status: 'ACTIVE', out_of_service: true }), 'out_of_service')
  assert.equal(map.vehicleStatus({ status: 'SOLD' }), 'sold')
  assert.equal(map.vehicleStatus({ status: 'something' }), 'active')
  assert.equal(map.vehicleStatus({ status: 'ARCHIVED' }), null)
  assert.equal(map.vehicleStatus({ status: 'ACTIVE', archived_at: '2025-01-01' }), null)

  const truck = map.mapVehicle({
    id: 'v1',
    asset_number: ' T-4 ',
    asset_type: 'DUMP_TRUCK',
    year: 2019,
    make: 'Mack',
    vin: '1m2 ax04c7km012345',
    license_plate: 'ABC123',
    license_state: 'tx',
    renewal_date: '2026-03-31',
    registration_renewal_month: 3,
    location_name: 'North yard',
    assigned_driver_personnel_id: null,
    assigned_driver_name: 'Lee  Gone',
    insured: true,
    insurance_status: null,
    county_assessed: '$12,000',
    commute_use_status: 'OCCASIONAL',
    form_2290_status: 'FILED',
    irp_status: 'weird',
    not_on_vehicle_fringe_ss: true,
    out_of_service: true,
    out_of_service_reason: 'Brakes',
    dot_regulated: true,
    mileage: 120500,
    mileage_updated_at: '2025-06-01T12:00:00Z',
    engine_hours: null,
    status: 'ACTIVE',
    notes: 'Spare key in office',
    created_at: '2024-01-02T00:00:00Z',
    updated_at: '2025-06-01T12:00:00Z',
    source_payload: {
      insuranceCompany: 'Acme Mutual', insurancePolicyNumber: 'P-1', insuranceExpirationDate: '2026-01-01T00:00:00Z',
      outOfServiceAt: '2025-05-30T15:00:00Z', outOfServiceByName: 'Sam Ortiz', dvirPublicToken: 'SECRETDVIR'
    }
  })

  assert.deepEqual(
    [truck.vehicle.unit_number, truck.vehicle.vehicle_type, truck.vehicle.vin, truck.vehicle.license_state, truck.vehicle.status, truck.vehicle.out_of_service_reason, truck.vehicle.dot_regulated],
    ['T-4', 'dump_truck', '1M2AX04C7KM012345', 'TX', 'out_of_service', 'Brakes', true]
  )
  assert.deepEqual(
    [truck.vehicle.insurance_status, truck.vehicle.insurance_company, truck.vehicle.insurance_policy_number, truck.vehicle.insurance_expires_on, truck.vehicle.county_assessment_notes, truck.vehicle.commute_use_status, truck.vehicle.form_2290_status, truck.vehicle.irp_status],
    ['insured', 'Acme Mutual', 'P-1', '2026-01-01', 'Assessed: $12,000', 'occasional', 'filed', 'unknown']
  )
  assert.equal(truck.vehicle.notes, 'Spare key in office\n\nFrom Forge 1.0:\nLocation: North yard\nDriver: Lee Gone\nNot on the vehicle fringe social security list')
  assert.match(truck.notes.join('\n'), /IRP status "weird" isn't one 2\.0 has/)
  assert.deepEqual(truck.statusEvents, [{ from_status: null, to_status: 'out_of_service', reason: 'Brakes', actor_name: 'Sam Ortiz', changed_at: '2025-05-30T15:00:00.000Z' }])
  assert.deepEqual(truck.mileage, { value: 120500, at: '2025-06-01T12:00:00.000Z' })
  assert.equal(truck.engineHours, null)
  assert.equal(truck.vehicle.source_system, 'forge_1x')
  assert.doesNotMatch(JSON.stringify(truck.vehicle), /SECRETDVIR/)

  const odd = map.mapVehicle({ id: 'v2', asset_type: 'GOLF_CART', year: 1850, license_state: 'Texas', status: 'ACTIVE', source_payload: { returnedToServiceAt: '2025-02-01T10:00:00Z', returnedToServiceByName: 'Pat Lee' } })

  assert.deepEqual([odd.vehicle.vehicle_type, odd.vehicle.custom_type_label, odd.vehicle.year, odd.vehicle.license_state], ['other', 'GOLF_CART', null, null])
  assert.equal(odd.notes.length, 3)
  assert.deepEqual(odd.statusEvents.map(event => [event.from_status, event.to_status, event.actor_name]), [['out_of_service', 'active', 'Pat Lee']])
  assert.deepEqual(map.mapVehicle({ id: 'v3', status: 'ARCHIVED', source_payload: {} }), { skip: 'deleted (archived) in 1.0' })

  const snapshot = JSON.stringify(map.vehicleSnapshot({ id: 'v1', dvir_public_token_hash: 'HASH', source_payload: JSON.stringify({ dvirPublicToken: 'SECRETDVIR', make: 'Mack' }) }))

  assert.doesNotMatch(snapshot, /SECRETDVIR|HASH/)
  assert.match(snapshot, /Mack/)
})

test('fleet meters: oldest first, a drop is a correction, the vehicle figure ends the log', () => {
  const readings = map.vehicleMeterReadings(
    [
      { mileage: 1200, recorded_at: '2025-03-01T00:00:00Z', notes: 'Oil change' },
      { mileage: 1000, recorded_at: '2025-01-01T00:00:00Z' },
      { mileage: 900, recorded_at: '2025-04-01T00:00:00Z', notes: 'Odometer replaced' }
    ],
    { value: 950, at: '2025-05-01T00:00:00Z' },
    'mileage'
  )

  assert.deepEqual(readings.map(reading => [reading.value, reading.at.slice(0, 10), reading.is_correction]), [[1000, '2025-01-01', false], [1200, '2025-03-01', false], [900, '2025-04-01', true], [950, '2025-05-01', false]])
  assert.deepEqual(map.vehicleMeterReadings([{ mileage: 5, recorded_at: '2025-01-01T00:00:00Z' }], { value: 5, at: null }, 'mileage').length, 1, 'the figure matching the last reading adds nothing')
  assert.deepEqual(map.vehicleMeterReadings([], { value: 40, at: '2025-01-01T00:00:00Z' }, 'engine_hours'), [{ sourceId: null, value: 40, at: '2025-01-01T00:00:00.000Z', is_correction: false, notes: "The vehicle's figure in Forge 1.0" }])
  assert.deepEqual(map.vehicleMeterReadings([], null, 'mileage'), [])
  assert.deepEqual(map.vehicleAssignments([{ action: 'UNASSIGN', personnel_id: 'p1', effective_at: '2025-02-01T00:00:00Z' }, { action: 'ASSIGN', personnel_id: 'p1', driver_name: 'Pat Lee', effective_at: '2025-01-01T00:00:00Z' }]).map(row => [row.action, row.name]), [['assign', 'Pat Lee'], ['unassign', null]])
})

test('fleet maintenance, documents and inspections', () => {
  const done = map.mapFleetMaintenance({ id: 'm1', title: 'Oil change', maintenance_type: 'PM', status: 'COMPLETED', completed_at: '2025-03-01T05:00:00Z', cost_cents: 8999, notes: 'Synthetic', created_at: '2025-03-01T05:00:00Z' }, 'America/Chicago')

  assert.deepEqual([done.year, done.maintenance.maintenance_type, done.maintenance.status, done.maintenance.completed_on, done.maintenance.cost_cents], [2025, 'pm', 'completed', '2025-02-28', 8999])
  assert.equal(map.mapFleetMaintenance({ id: 'm9', title: 'Wash', maintenance_type: 'PM', status: 'OPEN', cost_cents: null, created_at: '2025-05-01T05:00:00Z' }, 'America/Chicago').maintenance.cost_cents, null, 'no cost in 1.0 stays empty, not $0')
  const open = map.mapFleetMaintenance({ id: 'm2', title: '', maintenance_type: 'WASH', status: 'OPEN', due_date: '2025-09-01', created_at: '2024-12-31T12:00:00Z' }, 'UTC')

  assert.deepEqual([open.year, open.maintenance.title, open.maintenance.maintenance_type, open.maintenance.status, open.maintenance.due_on], [2024, 'Maintenance', 'other', 'open', '2025-09-01'])
  assert.match(open.notes[0], /maintenance type "WASH"/)
  assert.deepEqual(map.mapFleetMaintenance({ id: 'm3', archived_at: '2025-01-01' }, 'UTC'), { skip: 'deleted in 1.0' })

  const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 test').toString('base64')}`
  const doc = map.mapFleetDocument({ id: 'd1', title: 'Title / 2024', document_type: 'TITLE', storage_key: 'inline:d1', created_at: '2025-01-01T00:00:00Z', source_payload: { fileName: 'title scan?.pdf', dataUrl: pdf } })

  assert.deepEqual([doc.document.document_type, doc.document.file_name, doc.file.contentType, doc.why], ['title', 'title scan_.pdf', 'application/pdf', null])
  assert.match(map.mapFleetDocument({ id: 'd2', title: 'x', storage_key: 's3://old/key', source_payload: {} }).why, /only a reference/)
  assert.match(map.mapFleetDocument({ id: 'd3', title: 'x', source_payload: { dataUrl: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}` } }).why, /isn't a PDF/)
  assert.doesNotMatch(JSON.stringify(map.fleetDocumentSnapshot({ id: 'd1', source_payload: { dataUrl: pdf } })), /base64/)

  const inspection = map.fleetInspectionActivity({ id: 'i1', title: 'Truck 4 walkaround', status: 'OPEN', created_at: '2025-04-01T00:00:00Z', source_payload: { parentEntityType: 'FLEET_ASSET', parentEntityId: 'v1', notes: 'Tires low', defect: 'Left mirror cracked' } })

  assert.deepEqual(inspection, { vehicleId: 'v1', message: 'Inspection in Forge 1.0: Truck 4 walkaround (open)\nTires low\nDefect reported: Left mirror cracked', at: '2025-04-01T00:00:00.000Z', deleted: false })
  assert.equal(map.fleetInspectionActivity({ id: 'i2', source_payload: {} }), null)
})

test('company drivers: the roster reads the payload first, keeps files and audits, and links keep no license or birth date', () => {
  const PNG = `data:image/png;base64,${'iVBORw0KGgo'.padEnd(40, 'A')}`
  const row = {
    id: 'd1', personnel_id: 'p1', personnel_name: ' Pat  Lee ', employee_number: 'E7', license_number: 'D123', license_state: 'tx', date_of_birth: '1980-02-03',
    status: 'ACTIVE', last_mvr_date: '2024-01-01', created_at: '2024-01-01T00:00:00Z', archived_at: null,
    source_payload: JSON.stringify({
      status: 'on_insurance', lastMvrDate: '2025-02-01', mvrReleaseDate: '2025-01-15', insuranceEffectiveDate: '2024-02-01', notes: 'Day shift', sampleYear: 2025,
      sampleSelectedAt: '2025-03-01T12:00:00Z', sampleCompletedAt: '', licenseExpiryDate: '2027-05-01', dateOfBirth: '1980-02-03', licenseNumber: 'D123',
      mvrUploads: [{ name: 'MVR 2025', fileName: 'mvr.pdf', documentId: '11111111-1111-4111-8111-111111111111', contentType: 'application/pdf', uploadedAt: '2025-02-01T00:00:00Z' }],
      mvrReleaseUploads: [{ fileName: 'consent.pdf', documentId: '22222222-2222-4222-8222-222222222222', contentType: 'application/pdf' }],
      licenseFrontUpload: { dataUrl: PNG, fileName: 'drivers-license-front.jpg', contentType: 'image/jpg' },
      licenseBackUrl: 'https://example.invalid/back.jpg',
      mvrAuditHistory: [{ year: 2024, auditedAt: '2024-03-05T00:00:00Z', auditedByName: 'Sam Ortiz', notes: 'Clean' }],
      medicalCardExpires: '2026-01-01'
    })
  }
  const mapped = map.mapCompanyDriver(row)

  assert.deepEqual(mapped.notes, [])
  assert.equal(mapped.personnelId, 'p1')
  assert.deepEqual(
    [mapped.driver.driver_name, mapped.driver.status, mapped.driver.license_state, mapped.driver.last_mvr_on, mapped.driver.mvr_consent_on, mapped.driver.license_expires_on, mapped.driver.sample_year, mapped.driver.sample_selected_at, mapped.driver.sample_completed_at, mapped.driver.notes],
    ['Pat Lee', 'on_insurance', 'TX', '2025-02-01', '2025-01-15', '2027-05-01', 2025, '2025-03-01T12:00:00.000Z', null, 'Day shift']
  )
  assert.deepEqual(mapped.events, [{ occurred_on: '2024-03-05', note: 'MVR sample 2024 completed in Forge 1.0 by Sam Ortiz. Clean' }])
  assert.deepEqual(mapped.files.map(file => [file.slot, file.label, Boolean(file.documentId), Boolean(file.dataUrl), Boolean(file.url), file.contentType]), [
    ['mvr_report', 'MVR report', true, false, false, 'application/pdf'],
    ['mvr_consent', 'MVR consent', true, false, false, 'application/pdf'],
    ['license', 'License front', false, true, false, 'image/jpeg'],
    ['license', 'License back', false, false, true, '']
  ])
  assert.equal(mapped.files[3].fileName, 'back.jpg', 'a web address names its file')

  const removed = map.mapCompanyDriver({ ...row, archived_at: '2025-01-01T00:00:00Z' })
  const odd = map.mapCompanyDriver({ ...row, license_state: 'Texas', source_payload: { status: '' } })

  assert.equal(removed.driver.status, 'removed')
  assert.equal(odd.driver.status, 'pending_mvr')
  assert.equal(odd.driver.license_state, null)
  assert.match(odd.notes.join('\n'), /status "ACTIVE" isn't one 2\.0 has; it is copied as pending mvr/)
  assert.match(odd.notes.join('\n'), /license state "TEXAS"/)
  assert.ok(map.mapCompanyDriver({ ...row, personnel_name: '', source_payload: {} }).skip)

  const kept = JSON.stringify(map.companyDriverSnapshot(row))

  for (const secret of ['D123', '1980-02-03', 'base64', 'example.invalid', '11111111', 'medicalCard']) assert.ok(!kept.includes(secret), `the link keeps no ${secret}`)
  assert.match(kept, /Day shift/)
})

test('DVIRs: 1.0 answers, defects and signatures become a 2.0 DVIR with its follow-up status', () => {
  const SIG = `data:image/jpeg;base64,${'/9j/4AAQ'.padEnd(60, 'A')}`
  const base = {
    id: 'r1', source_collection: 'dvirs', title: 'Pre-trip DVIR T-4', status: 'OPEN', record_date: '2025-08-01', created_at: '2025-08-01T13:00:00Z', archived_at: null
  }
  const payload = {
    recordType: 'DVIR', tripType: 'PRE_TRIP', inspectionDate: '2025-08-01', truckNumber: 'T-4', vehicleId: 'v1', trailerNumbers: 'TR-2', remarks: 'Mirror loose',
    items: [{ id: 'mirrors', answer: 'NO', notes: 'Cracked' }, { id: 'brakes', answer: 'YES' }, { id: 'horn', answer: 'NA' }, { id: 'not-an-item', answer: 'YES' }],
    conditionSatisfactory: false, driverName: 'Pat Lee', driverSignatureDataUrl: SIG, driverSignedAt: '2025-08-01T13:00:00Z'
  }

  assert.ok(map.isDvirRecord(base))
  assert.ok(map.isDvirRecord({ source_collection: 'dot', source_payload: { recordType: 'DVIR' } }))
  assert.ok(!map.isDvirRecord({ source_collection: 'dot', source_payload: {} }))
  const open = map.mapDvir({ ...base, source_payload: payload })

  assert.deepEqual([open.vehicleId, open.truckNumber, open.year], ['v1', 'T-4', 2025])
  assert.deepEqual(
    [open.dvir.trip_type, open.dvir.inspection_date, open.dvir.status, open.dvir.condition_satisfactory, open.dvir.driver_name, open.dvir.driver_signature.image === SIG, open.dvir.mechanic_signature, open.dvir.submitted_via],
    ['pre_trip', '2025-08-01', 'open', false, 'Pat Lee', true, null, 'import']
  )
  assert.deepEqual(open.dvir.items, [{ id: 'brakes', answer: 'yes', notes: null }, { id: 'horn', answer: 'na', notes: null }, { id: 'mirrors', answer: 'no', notes: 'Cracked' }])
  assert.deepEqual(open.defects, [{ item_id: 'mirrors', item_label: 'Mirrors', section: 'truck', notes: 'Cracked', status: 'open', resolved_at: null }])
  assert.match(open.notes.join('\n'), /51 of the 54 checklist items weren't answered/)

  const certified = map.mapDvir({ ...base, source_payload: { ...payload, defectsCorrected: true, mechanicName: 'Max', mechanicSignatureDataUrl: SIG, mechanicSignedAt: '2025-08-02T10:00:00Z' } })

  assert.deepEqual([certified.dvir.status, certified.dvir.mechanic_action, certified.dvir.mechanic_name, certified.dvir.mechanic_signed_at], ['needs_review', 'corrected', 'Max', '2025-08-02T10:00:00.000Z'])
  assert.deepEqual([certified.defects[0].status, certified.defects[0].resolved_at], ['corrected', '2025-08-02T10:00:00.000Z'])
  const reviewed = map.mapDvir({ ...base, source_payload: { ...payload, defectsNeedNotBeCorrected: true, mechanicName: 'Max', mechanicSignatureDataUrl: SIG, mechanicSignedAt: '2025-08-02T10:00:00Z', driverReviewSignatureDataUrl: SIG, driverReviewSignedAt: '2025-08-03T10:00:00Z' } })

  assert.deepEqual([reviewed.dvir.status, reviewed.dvir.mechanic_action, reviewed.dvir.reviewed_at, reviewed.defects[0].status], ['closed', 'not_needed', '2025-08-03T10:00:00.000Z', 'not_needed'])

  const legacy = map.mapDvir({ ...base, title: 'Post-trip DVIR', source_payload: { truckDefects: ['tires'], trailerDefects: ['doors'], remarks: 'Flat', driverName: 'Sam' } })

  assert.deepEqual([legacy.dvir.trip_type, legacy.dvir.status, legacy.dvir.driver_signature.image, legacy.defects.map(defect => `${defect.section}:${defect.item_id}:${defect.notes}`)], ['post_trip', 'open', null, ['truck:tires:Flat', 'trailer:doors:Flat']])
  assert.match(legacy.notes.join('\n'), /kept no driver's signature/)

  const clean = map.mapDvir({ ...base, source_payload: { ...payload, items: [{ id: 'brakes', answer: 'YES' }], conditionSatisfactory: true } })

  assert.deepEqual([clean.dvir.status, clean.dvir.condition_satisfactory, clean.defects.length], ['closed', true, 0])
  assert.ok(map.isDvirFromInspection({ source_collection: 'dotDvirsFromInspections' }))
  assert.ok(!JSON.stringify(map.dvirSnapshot({ ...base, source_payload: { ...payload, mechanicSignatureDataUrl: SIG } })).includes('base64'))
})

test('smsE164 reads phone numbers as 2.0 forge_sms_e164 does', () => {
  assert.equal(map.smsE164('(318) 555-0142'), '+13185550142')
  assert.equal(map.smsE164('1-318-555-0142'), '+13185550142')
  assert.equal(map.smsE164('+44 20 7946 0958'), '+442079460958')
  assert.equal(map.smsE164('555-0142'), null)
  assert.equal(map.smsE164(null), null)
})

test('planSmsConsents copies 1.0 consent records, then 1.0 state where it differs', () => {
  const person = { id: 'p1', phone: '(318) 555-0142', sms_authorized_at: '2026-10-01T12:00:00Z', sms_opted_out_at: null, updated_at: '2026-10-01T12:00:00Z' }
  const signed = {
    id: 'c1',
    action: 'AUTHORIZED',
    method: 'QR_SELF_SERVICE',
    phone_number: '(318) 555-0142',
    consent_text: 'I authorize…',
    consent_version: '2026-09-v1',
    signature_name: 'Pat Worker',
    actor_user_id: null,
    created_at: '2026-10-01T12:00:00Z'
  }

  // A signed record that matches 1.0's state: copied as it is, nothing more.
  let plan = map.planSmsConsents(person, [signed], [])

  assert.equal(plan.copies.length, 1)
  assert.deepEqual(plan.copies[0], {
    sourceTable: 'industrial_personnel_sms_consents',
    sourceId: 'c1',
    consent: {
      action: 'authorized',
      method: 'forge_1x',
      phone: '+13185550142',
      consent_text: 'I authorize…',
      consent_version: '2026-09-v1',
      signature_name: 'Pat Worker',
      evidence_note: 'Copied from Forge 1.0, where it was signed on the sign-up QR code.',
      actor_user_id: null,
      created_at: '2026-10-01T12:00:00Z'
    }
  })

  // Copied before: nothing to add.
  plan = map.planSmsConsents(person, [], [{ action: 'authorized', method: 'forge_1x', phone: '+13185550142', created_at: '2026-10-01T12:00:00Z' }])
  assert.deepEqual(plan, { copies: [], notes: [] })

  // Authorized in 1.0 before it kept signed records: one state row, with no wording.
  plan = map.planSmsConsents(person, [], [])
  assert.equal(plan.copies.length, 1)
  assert.equal(plan.copies[0].sourceTable, 'industrial_personnel_sms_state')
  assert.equal(plan.copies[0].sourceId, 'p1|authorized|+13185550142|2026-10-01T12:00:00Z')
  assert.equal(plan.copies[0].consent.consent_text, null)
  assert.match(plan.copies[0].consent.evidence_note, /before 1\.0 kept signed records/)

  // The number on the record changed since they signed: 1.0 texts the new one, so 2.0 does too.
  plan = map.planSmsConsents({ ...person, phone: '318-555-0199' }, [signed], [])
  assert.deepEqual(
    plan.copies.map(copy => [copy.consent.action, copy.consent.phone]),
    [
      ['authorized', '+13185550142'],
      ['authorized', '+13185550199']
    ]
  )
  assert.match(plan.copies[1].consent.evidence_note, /number now on their record/)

  // Opted out in 1.0 (a STOP): revoked, at the number they signed for.
  plan = map.planSmsConsents({ ...person, sms_opted_out_at: '2026-11-02T08:00:00Z' }, [signed], [])
  assert.deepEqual(
    plan.copies.map(copy => [copy.consent.action, copy.consent.phone, copy.consent.created_at]),
    [
      ['authorized', '+13185550142', '2026-10-01T12:00:00Z'],
      ['revoked', '+13185550142', '2026-11-02T08:00:00Z']
    ]
  )

  // Never signed up and never signed: nothing.
  assert.deepEqual(map.planSmsConsents({ id: 'p2', phone: '318-555-0100' }, [], []), { copies: [], notes: [] })

  // Signed up in 1.0, but no usable mobile number on the record: not signed up, with a note.
  plan = map.planSmsConsents({ ...person, phone: 'ext 12' }, [], [])
  assert.deepEqual(plan.copies, [])
  assert.match(plan.notes[0], /isn't a valid mobile number/)

  // Signed in 2.0 since: older 1.0 records and state don't go over it.
  plan = map.planSmsConsents(person, [signed], [{ action: 'revoked', method: 'self', phone: '+13185550142', created_at: '2026-12-01T00:00:00Z' }])
  assert.deepEqual(plan.copies, [])
  assert.match(plan.notes[0], /older than one made in 2\.0/)

  // An administrator's 1.0 record names who recorded it.
  plan = map.planSmsConsents(person, [{ ...signed, method: 'ADMIN', actor_user_id: 'u1', signature_name: null }], [])
  assert.equal(plan.copies[0].consent.actor_user_id, 'u1')
  assert.match(plan.copies[0].consent.evidence_note, /recorded by an administrator/)
})

test('DOT records: the saved category decides what a row is, then 1.0 rules', () => {
  const kind = (payload, row = {}) => map.dotKind({ ...row, source_payload: payload })

  assert.equal(kind({ category: 'drug-alcohol' }), 'drug_alcohol')
  assert.equal(kind({ category: 'roadside' }, { title: 'After a collision' }), 'roadside_inspection')
  assert.equal(kind({ category: 'accidents' }, { title: 'DRV-2024-0012 backed up' }), 'accident')
  assert.equal(kind({ category: 'company' }), 'company')
  assert.equal(kind({ category: 'drivers' }), 'dqf')
  assert.equal(kind(JSON.stringify({ dqf: true })), 'dqf')
  assert.equal(kind({}, { source_document_id: 'DRV-2024-0012' }), 'dqf')
  assert.equal(kind({}, { source_collection: 'dqfWorkbookImport' }), 'dqf')
  assert.equal(kind({ category: 'drivers', seededFrom: 'industrial_fleet_drivers' }), 'roster')
  assert.equal(kind({}, { source_collection: 'personnelDriverQualification' }), 'roster')
  assert.equal(kind({ seededFrom: 'industrial_fleet_vehicles' }), 'fleet_vehicle')
  assert.equal(kind({ category: 'vehicles' }), 'other', 'a hand-made vehicle record')
  assert.equal(kind({ recordType: 'DVIR', category: 'drivers' }), 'dvir')
  assert.equal(kind({ category: 'dvirs' }), 'other', 'filed under DVIRs without being one')
  assert.equal(kind({}, { source_collection: 'dotAccidentsFromIncidents' }), 'accident')
  assert.equal(kind({}, { title: 'Level II inspection' }), 'roadside_inspection')
  assert.equal(kind({}, { title: 'Clearinghouse annual query' }), 'drug_alcohol')
})

test('DOT records name their person by id, then employee number with or without EMP-', () => {
  assert.deepEqual(map.dotPersonKeys({ personnel_id: 'p1', source_payload: { personnelId: 'p1', docId: 'fb1', details: { employeeNumber: 'EMP-7' }, firstName: 'Pat', lastName: 'Lee' } }), { ids: ['p1', 'fb1'], employeeNumber: 'EMP-7', name: 'Pat Lee' })
  assert.equal(map.employeeKey('EMP-0042'), map.employeeKey('0042'))
})

test('a DQF merges a person rows, latest value first, and never drops text where a date belongs', () => {
  const doc = '11111111-1111-4111-8111-111111111111'
  const files = JSON.stringify([{ name: 'mec.pdf', documentId: doc.toUpperCase(), contentType: 'application/pdf' }])
  const newer = { id: 'a', updated_at: '2025-02-01T00:00:00Z', created_at: '2024-02-01T00:00:00Z', source_payload: { cdlExpiry: '3/1/2028', mvrAnnual: 'due soon', driverLicenseClass: 'Non-CDL DRIVER', cdlIssuingState: 'Arkansas', employmentEligibilityI9: 'N/A', medicalCertCopy: files, details: { medicalCertCopy: files, cdlExpiry: '2020-01-01', hireDate: '' } } }
  const sheet = { id: 'b', source_system: 'DQF_XLSX', source_document_id: 'cdl:SECRET', updated_at: '2024-01-01T00:00:00Z', created_at: '2024-01-01T00:00:00Z', source_payload: { recordNumber: 'DRV-2024-0012', licenseNumber: 'SECRET', lastMvrDate: '2024-02-01', nextMvrDueDate: '2024-02-01', cdlExpiry: '2019-01-01', endorsements: 'N' } }
  const mapped = map.mapDqf([sheet, newer])

  assert.equal(mapped.file.license_expires_on, '2028-03-01', 'the newer row, its top level over details')
  assert.equal(mapped.file.license_number, 'SECRET', 'only the older row has it')
  assert.equal(mapped.file.license_class, 'non_cdl')
  assert.equal(mapped.file.license_state, null)
  assert.equal(mapped.file.mvr_expires_on, null)
  assert.equal(mapped.file.mvr_completed_on, null, "the spreadsheet's last MVR date is its expiry, not a pull date")
  assert.equal(mapped.file.created_at, '2024-01-01T00:00:00.000Z')
  for (const kept of ['Forge 1.0 file DRV-2024-0012.', 'Annual MVR in Forge 1.0: due soon', 'License state in Forge 1.0: ARKANSAS', 'Endorsements in Forge 1.0: N']) assert.ok(mapped.file.notes.includes(kept), kept)
  assert.deepEqual(mapped.documents, [{ document_type: 'employment_eligibility_i9', placed_on: null, on_file: 'na', text_values: {} }])
  assert.deepEqual(mapped.files.map(file => [file.slot, file.documentId]), [['medical_certificate', doc]], 'a file 1.0 repeats is one file')
  assert.equal(mapped.archivedAt, null)
  assert.ok(!JSON.stringify(mapped.notes).includes('due soon') && !JSON.stringify(map.dotSnapshot(sheet)).includes('SECRET'))

  const pulled = map.mapDqf([{ id: 'c', archived_at: '2025-01-01T00:00:00Z', source_payload: { lastMvrDate: '2024-02-01', nextMvrDueDate: '2025-02-01' } }])

  assert.deepEqual([pulled.file.mvr_completed_on, pulled.file.mvr_expires_on, pulled.archivedReason], ['2024-02-01', '2025-02-01', 'manual'])
})

test('DQF files: words, lost files, web addresses and files inside the record are told apart', () => {
  const files = map.dqfFiles({
    source_payload: { mvrAnnualCopy: 'Yes', medicalCard: 'https://example.invalid/a/mec%201.pdf?x=1', driversLicenseCopy: '[{"name":"x', licenseFrontUpload: { dataUrl: 'data:image/png;base64,AAAA', fileName: 'front.png' }, drugScreenCompletedCopy: [{ name: 'screen.pdf', dataUrl: 'data:omitted' }] }
  })

  assert.deepEqual(files.map(file => [file.slot, file.fileName, Boolean(file.url), Boolean(file.dataUrl), file.gone]).sort(), [
    ['license', 'front.png', false, true, false],
    ['medical_certificate', 'mec 1.pdf', true, false, false],
    ['pre_employment_drug_completed', 'screen.pdf', false, false, true]
  ])
})

test("a Firebase link names the file 1.0's import stored for the same company", () => {
  const link = path => `https://firebasestorage.googleapis.com/v0/b/old.appspot.com/o/${encodeURIComponent(path)}?alt=media&token=t`

  assert.deepEqual(map.firebaseFile(link('dot/business-17/mvr/a b.pdf'), 'T1'), { business: 'business-17', key: 'tenants/T1/dot/T1/mvr/a b.pdf' })
  for (const other of [null, '', 'https://example.invalid/o/business-17%2Fa.pdf', link('dot/a.pdf'), link('dot/business-17/../b.pdf'), 'https://firebasestorage.googleapis.com/v0/b/x/o/%E0%A4%A']) assert.equal(map.firebaseFile(other, 'T1'), null, String(other))
})

test('other DOT records keep what was typed, without license, birth date or medical details', () => {
  const mapped = map.mapDotRecord(
    { title: 'Roadside', status: 'CLOSED', updated_at: '2025-05-02T00:00:00Z', created_at: '2025-05-01T00:00:00Z', source_payload: { recordDate: '2025-05-01', dueDate: '2025-06-01', notes: 'Level II', unitNumber: 'T-4', licenseNumber: 'SECRET', medicalCardExpiry: '2027-01-01', id: 'x', details: { violations: 2, outOfOrder: true } } },
    'roadside_inspection'
  )

  assert.deepEqual(mapped.record, { category: 'roadside_inspection', title: 'Roadside', record_date: '2025-05-01', due_on: '2025-06-01', status: 'closed', created_at: '2025-05-01T00:00:00.000Z' })
  assert.equal(mapped.closedAt, '2025-05-02T00:00:00.000Z')
  assert.deepEqual(mapped.lines, ['Level II', 'Violations: 2\nOut of order: Yes\nUnit number: T-4'])
  assert.equal(mapped.notes.length, 1)
  assert.equal(map.mapDotRecord({ title: 'A', status: 'Compliant', source_payload: {} }, 'other').record.status, 'open', '1.0 counts it open')
})

test("Producers' DOT rules are found by 1.0's tenant key", () => {
  assert.ok(map.isProducersTenant({ tenant_key: 'producers-rice-mill' }))
  assert.ok(!map.isProducersTenant({ tenant_key: 'other', display_name: 'Producers Rice Mill' }))
})

test('a course passed in 1.0 is paired with the training record of the same attempt', () => {
  const online = { id: 'c1', attempt_id: 'a1', assignment_id: 'as1', employee_number: 'EMP-0042', attempt_number: 2, result: 'PASSED' }
  const record = (id, payload = {}, more = {}) => ({ id, status: 'ACTIVE', source_collection: 'industrial_training_assignments', source_document_id: 'a1', source_payload: { attemptId: 'a1', assignmentId: 'as1', attemptNumber: 2, employeeNumber: '42', ...payload }, ...more })
  const paired = [{ completionId: 'c1', recordId: 'r1', keep: 'completion' }]

  assert.deepEqual(map.pairTrainingRows([online], [record('r1')]), paired)
  assert.deepEqual(map.pairTrainingRows([online], [record('r1', {}, { source_payload: JSON.stringify({}) })]), paired, 'by the document id alone')
  assert.deepEqual(map.pairTrainingRows([{ ...online, attempt_id: null }], [record('r1')]), paired, 'the attempt is gone: by assignment, number and attempt')
  assert.deepEqual(map.pairTrainingRows([online], [record('r1'), record('r2')]), paired, 'one record a completion')

  // Different training, however alike: a retake, a manual entry, a failed attempt, a deleted record.
  assert.deepEqual(map.pairTrainingRows([online], [record('r1', { attemptId: 'a2' }, { source_document_id: 'a2' })]), [])
  assert.deepEqual(map.pairTrainingRows([online], [record('r1', {}, { source_collection: 'manual_entry' })]), [])
  assert.deepEqual(map.pairTrainingRows([{ ...online, result: 'FAILED' }], [record('r1')]), [])
  assert.deepEqual(map.pairTrainingRows([online], [record('r1', {}, { archived_at: '2025-01-01' })]), [])

  const paper = { id: 'c2', attempt_id: null, assignment_id: 'as1', employee_number: '7', attempt_number: 1, result: 'PASSED' }
  const paperRecord = { id: 'r3', source_collection: 'industrial_training_paper_quiz', source_document_id: 'as1:7', source_payload: { assignmentId: 'as1', attemptNumber: 1, employeeNumber: 'EMP-7' } }

  assert.deepEqual(map.pairTrainingRows([paper], [paperRecord]), [{ completionId: 'c2', recordId: 'r3', keep: 'record' }], 'the paper record has the day it was taken')
  assert.deepEqual(map.pairTrainingRows([{ ...paper, employee_number: '8' }], [paperRecord]), [])
})

test('training questions keep 1.0\'s answers, and 2.0\'s limit of 6 keeps the correct one', () => {
  const base = { stem: ' Who locks out? ', choices: ['Anyone', ' ', 'Authorized employees'], correct_index: 2, status: 'PUBLISHED', page_ref: '1910.147', explanation: 'Trained people only.' }
  const { question, kept } = map.mapTrainingQuestion(base)

  assert.deepEqual([question.stem, question.choices, question.correct_index, question.is_active], ['Who locks out?', ['Anyone', 'Authorized employees'], 1, true])
  assert.equal(question.explanation, 'Trained people only.\n\nReference: 1910.147')
  assert.deepEqual(kept, [0, 2])

  const many = map.mapTrainingQuestion({ ...base, choices: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], correct_index: 7 })

  assert.deepEqual([many.question.choices, many.question.correct_index, many.dropped], [['a', 'b', 'c', 'd', 'e', 'h'], 5, 2])
  assert.equal(map.mapTrainingQuestion({ ...base, status: 'DRAFT' }).question.is_active, false)
  assert.equal(map.mapTrainingQuestion({ ...base, archived_at: '2025-01-01' }).question.is_active, false)
  assert.match(map.mapTrainingQuestion({ ...base, stem: '' }).error, /no question text/)
  assert.match(map.mapTrainingQuestion({ ...base, correct_index: 1 }).error, /correct answer/)
  assert.match(map.mapTrainingQuestion({ ...base, choices: ['Only one'], correct_index: 0 }).error, /fewer than 2/)
})

test('training versions: learners\' version is published, a newer draft is the draft, the rest retired', () => {
  const v = (n, status, more = {}) => ({ id: `v${n}`, version_number: n, status, ...more })
  const plan = (course, versions, ready = true) => map.planTrainingVersions(course, versions, ready).map(item => `${item.number}:${item.status}`)

  assert.deepEqual(plan({ status: 'PUBLISHED' }, [v(3, 'DRAFT'), v(1, 'PUBLISHED'), v(2, 'PUBLISHED')]), ['1:retired', '2:published', '3:draft'])
  assert.deepEqual(plan({ status: 'PUBLISHED' }, [v(1, 'PUBLISHED'), v(2, 'PUBLISHED', { archived_at: '2025-01-01' })]), ['1:published'])
  assert.deepEqual(plan({ status: 'PUBLISHED' }, []), ['1:published'], "1.0's course builder makes no version")
  assert.deepEqual(plan({ status: 'PUBLISHED' }, [], false), ['1:draft'], 'nothing to show yet')
  assert.deepEqual(plan({ status: 'PUBLISHED' }, [v(1, 'DRAFT')]), ['1:published'], '1.0 ran its quiz without a published version')
  assert.deepEqual(plan({ status: 'DRAFT' }, [v(1, 'PUBLISHED')]), ['1:draft'], 'the course itself was never published')
})

test('training sections and materials read as 1.0 shows them', () => {
  assert.deepEqual(map.trainingSectionBody(['One', { text: 'Two' }, { body: 'Three' }, { url: 'x' }]), { body: 'One\n\nTwo\n\nThree', unread: 1 })
  assert.deepEqual(map.trainingSectionBody([]), { body: null, unread: 0 })
  assert.equal(map.mapTrainingSection({ title: 'A', estimated_minutes: 0, required: null }).estimated_minutes, null)
  assert.equal(map.trainingTopic('NEW_HIRE'), 'new_hire')
  assert.equal(map.trainingTopic('PRESENTATION'), 'general')
  assert.equal(map.trainingMaterialShown({ status: 'ACTIVE', visibility: 'PUBLISHED' }), true)
  assert.equal(map.trainingMaterialShown({ status: 'PROCESSING', visibility: 'PUBLISHED' }), false)
  assert.equal(map.trainingMaterialShown({ status: 'ACTIVE', visibility: 'DRAFT' }), false)
})

test('quiz attempts keep 1.0\'s score, follow answers 2.0 trimmed, and never resume halfway', () => {
  const question = id => ({ a: { id: 'A', kept: [0, 2] }, b: { id: 'B', kept: [0, 1] } })[id] || null
  const base = { status: 'COMPLETED', employee_number: '7', question_ids: ['a', 'b', 'gone'], answers: [{ questionId: 'b', selectedIndex: 1 }, { questionId: 'a', selectedIndex: 2 }], score_correct: 2, score_total: 3, started_at: '2025-01-01T10:00:00Z', completed_at: '2025-01-01T10:05:00Z' }
  const read = map.mapTrainingAttempt(base, null, 70, question)

  assert.deepEqual([read.questionIds, read.answers, read.missing], [['A', 'B'], [1, 1], 1])
  assert.deepEqual([read.attempt.channel, read.attempt.status, read.attempt.score_percent, read.attempt.passed], ['kiosk', 'submitted', 67, false])
  assert.deepEqual(map.mapTrainingAttempt({ ...base, answers: [{ questionId: 'a', selectedIndex: 1 }] }, null, 70, question).answers, [null, null], 'an answer that was trimmed, and one never given')
  const graded = map.mapTrainingAttempt({ ...base, user_id: 'u' }, { score_percent: 85, passing_percent: 80, result: 'PASSED' }, 70, question).attempt

  assert.deepEqual([graded.channel, graded.score_percent, graded.passing_percent, graded.passed], ['online', 85, 80, true])
  const open = map.mapTrainingAttempt({ ...base, status: 'IN_PROGRESS', completed_at: null }, null, 70, question)

  assert.deepEqual([open.attempt.status, open.attempt.score_percent, open.attempt.passed, open.attempt.submitted_at, open.answers], ['abandoned', null, null, null, null])
  assert.equal(map.kioskTokenHash('a'.repeat(64)), 'a'.repeat(64))
  assert.equal(map.kioskTokenHash('raw-token'), null)
})

test('a controlled document keeps its state, with the one approved and one reviewed version 2.0 allows', () => {
  const v = (id, number, status, extra = {}) => ({ id, version_number: number, workflow_status: status, ...extra })
  const plan = map.planDocument({ workflow_status: 'IN_REVIEW', current_approved_version_id: 'b' }, [
    v('d', 4, 'IN_REVIEW'),
    v('c', 3, 'IN_REVIEW'),
    v('b', 2, 'APPROVED', { approved_at: '2025-02-01T00:00:00Z' }),
    v('a', 1, 'SUPERSEDED', { approved_at: '2025-01-01T00:00:00Z' })
  ])

  assert.deepEqual(plan.versions.map(item => item.status), ['superseded', 'approved', 'draft', 'in_review'])
  assert.deepEqual([plan.published.map(row => row.id), plan.currentId, plan.status, plan.notes.length], [['a', 'b'], 'b', 'in_review', 1])

  // Published in 1.0, but its approved file can't come: not published in 2.0, and an older version isn't revived.
  const lost = map.planDocument({ workflow_status: 'PUBLISHED', current_approved_version_id: 'gone' }, [v('a', 1, 'APPROVED')])

  assert.deepEqual([lost.versions[0].status, lost.currentId, lost.status, lost.notes.length], ['superseded', null, 'draft', 2])
  // An older version approved again is the current one, whatever its number.
  assert.deepEqual(map.planDocument({ workflow_status: 'PUBLISHED', current_approved_version_id: 'a' }, [v('a', 1, 'APPROVED'), v('b', 2, 'SUPERSEDED')]).published.map(row => row.id), ['b', 'a'])
  // Archiving in 1.0 made everything obsolete, drafts too.
  assert.equal(map.planDocument({ workflow_status: 'OBSOLETE', archived_at: '2025-01-01' }, [v('a', 1, 'DRAFT')]).status, 'draft')
  assert.equal(map.planDocument({ workflow_status: 'OBSOLETE', archived_at: '2025-01-01', current_approved_version_id: 'a' }, [v('a', 1, 'APPROVED')]).status, 'obsolete')
  assert.deepEqual(map.planDocument({ workflow_status: 'OBSOLETE' }, [v('a', 1, 'IN_REVIEW')]).versions[0].status, 'draft')
})

test('document files, acknowledgment and distribution read as 1.0 kept them', () => {
  const file = { status: 'ACTIVE', storage_key: 'tenants/t/documents/a.pdf', content_length: 10 }

  assert.equal(map.documentVersionProblem(file, 'tenants/t/'), null)
  assert.match(map.documentVersionProblem({ ...file, status: 'PENDING_UPLOAD' }, 'tenants/t/'), /never finished/)
  assert.match(map.documentVersionProblem(file, 'tenants/other/'), /isn't in this company/)
  assert.match(map.documentVersionProblem({ ...file, content_length: 0 }, 'tenants/t/'), /0 bytes/)
  assert.equal(map.documentNeedsAcknowledgment(null, []), true)
  assert.equal(map.documentNeedsAcknowledgment('a', [{ version_id: 'b', required: true }]), false)
  assert.equal(map.documentNeedsAcknowledgment('a', [{ version_id: 'a', required: true }]), true)
  assert.deepEqual(['TENANT', 'site', 'DEPARTMENT', 'ROLE', 'TEAM'].map(map.documentScope), ['organization', 'location', 'department', 'role', null])
  assert.equal(map.documentWorkflow('active'), 'published')
  assert.equal(map.documentFolderName('  Site   rules '), 'Site rules')
})

test("a 1.0 alert's words, state and steps read as 2.0 keeps them, with nothing cut", () => {
  const words = map.alertWords({ headline: ' Tornado  warning ', short_message: 'Take shelter.', detailed_message: 'Rotation seen west of the mill.', instructions: 'Go to the break room.' })

  assert.deepEqual(words, { headline: 'Tornado warning', message: 'Take shelter.\n\nRotation seen west of the mill.', instructions: 'Go to the break room.', fits: true })
  const long = map.alertWords({ headline: 'x', short_message: 'Short.', detailed_message: 'd'.repeat(1200), instructions: 'Do this.' })

  assert.deepEqual([long.message, long.instructions, long.fits], ['Short.', `${'d'.repeat(1200)}\n\nDo this.`, true])
  assert.equal(map.alertWords({ headline: 'h'.repeat(121), short_message: 'a' }).fits, false)
  assert.deepEqual(['WEATHER', 'hazmat', 'ALL_CLEAR'].map(type => map.alertKind({ alert_type: type, severity: 'EXTREME' }).alert_type), ['severe_weather', 'chemical_release', 'general'])
  assert.deepEqual([map.alertKind({ alert_type: 'FLOOD', severity: 'HIGH' }).severity, map.alertKind({ alert_type: 'FLOOD', severity: 'HIGH' }).notes.length], ['severe', 2])
  assert.deepEqual(
    [{ status: 'UPDATING', issued_at: 'x' }, { status: 'CLEARED', issued_at: 'x' }, { status: 'EXPIRED', issued_at: 'x' }, { status: 'APPROVED' }, { status: 'CANCELLED' }].map(map.alertState),
    ['active', 'finished', 'finished', 'unsent', 'canceled']
  )
  assert.deepEqual(map.alertStep({ change_type: 'ALL_CLEAR', headline: 'ALL CLEAR: Fire', short_message: 'Go back.', detailed_message: 'Old text', instructions: 'Go back.' }), { kind: 'all_clear', headline: 'ALL CLEAR: Fire', message: 'Go back.', instructions: null })
  assert.deepEqual(['DRILL', 'ISSUE', 'UPDATE'].map(change_type => map.alertStep({ change_type, headline: 'a', short_message: 'b' }).kind), ['issued', 'issued', 'update'])
})

test('how a 1.0 text went, without claiming one that never left', () => {
  const read = (delivery, recipient = {}) => Object.values(map.alertText(true, recipient, delivery))

  assert.deepEqual(Object.values(map.alertText(false, {}, null)), [null, null])
  assert.deepEqual(read({ status: 'DELIVERED' }), ['delivered', null])
  assert.deepEqual(read({ status: 'ACCEPTED' }), ['not_sent', "1.0's texting was in test mode"])
  assert.deepEqual(read({ status: 'STUBBED', failure_code: 'PROVIDER_NOT_CONFIGURED' }), ['not_sent', "1.0's texting wasn't set up"])
  assert.deepEqual(read({ status: 'QUEUED' }), ['not_sent', null])
  assert.deepEqual(read(null, { exclusion_reason: 'OPTED_OUT' }), ['not_sent', 'Opted out of texts'])
})

test('alert groups keep who they reach', () => {
  const now = new Date('2026-01-01T00:00:00Z')
  const people = [{ id: 'p1', status: 'ACTIVE', site_id: 's1', department_id: 'd2' }, { id: 'p2', status: 'TERMINATED', site_id: 's1', department_id: 'd2' }, { id: 'p3', status: 'ACTIVE', site_id: 's2', department_id: 'd2' }]
  const departments = [{ id: 'd1', site_id: 's1' }, { id: 'd2', site_id: null }]
  const plan = (group, members = []) => map.planAlertGroup(group, members, people, departments, now)
  const reach = item => [item.locationIds, item.departmentIds, item.personnelIds, item.archived, item.skip === null]

  assert.deepEqual(reach(plan({ group_type: 'STATIC' }, [{ personnel_id: 'p1' }, { personnel_id: 'p1' }])), [[], [], ['p1'], false, true])
  assert.match(plan({ group_type: 'STATIC' }).skip, /no members/)
  assert.deepEqual(reach(plan({ dynamic: true, rule_json: { locationIds: ['s1'] }, location_id: 's2', enabled: false })), [['s1', 's2'], [], [], true, true])
  assert.deepEqual(reach(plan({ dynamic: true, rule_json: { locationIds: ['s1'], departmentIds: ['d1'] }, expires_at: '2025-12-31T00:00:00Z' })), [[], ['d1'], [], true, true], "a site's own department")
  const both = plan({ dynamic: true, rule_json: { locationIds: ['s1'], departmentIds: ['d2'] } })

  assert.deepEqual([...reach(both), both.notes.length], [[], [], ['p1'], false, true, 1], 'a department at more than one site')
  assert.match(plan({ dynamic: true, rule_json: {} }).skip, /everyone in the company/)
})

test("a 1.0 conversation keeps its people, name and owner", () => {
  const at = minute => `2025-07-01T10:0${minute}:00Z`
  const names = { a: 'Ann', b: 'Bo', c: 'Cy', d: 'Di' }
  const plan = (thread, people, logins = 'abcd') => map.planConversation(thread, people.map(([user_id, role], index) => ({ user_id, role, joined_at: at(index) })), id => names[id], id => logins.includes(id))

  assert.deepEqual(plan({ thread_type: 'DIRECT', title: null }, [['b'], ['a']]), { type: 'direct', title: null, description: null, pair: ['a', 'b'], ownerId: null, cut: false })
  assert.deepEqual(Object.values(plan({ thread_type: 'DIRECT' }, [['a'], ['b']], 'a')).slice(0, 4), ['direct', 'Bo', null, null], 'named after who has no login')
  assert.deepEqual(Object.values(plan({ thread_type: 'CHANNEL', title: ' Night  shift ', description: 'x' }, [['a', 'MEMBER'], ['b', 'OWNER']])), ['group', 'Night shift', 'x', null, 'b', false])
  assert.deepEqual([plan({ thread_type: 'GROUP' }, [['a'], ['b'], ['c'], ['d']]).title, plan({ thread_type: 'GROUP' }, [['a', 'OWNER']], '').ownerId], ['Ann, Bo, Cy +1', null])
  assert.equal(plan({ thread_type: 'GROUP', title: 'x'.repeat(121) }, [['a']]).cut, true)
})

test('messages stay in order, unread ones stay unread, and only web links are links', () => {
  const message = (id, minute, sender_user_id, extra) => ({ id, thread_id: 't', sender_user_id, created_at: `2025-07-01T10:0${minute}:00Z`, ...extra })
  const messages = map.inSendOrder([message('m3', 2, 'a'), message('m2', 1, 'b'), message('m1', 1, 'a')])
  const read = (user, at) => map.readUpTo(messages, user, new Map([['t', at]]))

  assert.deepEqual(messages.map(row => row.id), ['m1', 'm2', 'm3'])
  assert.deepEqual([read('b', '2025-07-01T10:01:00Z'), read('b', null), read('a', '2025-07-01T10:00:00Z'), read('b', '2025-07-01T10:05:00Z')], [2, 0, 1, 3])
  assert.equal(map.readUpTo([message('m1', 1, 'a', { deleted_at: 'x' })], 'b', new Map()), 1, "a deleted message isn't unread")
  const link = (link_url, link_title = link_url) => ({ attachment_type: 'LINK', link_url, link_title })

  assert.deepEqual(map.messageLinks([link('https://a.test/x'), link('https://a.test/x'), link('javascript:alert(1)'), link('https://b.test', 'Site B'), { attachment_type: 'IMAGE' }]), {
    links: ['https://a.test/x', 'https://b.test'],
    titles: [{ url: 'https://b.test', title: 'Site B', description: '' }]
  })
  assert.deepEqual([map.repliedTo({ metadata_json: { replyTo: { messageId: 'm1' } } }), map.repliedTo({ metadata_json: {} })], ['m1', null])
})

test('a task: status, priority, the end of its due day, and what 2.0 has no place for', () => {
  const context = { timeZone: 'America/Chicago', assigneeCopied: true, departmentName: null, divisionCopied: true }
  const row = { title: ' Fix guard ', status: 'acknowledged', due_date: '2026-07-01', created_at: '2026-06-01T00:00:00Z', updated_at: '2026-06-02T00:00:00Z', source_payload: { priority: 'High', createdByUserId: 'u1' } }
  const mapped = map.mapTask(row, context)

  assert.deepEqual([mapped.task.title, mapped.task.status, mapped.task.priority, mapped.task.due_at, mapped.task.completed_at, mapped.acknowledged, mapped.createdBy], ['Fix guard', 'open', 'high', '2026-07-02T04:59:00.000Z', null, true, 'u1'])
  const done = map.mapTask({ ...row, status: 'COMPLETED', completed_at: null }, context)

  assert.deepEqual([done.task.status, done.task.completed_at], ['completed', '2026-06-02T00:00:00.000Z'])
  assert.equal(map.mapTask({ ...row, status: 'In Progress' }, context).task.status, 'in_progress')
  assert.equal(map.mapTask({ ...row, status: 'cancelled', completed_at: '2026-06-02T00:00:00Z' }, context).task.completed_at, null)
  const odd = map.mapTask({ created_at: row.created_at, status: 'Parked', assignee_personnel_id: 'p', source_payload: { priority: 'P1', assigneeName: 'Lee', deadlineDate: '2026-01-05', divisionName: 'Rail' } }, { ...context, assigneeCopied: false, departmentName: 'Milling', divisionCopied: false })

  assert.deepEqual([odd.task.title, odd.task.status, odd.task.priority, odd.task.due_at], ['Task from Forge 1.0', 'open', 'normal', '2026-01-06T05:59:00.000Z'])
  assert.equal(odd.task.description, 'Assigned in 1.0 to: Lee\n\nDepartment in 1.0: Milling\n\nDivision in 1.0: Rail')
  assert.equal(odd.notes.length, 3)
})

test("a task's history reads as 2.0's does", () => {
  const entry = (action, detail_json = {}) => ({ action, detail_json, created_at: '2026-06-01T00:00:00Z' })

  assert.equal(map.taskActivityItem(entry('checklist.done', { itemId: 'i1' })), 'i1')
  assert.deepEqual(map.mapTaskActivity(entry('subtask.done', { subtaskId: 's1' }), 'Order parts'), { activity_type: 'subtask_done', message: 'Subtask done: Order parts.', created_at: '2026-06-01T00:00:00.000Z' })
  assert.equal(map.mapTaskActivity(entry('task.snooze'), null).message, 'In 1.0: task snooze.')
})

test('a safety program record: fields 1.0 shows, words for its codes, and every other field as a line', () => {
  const mapped = map.mapSafetyRecord({
    title: ' Bridge  crane lift ', status: 'IN_REVIEW', record_date: '2026-05-01', created_at: '2026-05-01T00:00:00Z', updated_at: '2026-05-02T00:00:00Z',
    source_payload: JSON.stringify({ title: 'x', category: 'liftPlans', locationText: 'Bay 2', workerName: 'Lee', siteId: 's', loadWeightLb: 4000, tandem: false, notes: '', details: { crew: ['Ann', 'Bo'], points: [{ radius: 10 }, { radius: 20 }] }, checkedAt: { _seconds: 1770000000, _nanoseconds: 0 } })
  }, 'America/Chicago')

  assert.equal(mapped.deleted, false)
  assert.deepEqual([mapped.fields.title, mapped.fields.category, mapped.fields.status, mapped.fields.location_text, mapped.fields.person_name], ['Bridge crane lift', 'Lift plans', 'In review', 'Bay 2', 'Lee'])
  assert.deepEqual(mapped.details, [
    { label: 'Checked at', value: new Date(1770000000000).toISOString() },
    { label: 'Details: Crew', value: 'Ann, Bo' },
    { label: 'Details: Points 1: Radius', value: '10' },
    { label: 'Details: Points 2: Radius', value: '20' },
    { label: 'Load weight lb', value: '4000' },
    { label: 'Tandem', value: 'No' }
  ])
  assert.deepEqual(mapped.notes, [])
  assert.match(mapped.searchText, /bay 2 lee .*4000/)
  assert.equal(map.mapSafetyRecord({ status: 'ARCHIVED' }, 'UTC').deleted, true)
  assert.equal(map.mapSafetyRecord({ status: 'DRAFT', source_payload: { unitNumber: 'FL-7' } }, 'UTC').fields.title, 'FL-7')
})

test("1.0's starter library is told by both its marks, and only while nobody has used the record", () => {
  const seed = { reportedBy: 'JSA Library Seed', notes: 'Seed v1', category: 'jsas', siteId: '', workerName: null }
  const starter = (payload, row = {}) => map.isStarterRecord({ title: 'Lathe chuck guard use', status: 'COMPLIANT', source_payload: payload, ...row })

  assert.equal(starter(seed), true)
  assert.equal(starter(JSON.stringify(seed)), true, 'a payload stored as text')
  assert.equal(starter({ ...seed, reportedBy: 'Dana Ray' }), false)
  assert.equal(starter({ ...seed, notes: 'Checked by the crew' }), false)
  assert.equal(starter({}), false)
  assert.equal(starter(seed, { site_id: 's1' }), false, 'given a site')
  assert.equal(starter(seed, { personnel_id: 'p1' }), false, 'given a person')
  assert.equal(starter({ ...seed, locationText: 'Bay 2' }), false, 'given a typed location')
  assert.equal(starter(seed, { created_at: '2026-08-13T10:00:00Z', updated_at: '2026-08-13T10:00:00Z' }), true)
  assert.equal(starter(seed, { created_at: '2026-08-13T10:00:00Z', updated_at: '2026-08-14T10:00:00Z' }), false, 'changed since')
})

test("an emergency response record's type is its category, and its date the company's day it was activated", () => {
  const read = payload => map.mapSafetyRecord({ title: 'Leak', status: 'CLOSED', response_type: 'SPILL_RESPONSE', activated_at: '2026-05-05T03:30:00Z', source_payload: payload }, 'America/Chicago')

  assert.deepEqual([read({}).fields.category, read({}).fields.record_date, read({}).details], ['Spill response', '2026-05-04', []])
  assert.equal(read({ category: 'drills' }).fields.category, 'Drills')
  assert.deepEqual(read({ category: 'drills' }).details, [{ label: 'Response type', value: 'Spill response' }])
  assert.deepEqual(read({ category: 'drills', responseType: 'x' }).details, [{ label: 'Response type', value: 'x' }])
  assert.equal(map.mapSafetyRecord({ title: 'T', status: 'OPEN' }, 'UTC').fields.record_date, null)
})

test("who was hurt, and a contractor's tax and bank numbers, are left out", () => {
  const { details, left } = map.recordDetails({ injuredPersons: ['Ann'], patientName: 'Bo', casualties: 1, taxId: '12-3', ein: '4', bankAccount: '5', routingNumber: '6', routing: 'Gate 2', protein: 'soy', embankment: 'North' })

  assert.deepEqual([details, left.private], [[{ label: 'Embankment', value: 'North' }, { label: 'Protein', value: 'soy' }, { label: 'Routing', value: 'Gate 2' }], 7])
})

test("a safety program record's files are listed apart; its secrets and private fields are counted, never copied or named", () => {
  const mapped = map.mapSafetyRecord({
    title: 'T', status: 'OPEN',
    source_payload: { photo: 'data:image/png;base64,AAAA', files: ['https://firebasestorage.googleapis.com/x?token=t', 'https://example.com/manual'], accessToken: 'tok-9', dateOfBirth: '1980-01-01', driverLicenseNumber: 'D1', medicalNotes: 'asthma', sensitive: {}, pinCode: '1234', spinningParts: 'Yes', licensePlate: 'ABC', shippingPin: null }
  }, 'UTC')

  assert.deepEqual(mapped.details, [{ label: 'Files', value: 'https://example.com/manual' }, { label: 'License plate', value: 'ABC' }, { label: 'Spinning parts', value: 'Yes' }])
  assert.deepEqual(mapped.notes.map(note => note.slice(0, 9)), ['5 private'])
  assert.deepEqual(mapped.files, [{ label: 'Files', entry: 'https://firebasestorage.googleapis.com/x?token=t' }, { label: 'Photo', entry: 'data:image/png;base64,AAAA' }])
  assert.doesNotMatch(JSON.stringify(mapped), /asthma|1980|D1|1234|tok-9/)
  assert.deepEqual(map.safetyRecordSnapshot({ id: 'a', source_payload: { medicalNotes: 'x' } }), { id: 'a' })
  assert.equal(map.recordDetails({ long: 'x'.repeat(5000) }).left.cut, 1)
})

test("a record's file entries: found where they are, their other fields kept, and one with a private name left out", () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const { details, files, left } = map.recordDetails({
    attachments: [
      { id: 'a', fileName: 'plan.pdf', contentType: 'application/pdf', dataUrl: 'data:application/pdf;base64,AAAA', caption: 'Rigging' },
      { fileName: 'stored.pdf', objectKey: 'tenants/t/x.pdf', sizeBytes: 9 },
      { documentId: id, fileName: 'doc.pdf' },
      { fileName: 'Patient list.pdf', url: 'gs://b/x.pdf' },
      { documentId: id, note: 'Only a number' },
      { key: 'Bay', value: '2' }
    ],
    medicalFile: { dataUrl: 'data:image/png;base64,AAAA' }
  })

  assert.deepEqual(files.map(file => [file.label, file.entry.fileName]), [['Attachments 1', 'plan.pdf'], ['Attachments 2', 'stored.pdf'], ['Attachments 3', 'doc.pdf']])
  assert.deepEqual([details.map(item => `${item.label}: ${item.value}`), left], [['Attachments 1: Caption: Rigging', `Attachments 5: Document id: ${id}`, 'Attachments 5: Note: Only a number', 'Attachments 6: Key: Bay', 'Attachments 6: Value: 2'], { private: 2, cut: 0 }])
  assert.equal(map.recordFileAddress({ url: 'gs://app/business-1/a b.pdf' }), 'https://firebasestorage.googleapis.com/v0/b/app/o/business-1%2Fa%20b.pdf')
  assert.deepEqual(map.firebaseFile(map.recordFileAddress('gs://app/files/business-1/a b.pdf'), 't'), { business: 'business-1', key: 'tenants/t/files/t/a b.pdf' })
  assert.equal(map.decodeRecordFile('data:application/pdf;base64,' + Buffer.from('%PDF-1.4').toString('base64')).contentType, 'application/pdf')
  assert.match(map.decodeRecordFile('data:application/pdf;base64,AAAA').error, /aren't a PDF/)
  assert.match(map.decodeRecordFile('data:text/html;base64,AAAA').error, /isn't an image type/)
})

test("1.0's attachments: the case a file is on, and its name, type and size", () => {
  const cases = [{ id: 'c1', source_document_id: 'fb1' }, { id: 'c2', source_payload: { id: 'fb2' } }, { id: 'c3', source_document_id: 'same' }, { id: 'c4', source_document_id: 'same' }]
  const references = map.caseReferences(cases)
  const on = row => map.attachmentCase(row, references)

  assert.deepEqual([on({ entity_id: 'c1' }), on({ source_payload: { caseId: 'fb2' } }), on({ storage_key: 'tenants/t/claims/fb1/x.pdf' }), on({ source_payload: { caseId: 'same' } }), on({ storage_key: 'tenants/t/fb1' })], ['c1', 'c2', 'c1', null, null])
  assert.deepEqual([map.isCaseAttachment({ source_collection: 'workersCompDocuments' }), map.isCaseAttachment({ source_collection: 'certificate_image_library' })], [true, false])
  assert.deepEqual(map.attachmentFile({ storage_key: 'tenants/t/a/scan.PDF', size_bytes: 0 }), { key: 'tenants/t/a/scan.PDF', fileName: 'scan.PDF', contentType: 'application/pdf', size: null })
  assert.deepEqual(map.attachmentFile({ storage_key: 'k', original_filename: 'x', content_type: 'pdf', size_bytes: 0 }, { size: 12, contentType: 'image/png' }), { key: 'k', fileName: 'x', contentType: 'image/png', size: 12 })
  assert.doesNotMatch(JSON.stringify(map.attachmentSnapshot({ id: 'a', original_filename: 'surgery.pdf', source_payload: { note: 'surgery' } })), /surgery/)
})

test('a lockout: who, what and when, in the order it happened, with its steps', () => {
  const read = (row, extra = {}) => map.mapLotoLockout(row, { timeZone: 'America/Chicago', userName: id => ({ u1: 'Dana Reyes' })[id], ...extra })
  const mapped = read(
    {
      title: 'LOTO-7 lockout', status: 'CLOSED', notes: 'Column note', created_at: '2026-05-05T03:30:00Z', updated_at: '2026-05-05T05:00:00Z',
      source_payload: {
        authorizedEmployee: 'Lee', workerName: 'Lee', procedureNumber: 'LOTO-7', issuedAt: '2026-05-05T03:30:00Z', issuedByUserId: 'u1', verifiedAt: '2026-05-05T03:45:00Z', verifiedByUserId: 'gone', tryStartCompleted: 'true', notes: 'Shift 2', shift: 'Night',
        steps: [{ id: 's2', stepNumber: 2, stepPhase: 'ISOLATION', instruction: 'Lock it', isVerification: false }, { id: 's1', stepNumber: 1, stepPhase: null, instruction: 'Stop it' }],
        isolationPoints: [{ id: 'p', label: 'Breaker', locationDescription: 'MCC-2', isolationMethod: null, sortOrder: 0 }]
      }
    },
    { procedure: { procedure_number: 'LOTO-7', title: 'Pump 3' }, equipment: { name: 'Pump 3' } }
  )

  assert.deepEqual([mapped.fields.record_date, mapped.fields.person_name, mapped.fields.status, mapped.notes], ['2026-05-04', 'Lee', 'Closed', []])
  assert.deepEqual(mapped.details.map(item => `${item.label}: ${item.value}`), [
    'Procedure: LOTO-7 · Pump 3', 'Equipment: Pump 3', 'Authorized employee: Lee', 'Issued: May 4, 2026, 10:30 PM by Dana Reyes', 'Verified: May 4, 2026, 10:45 PM', 'Try start done: Yes', 'Notes: Shift 2', 'Notes: Column note',
    'Isolation points: 1. Breaker, MCC-2', 'Steps: 1. Stop it\n2. Isolation: Lock it', 'Shift: Night'
  ])
  assert.match(mapped.searchText, /night/)
})

test('a lockout from an import: details read where they are, unknown lists field by field, and long steps kept whole', () => {
  const read = (payload, row = {}) => map.mapLotoLockout({ title: '', status: 'OPEN', worker_name: 'Kim', source_payload: payload, ...row }, { timeZone: 'UTC', userName: () => null })
  const mapped = read({ details: { equipmentName: 'Press', zeroEnergyConfirmed: false, crew: 'B' }, energySources: [{ type: 'Air', psi: 90 }] })

  assert.deepEqual(mapped.details.map(item => `${item.label}: ${item.value}`), ['Equipment: Press', 'Authorized employee: Kim', 'Zero energy confirmed: No', 'Details: Crew: B', 'Energy sources 1: Psi: 90', 'Energy sources 1: Type: Air'])
  assert.deepEqual([mapped.fields.title, mapped.fields.record_date, mapped.notes.length], ['Lockout from Forge 1.0', null, 1])
  assert.match(mapped.notes[0], /1\.0 can't close/)
  const steps = read({ steps: Array.from({ length: 60 }, (_, index) => ({ stepNumber: index + 1, instruction: 'x'.repeat(150) })) }, { status: 'CLOSED' })

  assert.deepEqual([steps.notes, steps.details.filter(item => item.label === 'Steps').map(item => item.value.split('\n').length).reduce((a, b) => a + b)], [[], 60])
  assert.deepEqual(['ISSUED', 'verified', 'CLOSED', 'OPEN'].map(status => map.lockoutOpen({ status })), [true, true, false, false])
})

test('personnel: the company\'s shared address is nobody\'s email', () => {
  const people = [
    { display_name: 'A One', company_email: 'Info@mill.test' },
    { display_name: 'B Two', company_email: ' info@mill.test ', email: 'b@home.test' },
    { display_name: 'C Three', company_email: 'c@mill.test' },
    { display_name: 'D Four', email: 'INFO@mill.test', company_email: 'd@mill.test' }
  ]
  const sharedEmails = map.sharedCompanyEmails(people)
  const refs = { locationId: null, divisionId: null, departmentId: null, positionId: null, authUserId: null, sharedEmails }

  assert.deepEqual([...sharedEmails], ['info@mill.test'])
  assert.deepEqual(people.map(person => map.mapPersonnel(person, refs).personnel.email), [null, 'b@home.test', null, null])
  assert.deepEqual(people.map(person => map.mapPersonnel(person, refs).personnel.work_email), [null, null, 'c@mill.test', 'd@mill.test'])
})

test("personnel: a blank detail is read from 1.0's payload, as 1.0 shows it", () => {
  const refs = { locationId: null, divisionId: null, departmentId: null, positionId: null, authUserId: null, sharedEmails: new Set() }
  const sensitive = person => map.mapPersonnel({ display_name: 'A One', ...person }, refs).sensitive
  const source_payload = { dateOfBirth: '1990-05-06', gender: 'Female', address: '4 Test Rd', city: 'Testville', state: 'AR', zipCode: '72000' }
  const filled = sensitive({ source_payload })

  assert.deepEqual([filled.date_of_birth, filled.address_line1, filled.city, filled.state_region, filled.postal_code], ['1990-05-06', '4 Test Rd', 'Testville', 'AR', '72000'])
  assert.equal(filled.sex, sensitive({ gender: 'Female' }).sex)
  assert.equal(sensitive({ source_payload, street: '5 Column St' }).address_line1, '5 Column St', 'the column wins')
  assert.equal(sensitive({ source_payload: { dob: '2999-01-01' } })?.date_of_birth ?? null, null, 'no birthday in the future')
})

// ---- Help Desk tickets (port slice 48) ------------------------------------------------------------------------------
const TICKET = {
  ticket_number: 'SUP-2026-000123', product_code: 'FORGE_RMS', product_area: 'QR_CODES', request_type: 'HOW_DO_I', subject: 'Scanner stuck', description: 'It never finishes loading.',
  requester_name: 'Dana', requester_email: 'dana@mill.test', priority: 'P2_HIGH', status: 'IN_PROGRESS', source: 'MOBILE', customer_reported_severity: 'P1_CRITICAL',
  created_at: '2026-03-01T10:00:00+00:00', updated_at: '2026-03-02T10:00:00+00:00', resolved_at: '2026-03-01T12:00:00+00:00', closed_at: null
}

test('tickets: codes, dates and what a finished one needs', () => {
  const open = map.mapTicket(TICKET)

  assert.deepEqual([open.productKey, open.categoryKey, open.areaKey, open.notes], ['forge_responder', 'how_do_i', 'qr_codes', []])
  assert.deepEqual([open.ticket.priority, open.ticket.status, open.ticket.source, open.ticket.customer_reported_severity], ['p2_high', 'in_progress', 'mobile', 'p1_critical'])
  assert.deepEqual([open.ticket.resolved_at, open.ticket.closed_at, open.ticket.resolution_summary, open.ticket.sla_state], [null, null, null, 'on_track'], 'an open ticket keeps no old resolved date')

  const closed = map.mapTicket({ ...TICKET, status: 'CLOSED', disposition: 'BUG_CONFIRMED', resolved_at: null }).ticket

  assert.deepEqual([closed.closed_at, closed.resolved_at, closed.disposition, closed.sla_state], ['2026-03-02T10:00:00.000Z', '2026-03-02T10:00:00.000Z', 'bug_confirmed', 'completed'])
  assert.match(closed.resolution_summary, /^Closed in Forge 1\.0/)
  assert.doesNotMatch(closed.resolution_summary, /bug/i, "1.0 didn't show customers the disposition")

  const odd = map.mapTicket({ ...TICKET, status: 'PARKED', disposition: 'LOST', priority: 'P9', related_entity_type: 'incident', subject: 'x'.repeat(300), description: 'y'.repeat(20000) })

  assert.deepEqual([odd.ticket.status, odd.ticket.disposition, odd.ticket.priority, odd.ticket.subject.length, odd.ticket.description.length, odd.notes.length], ['new', null, 'p3_normal', 300, 20000, 3])
  assert.doesNotMatch(odd.notes.join(), /xxx|yyy/)
})

test('tickets: numbers both versions could have given', () => {
  assert.deepEqual(map.ticketNumberParts('SUP-2026-000123'), { number: 'SUP-2026-000123', year: 2026, sequence: 123 })
  assert.deepEqual(['SUP-26-1', 'TCK-2026-000001', '', null].map(map.ticketNumberParts), [null, null, null, null])
})

test('tickets: the browser it came from, without what an address can carry', () => {
  const context = map.mapTicketContext({ ...TICKET, technical_context: { url: 'https://x.test/scan?token=abc#id', route: '/scan?code=1', os: 'iOS', osVersion: '17', deviceType: 'Phone', viewportWidth: 390, viewportHeight: -1, isMobile: true, clientTimestamp: 'never' } })

  assert.deepEqual([context.page_url, context.route, context.os_name, context.device_type], ['https://x.test/scan', '/scan', 'iOS 17', 'unknown'])
  assert.deepEqual([context.viewport_width, context.viewport_height, context.is_mobile, context.client_timestamp], [390, null, true, null])
  assert.equal(map.mapTicketContext({ ...TICKET, technical_context: {} }), null)
})

test('tickets: nothing 1.0 kept from the customer becomes public', () => {
  const read = (message_type, author_type, is_internal) => {
    const mapped = map.mapTicketMessage({ body: 'Words', message_type, author_type, is_internal, created_at: TICKET.created_at })

    return [mapped.author_kind, mapped.visibility, mapped.message_type].join('|')
  }

  assert.equal(read('CUSTOMER_MESSAGE', 'CUSTOMER', false), 'customer|public|customer_message')
  assert.equal(read('SUPPORT_REPLY', 'SUPPORT', false), 'forge|public|support_reply')
  assert.equal(read('INTERNAL_NOTE', 'SUPPORT', true), 'forge|internal|internal_note')
  assert.equal(read('INTERNAL_NOTE', 'SUPPORT', false), 'forge|internal|internal_note')
  assert.equal(read('AI_DRAFT', 'SYSTEM', false), 'forge|internal|ai_draft')
  assert.equal(read('SUPPORT_REPLY', 'SUPPORT', true), 'forge|internal|internal_note')
  assert.equal(read('SYSTEM_EVENT', 'SYSTEM', false), 'forge|internal|internal_note')
  assert.equal(map.mapTicketMessage({ body: ' ', message_type: 'SUPPORT_REPLY' }), null)
})

test('tickets: history and tags', () => {
  const event = (event_type, from_value, to_value, more = {}) => map.mapTicketEvent({ event_type, from_value, to_value, actor_type: 'SUPPORT', is_internal: false, created_at: TICKET.created_at, ...more })
  const resolved = event('RESOLVED', 'IN_PROGRESS', 'RESOLVED')

  assert.deepEqual([resolved.event.event_type, resolved.event.to_value, resolved.status, resolved.actorType], ['status_changed', 'resolved', { from: 'in_progress', to: 'resolved' }, 'staff'])
  assert.deepEqual(event('PRIORITY_CHANGED', 'P3_NORMAL', 'P1_CRITICAL', { is_internal: true }).priority, { from: 'p3_normal', to: 'p1_critical' })
  const assigned = event('REASSIGNED', 'Ann', 'Bo', { is_internal: true })

  assert.deepEqual([assigned.event.detail, assigned.event.from_value, assigned.event.visibility, assigned.status], ['Ann → Bo', null, 'internal', null])
  assert.deepEqual(map.mapTicketTag({ slug: 'Known Issue!', label: 'Known issue' }), { slug: 'known-issue', label: 'Known issue' })
  assert.equal(map.mapTicketTag({ slug: '!!', label: '?' }), null)
})
