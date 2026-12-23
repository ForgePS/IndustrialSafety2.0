/**
 * Port slice 9 (piece D): unit tests for the shared form rules (src/lib/forgeFormRules.ts).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s9-form-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFormRules.ts'))

const SIG = { image: 'data:image/png;base64,AAAA', signedAt: '2026-11-17T10:00:00.000Z', signedByName: 'Sam Signer', signedByUserId: null, method: 'in_app' }

const schema = fields => rules.normalizeFormSchema({ fields }).schema.fields

test('normalizeFieldType maps 1.0 aliases and falls back to short text', () => {
  const cases = {
    string: 'text',
    paragraph: 'textarea',
    dropdown: 'select',
    'multi-select': 'multiselect',
    boolean: 'checkbox',
    yes_no_na: 'yesno',
    checklist: 'yesno',
    signaturePad: 'signature',
    draw: 'signature',
    image: 'photo',
    camera: 'photo',
    employeeNumber: 'employee_number',
    emp_number: 'employee_number',
    site: 'location',
    label: 'section',
    heading: 'section',
    html: 'content',
    instructions: 'content',
    datetime: 'date',
    phone: 'tel',
    integer: 'number',
    mystery: 'text',
    '': 'text'
  }

  for (const [raw, expected] of Object.entries(cases)) assert.equal(rules.normalizeFieldType(raw), expected, raw)
})

test('normalizeFormSchema accepts a bare array and label aliases, slugs ids and keeps unique ids', () => {
  const { schema: result, errors } = rules.normalizeFormSchema([
    { title: 'Employee Name', type: 'string', required: 'true' },
    { name: 'Employee Name' },
    { key: 'Shift Notes', label: 'Notes', type: 'paragraph' },
    { label: '' },
    'not an object'
  ])

  assert.deepEqual(errors, [])
  assert.deepEqual(
    result.fields.map(field => [field.id, field.type]),
    [
      ['employee-name', 'text'],
      ['employee-name-2', 'text'],
      ['shift-notes', 'textarea']
    ]
  )
  assert.equal(result.fields[0].required, true)
  assert.equal(result.fields[1].required, undefined)
})

test('normalizeFormSchema requires options on choice fields and de-duplicates them', () => {
  const { schema: result, errors } = rules.normalizeFormSchema({
    fields: [
      { id: 'shift', label: 'Shift', type: 'select', options: 'Day, Night; Day' },
      { id: 'ppe', label: 'PPE', type: 'multiselect', options: [] }
    ]
  })

  assert.deepEqual(result.fields[0].options, ['Day', 'Night'])
  assert.deepEqual(result.fields[1].options, [])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /"PPE" needs at least one option/)
})

test('signature fields: inferred from 1.0 labels, signatory from the label, "Signature Date" is not a signature', () => {
  const fields = schema([
    { label: 'Employee Signature' },
    { label: 'Supervisor Signature' },
    { label: 'EHS Director Signature' },
    { label: 'Safety Director Sign-off', type: 'signature' },
    { label: 'Signature Date' },
    { label: 'Signature Date', type: 'date' },
    { label: 'Witness', type: 'signature', signatory: 'supervisor' }
  ])

  assert.deepEqual(
    fields.map(field => [field.label, field.type, field.signatory]),
    [
      ['Employee Signature', 'signature', 'any'],
      ['Supervisor Signature', 'signature', 'supervisor'],
      ['EHS Director Signature', 'signature', 'ehs_director'],
      ['Safety Director Sign-off', 'signature', 'ehs_director'],
      ['Signature Date', 'text', undefined],
      ['Signature Date', 'date', undefined],
      ['Witness', 'signature', 'supervisor']
    ]
  )

  assert.equal(rules.isSignatureLabel('Date of Signature'), false)
  assert.equal(rules.isSignatureLabel('Sign here'), true)
  assert.equal(rules.inferSignatory({ label: 'Signature', id: 'ehs_signature' }), 'ehs_director')
})

test('normalizeFormSchema keeps visibleWhen pointing at an earlier field and drops forward or self references', () => {
  const { schema: result, errors } = rules.normalizeFormSchema({
    fields: [
      { id: 'injured', label: 'Anyone injured?', type: 'yesno' },
      { id: 'details', label: 'Injury details', visibleWhen: { fieldId: 'injured', equals: 'Yes' } },
      { id: 'early', label: 'Early', visibleWhen: { fieldId: 'later', equals: 'x' } },
      { id: 'self', label: 'Self', visibleWhen: { fieldId: 'self', equals: 'x' } },
      { id: 'later', label: 'Later' }
    ]
  })

  assert.deepEqual(result.fields[1].visibleWhen, { fieldId: 'injured', equals: 'Yes' })
  assert.equal(result.fields[2].visibleWhen, undefined)
  assert.equal(result.fields[3].visibleWhen, undefined)
  assert.equal(errors.length, 2)
})

test('section and content fields are never required; content keeps its text', () => {
  const fields = schema([
    { label: 'Part A', type: 'heading', required: true },
    { type: 'instructions', content: 'Read before you start.' }
  ])

  assert.deepEqual(fields[0], { id: 'part-a', label: 'Part A', type: 'section' })
  assert.equal(fields[1].type, 'content')
  assert.equal(fields[1].label, 'Instructions')
  assert.equal(fields[1].content, 'Read before you start.')
})

const FORM = schema([
  { id: 'name', label: 'Name', required: true },
  { id: 'guard', label: 'Guard in place?', type: 'yesno', required: true },
  { id: 'injured', label: 'Anyone injured?', type: 'yesno' },
  { id: 'details', label: 'Injury details', visibleWhen: { fieldId: 'injured', equals: 'Yes' } },
  { id: 'ppe', label: 'PPE', type: 'multiselect', options: ['Gloves', 'Glasses', 'Boots'] },
  { id: 'ack', label: 'I acknowledge', type: 'checkbox' },
  { id: 'note', label: 'Note', type: 'content', content: 'Static' },
  { id: 'count', label: 'Count', type: 'number' },
  { id: 'email', label: 'Email', type: 'email' },
  { id: 'day', label: 'Day', type: 'date' },
  { id: 'at', label: 'At', type: 'time' },
  { id: 'shift', label: 'Shift', type: 'select', options: ['Day', 'Night'] },
  { id: 'employee-sig', label: 'Employee Signature', required: true },
  { id: 'supervisor-sig', label: 'Supervisor Signature', required: true },
  { id: 'ehs-sig', label: 'EHS Director Signature', required: true }
])

test('normalizeAnswers keeps known fields, yes/no notes, multiselect lists and checkboxes; drops hidden fields', () => {
  const answers = rules.normalizeAnswers(FORM, {
    name: '  Pat  ',
    guard: 'no',
    guard__notes: ' Guard missing on press 4 ',
    injured: 'N',
    details: 'should be dropped (hidden)',
    ppe: 'Gloves, Boots',
    ack: 'on',
    note: 'not stored',
    stranger: 'not on the form',
    'employee-sig': SIG,
    'supervisor-sig': 'a string is not a signature object'
  })

  assert.equal(answers.name, 'Pat')
  assert.equal(answers.guard, 'No')
  assert.equal(answers.guard__notes, 'Guard missing on press 4')
  assert.equal(answers.injured, 'No')
  assert.equal('details' in answers, false)
  assert.deepEqual(answers.ppe, ['Gloves', 'Boots'])
  assert.equal(answers.ack, true)
  assert.equal('note' in answers, false)
  assert.equal('stranger' in answers, false)
  assert.deepEqual(answers['employee-sig'], SIG)
  assert.equal('supervisor-sig' in answers, false)

  const shown = rules.normalizeAnswers(FORM, { injured: 'yes', details: 'Cut finger', ack: false, ppe: ['Gloves', ' '] })

  assert.equal(shown.details, 'Cut finger')
  assert.equal(shown.ack, false)
  assert.deepEqual(shown.ppe, ['Gloves'])
})

test('validateAnswers: drafts only check formats; final checks required fields and the note on No', () => {
  const draft = rules.validateAnswers(FORM, { count: 'abc', email: 'nope', day: '2026-13-45', at: '25', shift: 'Swing', ppe: ['Hat'] }, { final: false })

  assert.deepEqual(draft.map(error => error.fieldId).sort(), ['at', 'count', 'day', 'email', 'ppe', 'shift'])

  const final = rules.validateAnswers(FORM, { guard: 'No' }, { final: true })
  const ids = final.map(error => error.fieldId)

  assert.ok(ids.includes('name'))
  assert.ok(ids.includes('guard'))
  assert.match(final.find(error => error.fieldId === 'guard').message, /Add a note/)
  assert.ok(ids.includes('employee-sig'))
  assert.equal(ids.includes('supervisor-sig'), false, 'supervisor signs later')
  assert.equal(ids.includes('ehs-sig'), false, 'EHS Director signs later')

  const ok = rules.validateAnswers(
    FORM,
    { name: 'Pat', guard: 'No', guard__notes: 'Fixed', count: '3', email: 'a@b.co', day: '2026-11-17', at: '07:30', shift: 'Day', 'employee-sig': SIG },
    { final: true }
  )

  assert.deepEqual(ok, [])
  assert.equal(rules.validateAnswers(FORM, { guard: 'No' }, { final: false }).length, 0)
})

test('resolveSubmissionStatus: draft stays draft, pending until supervisor and EHS sign, archived stays archived', () => {
  assert.equal(rules.resolveSubmissionStatus(FORM, {}, 'draft'), 'draft')
  assert.equal(rules.resolveSubmissionStatus(FORM, {}, 'draft', 'draft'), 'draft')
  assert.equal(rules.resolveSubmissionStatus(FORM, {}, 'submit'), 'pending_signature')
  assert.equal(rules.resolveSubmissionStatus(FORM, { 'supervisor-sig': SIG }, 'submit'), 'pending_signature')
  assert.equal(rules.resolveSubmissionStatus(FORM, { 'supervisor-sig': SIG, 'ehs-sig': SIG }, 'submit'), 'submitted')
  assert.equal(rules.resolveSubmissionStatus(FORM, { 'supervisor-sig': SIG, 'ehs-sig': SIG }, 'draft', 'pending_signature'), 'submitted')
  assert.equal(rules.resolveSubmissionStatus(FORM, {}, 'submit', 'archived'), 'archived')
  assert.equal(rules.resolveSubmissionStatus(schema([{ id: 'a', label: 'A' }]), {}, 'submit'), 'submitted')

  assert.deepEqual(
    rules.missingDirectorSignatures(FORM, { 'supervisor-sig': SIG }).map(field => field.id),
    ['ehs-sig']
  )
})

test('formatAnswer gives one line per answer', () => {
  const byId = Object.fromEntries(FORM.map(field => [field.id, field]))
  const photo = schema([{ id: 'pics', label: 'Photos', type: 'photo' }])[0]

  assert.equal(rules.formatAnswer(byId.name, 'Pat'), 'Pat')
  assert.equal(rules.formatAnswer(byId.name, ''), '')
  assert.equal(rules.formatAnswer(byId.name, null), '')
  assert.equal(rules.formatAnswer(byId.count, 0), '0')
  assert.equal(rules.formatAnswer(byId.ack, true), 'Yes')
  assert.equal(rules.formatAnswer(byId.ack, false), 'No')
  assert.equal(rules.formatAnswer(byId.ppe, ['Gloves', 'Boots']), 'Gloves, Boots')
  assert.equal(rules.formatAnswer(photo, ['a']), '1 photo')
  assert.equal(rules.formatAnswer(photo, ['a', 'b']), '2 photos')
  assert.equal(rules.formatAnswer(byId['employee-sig'], SIG), 'Signed by Sam Signer')
  assert.equal(rules.formatAnswer(byId['employee-sig'], {}), '')
})

test('employeeNumberFromAnswers and normalizeYesNoAnswer', () => {
  const fields = schema([{ id: 'emp', label: 'Employee #', type: 'employee_number' }])

  assert.equal(rules.employeeNumberFromAnswers(fields, { emp: ' E-100 ' }), 'E-100')
  assert.equal(rules.employeeNumberFromAnswers(fields, {}), null)
  assert.equal(rules.normalizeYesNoAnswer('y'), 'Yes')
  assert.equal(rules.normalizeYesNoAnswer('NA'), 'N/A')
  assert.equal(rules.normalizeYesNoAnswer('maybe'), null)
  assert.equal(rules.yesNoNotesFieldId('guard'), 'guard__notes')
})

test('a required checkbox (policy agreement) asks to be checked', () => {
  const fields = schema([
    { id: 'agree', label: 'I have read and agree to this policy.', type: 'checkbox', required: true },
    { id: 'name', label: 'Employee printed name', type: 'text', required: true }
  ])

  const errors = rules.validateAnswers(fields, rules.normalizeAnswers(fields, {}), { final: true })

  assert.deepEqual(errors, [
    { fieldId: 'agree', message: 'Check this box to continue.' },
    { fieldId: 'name', message: 'Employee printed name is required.' }
  ])

  assert.deepEqual(rules.validateAnswers(fields, rules.normalizeAnswers(fields, { agree: true, name: 'Pat' }), { final: true }), [])
})

test('the LOTO acknowledgment definition normalizes cleanly and waits for the supervisor at submit', () => {
  const definition = require(path.join(__dirname, '../../../docs/forms/loto-disciplinary-policy-acknowledgment.json'))
  const { schema: normalized, errors } = rules.normalizeFormSchema(definition.schema)

  assert.deepEqual(errors, [])
  assert.equal(normalized.fields.find(field => field.id === 'supervisor-signature').signatory, 'supervisor')
  assert.equal(normalized.fields.find(field => field.id === 'employee-signature').signatory, 'any')

  const answers = rules.normalizeAnswers(normalized.fields, { agree: true, 'employee-printed-name': 'Pat Doe', 'employee-signature': SIG })

  assert.deepEqual(rules.validateAnswers(normalized.fields, answers, { final: true }), [])
  assert.equal(rules.resolveSubmissionStatus(normalized.fields, answers, 'submit'), 'pending_signature')
})

test('employeeSideUserIds: the person the form is about and whoever signed its own signatures', () => {
  const fields = schema([
    { id: 'employee-signature', label: 'Employee Signature', type: 'signature', signatory: 'any' },
    { id: 'witness', label: 'Witness Signature', type: 'signature' },
    { id: 'supervisor-signature', label: 'Supervisor Signature', type: 'signature', signatory: 'supervisor' }
  ])
  const answers = {
    'employee-signature': { ...SIG, signedByUserId: 'user-employee' },
    witness: { ...SIG, signedByUserId: null },
    'supervisor-signature': { ...SIG, signedByUserId: 'user-supervisor' }
  }

  assert.deepEqual([...rules.employeeSideUserIds(fields, answers, 'user-subject')].sort(), ['user-employee', 'user-subject'])
  // A signature given through a link (no user) and the supervisor's own signature don't count.
  assert.deepEqual([...rules.employeeSideUserIds(fields, answers)], ['user-employee'])
  assert.equal(rules.employeeSideUserIds(fields, {}, null).size, 0)
  assert.match(rules.EMPLOYEE_CANNOT_SIGN_AS_SUPERVISOR, /can’t also sign as the supervisor/)
})

test("a supervisor's printed name and date are theirs to fill in, not the employee's", () => {
  const fields = schema([
    { id: 'employee-name', label: 'Employee Printed Name:', type: 'text', required: true },
    { id: 'employee-signature', label: 'Employee Signature:', type: 'signature', required: true },
    { id: 'date-1', label: 'Date:', type: 'date', required: true },
    { id: 'supervisor-name', label: 'Supervisor Printed Name:', type: 'text', required: true },
    { id: 'supervisor-signature', label: 'Supervisor Signature:', type: 'signature', required: true },
    { id: 'date-2', label: 'Date:', type: 'date', required: true }
  ])

  assert.deepEqual([...rules.signerOnlyFieldIds(fields)], ['supervisor-name', 'date-2'])
  assert.deepEqual(rules.signerCompanionAnswers(fields, {}, 'supervisor-signature', { name: 'Lee Boss', date: '2026-12-21' }), { 'supervisor-name': 'Lee Boss', 'date-2': '2026-12-21' })
  assert.deepEqual(rules.signerCompanionAnswers(fields, { 'supervisor-name': 'L. Boss' }, 'supervisor-signature', { name: 'Lee Boss', date: '2026-12-21' }), { 'date-2': '2026-12-21' }, 'what is filled in stays')
  assert.deepEqual(rules.signerCompanionAnswers(fields, {}, 'employee-signature', { name: 'Pat', date: '2026-12-21' }), {})

  // Nobody signs as supervisor here, so the employee gives the name.
  assert.equal(rules.signerOnlyFieldIds(schema([{ id: 'boss', label: 'Supervisor name', type: 'text' }])).size, 0)
})

test('planAutoSignature signs the EHS Director (and, if chosen, the Supervisor) once the employee has signed', () => {
  const fields = schema([
    { id: 'emp-name', label: 'Employee Printed Name', type: 'text' },
    { id: 'emp-sig', label: 'Employee Signature', type: 'signature', signatory: 'any' },
    { id: 'sup-name', label: 'Supervisor Printed Name', type: 'text' },
    { id: 'sup-sig', label: 'Supervisor Signature', type: 'signature', signatory: 'supervisor' },
    { id: 'sup-date', label: 'Date', type: 'date' },
    { id: 'ehs-sig', label: 'EHS Director Signature', type: 'signature', signatory: 'ehs_director' },
    { id: 'ehs-date', label: 'Date', type: 'date' }
  ])
  const employeeSigned = { 'emp-name': 'Pat Lee', 'emp-sig': SIG }

  // Not before the employee signs.
  assert.deepEqual(rules.planAutoSignature(fields, {}, { includeSupervisor: true }), [])
  assert.deepEqual(rules.planAutoSignature(fields, employeeSigned, { includeSupervisor: false }), ['ehs-sig'])
  assert.deepEqual(rules.planAutoSignature(fields, employeeSigned, { includeSupervisor: true }), ['sup-sig', 'ehs-sig'])
  // A signature already given isn't signed over.
  assert.deepEqual(rules.planAutoSignature(fields, { ...employeeSigned, 'sup-sig': SIG }, { includeSupervisor: true }), ['ehs-sig'])

  const signed = rules.autoSignedAnswers(fields, employeeSigned, ['sup-sig', 'ehs-sig'], {
    image: 'data:image/jpeg;base64,AAAA',
    name: 'Dana Director',
    userId: 'u-dir',
    at: '2026-12-22T15:00:00.000Z'
  })

  assert.deepEqual(signed['ehs-sig'], { image: 'data:image/jpeg;base64,AAAA', signedAt: '2026-12-22T15:00:00.000Z', signedByName: 'Dana Director', signedByUserId: 'u-dir', method: 'automatic' })
  assert.equal(signed['sup-sig'].method, 'automatic')
  // The signer's printed name and date where the form asks; the employee's own answers are left alone.
  assert.equal(signed['sup-name'], 'Dana Director')
  assert.equal(signed['sup-date'], '2026-12-22')
  assert.equal(signed['ehs-date'], '2026-12-22')
  assert.equal(signed['emp-name'], 'Pat Lee')
  assert.equal(rules.resolveSubmissionStatus(fields, signed, 'submit', null), 'submitted')
  assert.equal(rules.resolveSubmissionStatus(fields, rules.autoSignedAnswers(fields, employeeSigned, ['ehs-sig'], { image: 'x', name: 'D', userId: 'u', at: '2026-12-22T00:00:00Z' }), 'submit', null), 'pending_signature')
})

test('planAutoSignature with no employee signature on the form signs at once', () => {
  const fields = schema([{ id: 'ok', label: 'Reviewed', type: 'checkbox' }, { id: 'ehs-sig', label: 'EHS Director Signature', type: 'signature', signatory: 'ehs_director' }])

  assert.deepEqual(rules.planAutoSignature(fields, {}, { includeSupervisor: false }), ['ehs-sig'])
})
