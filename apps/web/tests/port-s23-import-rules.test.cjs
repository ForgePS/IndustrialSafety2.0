/**
 * Port slice 23 (Import Center): unit tests for src/lib/forgeImportRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s23-import-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeImportRules.ts'))

test('headers map by key, label, alias and saved mapping, once per field', () => {
  const { mapping, missing, unmapped } = rules.mapImportHeaders('personnel', ['First Name', 'Surname', 'Emp #', 'E-mail Address', 'Site', 'Favourite colour', 'First'])

  assert.equal(mapping['First Name'], 'first_name')
  assert.equal(mapping.Surname, 'last_name')
  assert.equal(mapping['E-mail Address'], 'email')
  assert.equal(mapping.Site, 'location')
  assert.equal(mapping.First, null, 'first_name is already taken by an earlier column')
  assert.deepEqual(missing, [])
  assert.ok(unmapped.includes('Favourite colour'))
  assert.equal(mapping['Emp #'], null, '"emp" alone is not an alias')

  const saved = rules.mapImportHeaders('personnel', ['Emp #', 'First Name', 'Surname'], { 'Emp #': 'employee_number', 'First Name': null })

  assert.equal(saved.mapping['Emp #'], 'employee_number')
  assert.equal(saved.mapping['First Name'], null, 'a saved "not imported" wins over the alias')
  assert.deepEqual(saved.missing, ['First name'])
})

test('1.0 sanitation chemical columns map onto the catalog', () => {
  const headers = ['name', 'manufacturer', 'intended_use', 'approved_areas', 'restricted_areas', 'ppe_required', 'status']
  const { mapping } = rules.mapImportHeaders('chemicals', headers)

  assert.deepEqual(mapping, {
    name: 'product_name',
    manufacturer: 'manufacturer',
    intended_use: 'intended_use',
    approved_areas: 'approved_locations',
    restricted_areas: 'conditions',
    ppe_required: 'ppe',
    status: 'status'
  })
  const row = rules.mapImportRow('chemicals', headers, ['Quat Sanitizer', 'Acme', 'Food contact surfaces', '["Plant A","Plant B"]', 'Not near ovens', '["Goggles","Nitrile gloves"]', 'APPROVED'], mapping, 2)

  assert.deepEqual(row.problems, [])
  assert.deepEqual(row.mapped.approved_locations, ['Plant A', 'Plant B'])
  assert.deepEqual(row.mapped.ppe, ['Goggles', 'Nitrile gloves'])
  assert.equal(row.mapped.status, 'approved')
})

test('cells are cleaned and checked by kind', () => {
  const headers = ['Employee number', 'Course', 'Completed on', 'Expires on', 'Score', 'Result']
  const { mapping } = rules.mapImportHeaders('training_completions', headers)
  const good = rules.mapImportRow('training_completions', headers, ['E100', 'Forklift', '3/1/2026', '2029-03-01', '95', 'Pass'], mapping, 2)

  assert.deepEqual(good.problems, [])
  assert.equal(good.mapped.completed_at, '2026-03-01')
  assert.equal(good.mapped.score, 95)
  assert.equal(good.mapped.result, 'passed')

  const bad = rules.mapImportRow('training_completions', headers, ['', 'Forklift', 'yesterday', '2020-01-01', '120', 'maybe'], mapping, 3)

  assert.ok(bad.problems.includes('Completed on "yesterday" isn\'t a date.'))
  assert.ok(bad.problems.includes('Give the employee number or email of the person trained.'))
  assert.ok(bad.problems.includes('Score is a percentage (0–100).'))
  assert.ok(bad.problems.some(problem => problem.startsWith('Result "maybe"')))
  assert.ok(!bad.problems.includes('Completed on is required.'), 'one problem per field')

  const loc = rules.mapImportRow('locations', ['Name', 'Country'], ['Plant', 'usa'], { Name: 'name', Country: 'country_code' }, 2)

  assert.ok(loc.problems.includes('Country should be a two-letter code, for example US.'))

  const box = rules.mapImportRow('chemical_containers', ['Product', 'Site', 'Area', 'Size', 'UOM'], ['Acetone', 'Plant', 'Paint room', '5', 'Gallons'], rules.mapImportHeaders('chemical_containers', ['Product', 'Site', 'Area', 'Size', 'UOM']).mapping, 2)

  assert.deepEqual(box.problems, [])
  assert.equal(box.mapped.unit, 'gal')
  assert.equal(box.mapped.container_count, 1)
})

test('mapping problems', () => {
  assert.deepEqual(rules.mappingProblems('locations', { A: 'name', B: 'name' }), ['Name is mapped from more than one column.'])
  assert.ok(rules.mappingProblems('training_completions', { A: 'course', B: 'completed_at' }).includes('Map a column to Employee number or Email so each record finds its person.'))
  assert.deepEqual(rules.mappingProblems('positions', {}), ['Map a column to Name.'])
})

test('match keys, in-file duplicates and the planned operation', () => {
  assert.deepEqual(rules.importMatchKeys('personnel', { employee_number: ' E1 ', email: 'A@x.com' }), ['emp:e1', 'email:a@x.com'])
  assert.deepEqual(rules.importMatchKeys('chemicals', { product_name: 'Acetone  ', manufacturer: 'ACME' }), ['chem:acetone|acme'])
  assert.deepEqual(rules.importMatchKeys('departments', { name: 'Ops' }), ['name:ops@'])

  const dups = rules.inFileDuplicates('personnel', [
    { rowNumber: 2, mapped: { employee_number: 'E1' } },
    { rowNumber: 3, mapped: { email: 'b@x.com' } },
    { rowNumber: 4, mapped: { employee_number: 'e1', email: 'c@x.com' } },
    { rowNumber: 5, mapped: { email: 'B@x.com' } }
  ])

  assert.deepEqual([...dups.entries()], [
    [4, 'Repeats row 2 of the file.'],
    [5, 'Repeats row 3 of the file.']
  ])
  assert.equal(rules.plannedOperation(false, 'skip', 'personnel'), 'create')
  assert.equal(rules.plannedOperation(true, 'skip', 'personnel'), 'skip')
  assert.equal(rules.plannedOperation(true, 'update', 'personnel'), 'update')
  assert.equal(rules.plannedOperation(true, 'update', 'training_completions'), 'skip')
})

test('an update patch never clears a value', () => {
  assert.deepEqual(rules.updatePatch({ a: 1, b: 'x', c: ['p'] }, { a: 1, b: '', c: [], d: 'new', e: null }), { d: 'new' })
  assert.deepEqual(rules.updatePatch({ c: ['p'] }, { c: ['p', 'q'] }), { c: ['p', 'q'] })
})

test('the job state machine mirrors the database', () => {
  const job = { status: 'validated', needs_approval: true, created_by: 'u1', to_create: 3, to_update: 0 }

  assert.equal(rules.importActionProblem(job, 'start', 'u1'), 'This import needs approval before it runs.')
  assert.equal(rules.importActionProblem(job, 'submit', 'u1'), null)
  assert.equal(rules.importActionProblem({ ...job, status: 'awaiting_approval' }, 'approve', 'u1'), 'Someone other than the person who uploaded the file must approve it.')
  assert.equal(rules.importActionProblem({ ...job, status: 'awaiting_approval' }, 'approve', 'u2'), null)
  assert.equal(rules.importActionProblem({ ...job, status: 'approved' }, 'start', 'u1'), null)
  assert.equal(rules.importActionProblem({ ...job, needs_approval: false, to_create: 0 }, 'start', 'u1'), 'There is nothing to import: every row has problems or is skipped.')
  assert.equal(rules.importActionProblem({ ...job, status: 'running' }, 'cancel', 'u1'), 'This import is running.')
  assert.equal(rules.importActionProblem({ ...job, needs_approval: false }, 'submit', 'u1'), 'This import is small enough to run without approval.')

  const now = new Date('2026-11-26T12:00:00Z')
  const done = { status: 'completed', completed_at: '2026-11-01T12:00:00Z' }

  assert.equal(rules.importActionProblem(done, 'rollback', 'u1', rules.DEFAULT_IMPORT_SETTINGS, now), null)
  assert.equal(rules.rollbackOpen({ ...done, completed_at: '2026-10-01T12:00:00Z' }, rules.DEFAULT_IMPORT_SETTINGS, now), false)
  assert.equal(rules.rollbackOpen({ ...done, status: 'rolled_back' }, rules.DEFAULT_IMPORT_SETTINGS, now), false)
  assert.equal(rules.needsApproval(100), true)
  assert.equal(rules.needsApproval(99), false)
  assert.equal(rules.IMPORT_STATUSES.length, 13)
  assert.equal(rules.IMPORT_STATUS_LABELS.quarantined, 'Quarantined')
  assert.equal(rules.SCAN_VERDICT_LABELS.overridden, 'Released after review')
  assert.equal(rules.scanPassed('overridden'), true)
  assert.equal(rules.scanPassed('failed'), false)
})

test('divisions map by name and code, and match on either across the company', () => {
  const headers = ['Division', 'Division code']
  const { mapping, missing } = rules.mapImportHeaders('divisions', headers)

  assert.deepEqual(mapping, { Division: 'name', 'Division code': 'code' })
  assert.deepEqual(missing, [])
  const rows = [['PARBOIL', 'PB'], ['parboil ', ''], ['', 'X']].map((cells, i) => rules.mapImportRow('divisions', headers, cells, mapping, i + 2))

  assert.deepEqual(rows[0].problems, [])
  assert.deepEqual(rules.importMatchKeys('divisions', rows[0].mapped), ['code:pb', 'name:parboil'])
  assert.deepEqual([...rules.inFileDuplicates('divisions', rows)], [[3, 'Repeats row 2 of the file.']])
  assert.ok(rows[2].problems.includes('Name is required.'))
  assert.equal(rules.IMPORT_TYPE_PERMISSION.divisions, 'personnel.configure')
  assert.equal(rules.importTemplateHeaders('divisions').join(','), 'Name,Code')
})

test('emergency contact relationship codes are written out; others are kept', () => {
  const words = { S: 'Spouse', DP: 'Domestic Partner', C: 'Child', A: 'Adopted Child', F: 'Friend', SC: 'Stepchild', P: 'Parent', B: 'Brother', SI: 'Sister', O: 'Other', OR: 'Other Relative', EC: 'Emergency Contact' }

  for (const [code, word] of Object.entries(words)) assert.equal(rules.relationshipName(code), word)
  assert.equal(rules.relationshipName(' dp '), 'Domestic Partner')
  assert.equal(rules.relationshipName('Neighbor'), 'Neighbor')
  const headers = ['First name', 'Last name', 'Employee number', 'Emergency contact 1 name', 'Emergency contact 1 relationship', 'Emergency contact 1 phone']
  const { mapping } = rules.mapImportHeaders('personnel', headers)
  const row = code => rules.mapImportRow('personnel', headers, ['Ann', 'Lee', '1', 'Bo Lee', code, '870-555-0101'], mapping, 2)

  assert.equal(row('P').mapped.emergency_1_relationship, 'Parent')
  assert.deepEqual(row('P').warnings, [])
  assert.equal(row('XX').mapped.emergency_1_relationship, 'XX')
  assert.deepEqual(row('XX').warnings, ['Emergency contact 1 relationship "XX" isn\'t a known code, so it is kept as written.'])
})

test('the email for people without one must be an address', () => {
  assert.deepEqual(rules.importSettingsProblems({ ...rules.DEFAULT_IMPORT_SETTINGS, default_personnel_email: 'info@example.com' }), [])
  assert.deepEqual(rules.importSettingsProblems({ ...rules.DEFAULT_IMPORT_SETTINGS, default_personnel_email: 'info' }), ["Email for people without one isn't an email address."])
})

test('settings, lists and labels', () => {
  assert.deepEqual(rules.importSettingsProblems(rules.DEFAULT_IMPORT_SETTINGS), [])
  assert.deepEqual(rules.importSettingsProblems({ approval_row_threshold: 0, rollback_days: 400, max_rows: 1.5 }).length, 3)
  assert.deepEqual(rules.parseListCell('a; b | c'), ['a', 'b', 'c'])
  assert.deepEqual(rules.parseListCell('[broken'), ['[broken'])
  assert.equal(rules.rowsLabel(1), '1 row')
  assert.equal(rules.importTemplateHeaders('positions').join(','), 'Name,Code,Department')
  assert.equal(rules.IMPORT_TYPES.length, 13) // slice 24c added warehouse racks and dock doors, 28d supply items and stock, then divisions
})

test('adapter helpers: PPE, units, labels and the rollback comparison', () => {
  assert.deepEqual(rules.ppeKeys(['Goggles', 'Nitrile gloves', 'Gloves', 'Face shield', 'Tyvek suit', 'Lucky hat']), { keys: ['goggles', 'chemical_gloves', 'gloves', 'face_shield', 'coveralls'], unknown: ['Lucky hat'] })
  assert.equal(rules.containerUnit('ml'), 'mL')
  assert.equal(rules.containerUnit('l'), 'L')
  assert.equal(rules.containerUnit('gal'), 'gal')
  const box = rules.mapImportRow('chemical_containers', ['Product', 'Site', 'Area', 'Size', 'UOM', 'Cabinet'], ['Acetone', 'Plant', 'Paint room', '5', 'L', 'Storage room'], rules.mapImportHeaders('chemical_containers', ['Product', 'Site', 'Area', 'Size', 'UOM', 'Cabinet']).mapping, 2)

  assert.equal(box.mapped.storage_type, 'inside_storage_room')
  assert.equal(rules.importRowLabel('personnel', { first_name: 'Ann', last_name: 'Lee', employee_number: 'E1' }, 2), 'Ann Lee · E1')
  assert.equal(rules.importRowLabel('locations', {}, 7), 'Row 7')
  assert.equal(rules.sameValue('5.0', 5), true)
  assert.equal(rules.sameValue(null, ''), true)
  assert.equal(rules.sameValue(['a'], ['a']), true)
  assert.deepEqual(rules.changedSince({ a: 1, b: 'x', c: null }, { a: '1', b: 'y', c: '' }, ['a', 'b', 'c']), ['b'])
})

test('every import type names its table and the permissions the app checks', () => {
  for (const type of rules.IMPORT_TYPES) {
    assert.ok(rules.IMPORT_TARGET_TABLE[type], type)
    assert.match(rules.IMPORT_TYPE_PERMISSION[type], /^[a-z_]+\.[a-z_.]+$/, type)
  }
  assert.equal(rules.IMPORT_TYPE_PERMISSION.personnel, 'personnel.create')
  assert.equal(rules.IMPORT_TYPE_PERMISSION.departments, 'personnel.configure')
  assert.equal(rules.IMPORT_TYPE_PERMISSION.locations, 'tenant.settings.manage')
  assert.equal(rules.IMPORT_TYPE_PERMISSION.vehicles, 'fleet.create')
  assert.equal(rules.IMPORT_UPDATE_PERMISSION.personnel, 'personnel.edit')
})

// Slice 23f: value matching and HR export columns.

test('an HR export maps Email 1, Title/Position, Division and Supervisor (a name, not an email)', () => {
  const headers = ['EMPLOYEE            NUMBER', 'FIRST               NAME', 'LAST                NAME', 'EMAIL 1', 'TITLE/POSITION', 'LOCATION', 'DIVISION', 'DEPARTMENT', 'SUPERVISOR']
  const { mapping } = rules.mapImportHeaders('personnel', headers)

  assert.equal(mapping['EMAIL 1'], 'email')
  assert.equal(mapping['TITLE/POSITION'], 'job_title')
  assert.equal(mapping.DIVISION, 'division')
  assert.equal(mapping.SUPERVISOR, 'supervisor')

  const row = rules.mapImportRow('personnel', headers, ['    1002', 'Ann', 'Lee', '', '', 'STUTTGART', 'PARBOIL', 'MILL', 'SMITH,JOHN A'], mapping, 2)

  assert.deepEqual(row.problems, [], 'a supervisor name is not an email problem')
  assert.equal(row.mapped.supervisor, 'SMITH,JOHN A')
  assert.equal(row.mapped.employee_number, '1002')
  assert.ok(rules.mappingProblems('personnel', { A: 'first_name', B: 'last_name', C: 'supervisor', D: 'supervisor_email' }).includes('Map Supervisor or Supervisor email, not both.'))
})

test('value keys read a department with its location and division', () => {
  const parboil = { location: 'STUTTGART', division: 'PARBOIL', department: 'MILL' }
  const white = { location: 'Stuttgart ', division: 'WHITE RICE MILL', department: 'mill' }

  assert.equal(rules.rowValueKey('location', parboil), 'stuttgart')
  assert.equal(rules.rowValueKey('location', white), 'stuttgart', 'case and spaces do not matter')
  assert.equal(rules.rowValueKey('department', parboil), 'stuttgart|parboil|mill')
  assert.notEqual(rules.rowValueKey('department', parboil), rules.rowValueKey('department', white))
  assert.equal(rules.rowValueKey('department', { location: 'X' }), null, 'no department, no key')
  assert.equal(rules.rowValueKey('department', { department: 'A|B' }), '||a b', 'a | in a value cannot fake another key')
})

test('value maps keep known fields, record ids and blanks only', () => {
  const id = '71b85ecf-f7aa-4bc3-a9a7-7f8ba416a00d'
  const maps = rules.cleanValueMaps({ location: { stuttgart: id, dixie: '', bad: 'not-an-id', num: 5 }, department: [], vehicles: { a: id } })

  assert.deepEqual(maps, { location: { stuttgart: id, dixie: '' } })
  assert.deepEqual(rules.cleanValueMaps(null), {})
  assert.equal(rules.valueMatchFor(maps, 'location', 'stuttgart'), id)
  assert.equal(rules.valueMatchFor(maps, 'location', 'dixie'), null, 'blank means leave it blank')
  assert.equal(rules.valueMatchFor(maps, 'location', 'wynne'), undefined, 'not chosen')
  assert.equal(rules.valueMatchFor(maps, 'location', 'constructor'), undefined, 'not an inherited key')
  assert.equal(rules.valueMatchFor(maps, 'location', null), undefined)
})

test('person name keys read "Last, First M" and "First Last"', () => {
  assert.deepEqual(rules.personNameKeys('SMITH,JOHN A'), ['john smith', 'john a smith'])
  assert.deepEqual(rules.personNameKeys('Smith, John A.'), ['john smith', 'john a smith'])
  assert.deepEqual(rules.personNameKeys('John Smith'), ['john smith', 'john smith'])
  assert.deepEqual(rules.personNameKeys('Smith'), [])
  assert.deepEqual(rules.personNameKeys(''), [])
})

test('repeated headings are numbered, not refused', () => {
  assert.deepEqual(rules.uniqueHeaders(['Name', 'Contact', 'contact', 'Contact', '', '']), ['Name', 'Contact', 'contact (2)', 'Contact (3)', '', ''])
  assert.deepEqual(rules.uniqueHeaders(['A', 'A (2)', 'A']), ['A', 'A (2)', 'A (3)'])
})

test('employee numbers match by key, as the database does', () => {
  // A file number of "1002" is the person on file as "EMP-1002" (forge_employee_number_key).
  assert.deepEqual(rules.importMatchKeys('personnel', { employee_number: '1002' }), ['emp:1002'])
  assert.deepEqual(rules.importMatchKeys('personnel', { employee_number: 'EMP-1002' }), ['emp:1002'])
  assert.deepEqual(rules.importMatchKeys('personnel', { employee_number: 'emp 0042', email: 'A@B.COM' }), ['emp:42', 'email:a@b.com'])
  assert.deepEqual(rules.importMatchKeys('personnel', { employee_number: 1002 }), ['emp:1002'])
  assert.deepEqual(rules.importMatchKeys('personnel', { employee_number: 'EMP-' }), [], 'a bare prefix is no number')
})

test('an update keeps the employee number as written on file when only its format differs', () => {
  assert.deepEqual(rules.updatePatch({ employee_number: 'EMP-1002', job_title: 'Clerk' }, { employee_number: '1002', job_title: 'Clerk' }), {})
  assert.deepEqual(rules.updatePatch({ employee_number: 'EMP-1002' }, { employee_number: '1003' }), { employee_number: '1003' })
  assert.deepEqual(rules.updatePatch({ employee_number: null }, { employee_number: '1002' }), { employee_number: '1002' })
})

test('supervisor names drop a suffix wherever it stands', () => {
  assert.deepEqual(rules.personNameKeys('PONDER,JR,RAYMOND R'), ['raymond ponder', 'raymond r ponder'])
  assert.deepEqual(rules.personNameKeys('Ponder Jr., Raymond'), ['raymond ponder', 'raymond ponder'])
  assert.deepEqual(rules.personNameKeys('Smith, John III'), ['john smith', 'john smith'])
  assert.deepEqual(rules.personNameKeys('Raymond Ponder Sr.'), ['raymond ponder', 'raymond ponder'])
  assert.deepEqual(rules.personNameKeys('PONDER,JR'), [], 'a suffix is no first name')
  assert.equal(rules.withoutNameSuffix('ponder jr'), 'ponder')
  assert.equal(rules.withoutNameSuffix('junior'), 'junior')
})

// Every column of an HR employee export has a field.

const HR_HEADERS = [
  'EMPLOYEE            NUMBER', 'FIRST               NAME', 'MIDDLE INIT', 'LAST                NAME', 'SUFFIX', 'ADDRESS', 'CITY', 'STATE', 'ZIP', 'PHONE', 'COMPANY PHONE', 'HIRE DATE', 'DATE OF BIRTH', 'SEX', 'EMAIL 1', 'EMAIL 2',
  "EMERGENCY CONTACT'NAME", 'EMERGENCY CONTACT RELATIONSHIP', 'EMERGENCY CONTACT PHONE', "EMERGENCY CONTACT'NAME", 'EMERGENCY CONTACT RELATIONSHIP', 'EMERGENCY CONTACT CELL PHONE',
  'LOCATION', 'DIVISION', 'DEPARTMENT', 'TITLE/POSITION', 'SUPERVISOR'
]

const HR_ROW = ['1002', 'Ann', 'B', 'Lee', 'JR', '12 MAIN ST,', 'STUTTGART', 'AR', '72160', '870-555-0100', '2469', '7/30/1987', '11/02/1963', 'F', 'ann@example.com', 'ann2@example.com', 'Bo Lee', 'S', '870-555-0101', 'Cy Lee', 'C', '870-555-0102', 'STUTTGART', 'PARBOIL', 'MILL', 'OPERATOR', 'SMITH,JOHN A']

test('every column of the HR export maps to a field and keeps its value', () => {
  const headers = rules.uniqueHeaders(HR_HEADERS)
  const { mapping, unmapped } = rules.mapImportHeaders('personnel', headers)

  assert.deepEqual(unmapped, [])
  assert.equal(mapping["EMERGENCY CONTACT'NAME (2)"], 'emergency_2_name')
  assert.equal(mapping['EMERGENCY CONTACT CELL PHONE'], 'emergency_2_phone')

  const { mapped, problems, warnings } = rules.mapImportRow('personnel', headers, HR_ROW, mapping, 2)

  assert.deepEqual(problems, [])
  assert.deepEqual(warnings, [])
  assert.equal(Object.keys(mapped).length, headers.length)
  assert.equal(mapped.date_of_birth, '1963-11-02')
  assert.equal(mapped.sex, 'female')
  assert.equal(mapped.address_line1, '12 MAIN ST')
  assert.equal(mapped.work_phone, '2469')
  assert.equal(mapped.middle_name, 'B')
  assert.deepEqual(rules.rowContacts(mapped).map(contact => [contact.name, contact.relationship, contact.phone]), [['Bo Lee', 'Spouse', '870-555-0101'], ['Cy Lee', 'Child', '870-555-0102']])
})

test('an emergency cell phone belongs to the first contact when the file has only one', () => {
  const other = rules.mapImportHeaders('personnel', ['Emergency contact name', 'Emergency contact phone', 'Emergency contact cell phone']).mapping
  const only = rules.mapImportHeaders('personnel', ['Emergency contact name', 'Emergency contact cell phone']).mapping
  const saved = rules.mapImportHeaders('personnel', ['Emergency contact name', 'Emergency contact cell phone'], { 'Emergency contact cell phone': null }).mapping

  assert.equal(other['Emergency contact cell phone'], 'emergency_1_alternate_phone')
  assert.equal(only['Emergency contact cell phone'], 'emergency_1_phone')
  assert.equal(saved['Emergency contact cell phone'], null, 'a saved choice wins')
})

test('private columns are left out for someone who may not import them, and can be hidden', () => {
  const headers = rules.uniqueHeaders(HR_HEADERS)
  const { mapping, unmapped } = rules.mapImportHeaders('personnel', headers, {}, { personalData: false })

  assert.equal(rules.mapsPersonalData('personnel', mapping), false)
  assert.equal(mapping['MIDDLE INIT'], 'middle_name')
  assert.deepEqual([...rules.personalHeaders('personnel', headers, mapping)], unmapped, 'the unmapped columns are the private ones')
  assert.equal(rules.mapsPersonalData('personnel', { A: 'date_of_birth' }), true)
  assert.equal(rules.mapsPersonalData('locations', { A: 'city' }), false, 'a site address is not private')
  assert.ok(rules.personalHeaders('personnel', ['X'], { X: 'sex' }).has('X'), 'mapped by hand counts too')
})

test('birth dates and nameless emergency contacts are checked', () => {
  const headers = ['First name', 'Last name', 'Employee number', 'Date of birth', 'Emergency contact name', 'Emergency contact phone']
  const { mapping } = rules.mapImportHeaders('personnel', headers)
  const row = cells => rules.mapImportRow('personnel', headers, ['Ann', 'Lee', '1', ...cells], mapping, 2)

  assert.deepEqual(row(['1/1/2999', '', '']).problems, ['Date of birth must be between 1900-01-01 and today.'])
  assert.deepEqual(row(['', '', '555']).warnings, ['Emergency contact 1 has no name, so it is not saved.'])
  assert.deepEqual(row(['', 'Bo', '']).warnings, ['Emergency contact 1 has no phone number.'])
})

test('emergency contacts merge by name, then by place, and keep the rest', () => {
  const c = (name, phone = null, relationship = null) => ({ name, relationship, phone, alternate_phone: null, email: null })

  assert.deepEqual(rules.mergeContacts([], [c('A'), c('B')]), [c('A'), c('B')])
  assert.deepEqual(rules.mergeContacts([c('A', '1', 'Wife')], [c('a', '2')]), [c('A', '2', 'Wife')], 'a blank never clears a value')
  assert.deepEqual(rules.mergeContacts([c('A'), c('B')], [c('C')]), [c('C'), c('B')])
  assert.deepEqual(rules.mergeContacts([c('A'), c('B')], [c('B', '9')]), [c('A'), c('B', '9')])
  assert.deepEqual(rules.mergeContacts([c('A'), c('B')], [c('B'), c('C')]), [c('A'), c('B'), c('C')])
  assert.equal(rules.mergeContacts(['1', '2', '3', '4', '5'].map(n => c(n)), [c('5'), c('9')]).length, 5)

  const twice = rules.rowContacts({ emergency_1_name: 'Bo Lee', emergency_1_phone: '1', emergency_2_name: 'BO LEE', emergency_2_phone: '2' })

  assert.deepEqual(twice, [{ ...c('Bo Lee', '1'), alternate_phone: '2' }], 'the same person twice is one contact')
  assert.equal(rules.sameContacts([c('A', '1')], [{ phone: '1', name: 'A' }]), true)
  assert.equal(rules.sameContacts([c('A', '1')], [c('A', '2')]), false)
})

test('a division is matched by location and its own text', () => {
  assert.equal(rules.rowValueKey('division', { location: 'STUTTGART', division: 'Parboil ' }), 'stuttgart|parboil')
})

test('names written in capitals are saved in normal case; any other name is kept as written', () => {
  const cases = { SMITH: 'Smith', "MARY-ANN O'NEAL": "Mary-Ann O'Neal", MCDONALD: 'McDonald', 'DE LA CRUZ': 'De La Cruz', JR: 'Jr', III: 'III', 'J.': 'J.', TJ: 'TJ', JD: 'JD', TY: 'Ty', 'JOSÉ': 'José', "DAVID'S": "David's", DeWitt: 'DeWitt', 'van Dyk': 'van Dyk', '': '' }

  for (const [from, to] of Object.entries(cases)) assert.equal(rules.nameCase(from), to, from)

  const headers = ['First name', 'Middle name', 'Last name', 'Suffix', 'Emergency contact name', 'Emergency contact phone', 'Home address']
  const { mapping } = rules.mapImportHeaders('personnel', headers)
  const row = cells => rules.mapImportRow('personnel', headers, cells, mapping, 2).mapped
  const capitals = row(['JO', 'B', 'MCGEE', 'JR', 'AL LEE', '1', '9 OAK ST'])

  assert.deepEqual([capitals.first_name, capitals.middle_name, capitals.last_name, capitals.suffix, capitals.emergency_1_name], ['Jo', 'B', 'McGee', 'Jr', 'Al Lee'])
  assert.equal(capitals.address_line1, '9 OAK ST', 'only names are rewritten')
  assert.equal(row(['LEE', '', 'Smith', '', '', '', '']).first_name, 'LEE', 'a file that uses normal case is kept as written')
})

test('an update keeps a name or address that differs only in capitals', () => {
  const person = { first_name: 'Ann', last_name: 'DeWitt', city: 'Stuttgart' }

  assert.deepEqual(rules.updatePatch(person, { first_name: 'Ann', last_name: 'Dewitt', city: 'STUTTGART' }, rules.PERSON_KEEP_CASE), {})
  assert.deepEqual(rules.updatePatch(person, { last_name: 'Jones' }, rules.PERSON_KEEP_CASE), { last_name: 'Jones' })
  assert.deepEqual(rules.updatePatch({ name: 'mill' }, { name: 'Mill' }), { name: 'Mill' }, 'other records still take new capitals')
})
