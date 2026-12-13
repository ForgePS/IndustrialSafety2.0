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

  // Where OSHA cases nothing places go: skip, a 2.0 location, or a 1.0 site.
  assert.deepEqual(map.checkMapping({ ...good, oshaUnplaced: { pending: 'skip', recordable: 'site:site-1', notRecordable: 'loc-1' } }, known), [])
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
