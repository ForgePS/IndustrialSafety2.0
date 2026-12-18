/**
 * Field slice F5 (forms and training): unit tests for src/lib/forgeFieldFormsRules.ts and the F1 links F5 points at
 * its screens.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f5-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFieldFormsRules.ts'))
const field = require(path.join(__dirname, '../src/lib/forgeFieldRules.ts'))

const T = '11111111-1111-4111-8111-111111111111'
const A = '22222222-2222-4222-8222-222222222222'
const S = '33333333-3333-4333-8333-333333333333'

test('paths', () => {
  assert.equal(rules.fieldFormPath(T), `/field/forms/${T}`)
  assert.equal(rules.fieldFormPath(T, A), `/field/forms/${T}?assignment=${A}`)
  assert.equal(rules.fieldSubmissionPath(S), `/field/forms/submissions/${S}`)
  assert.equal(rules.fieldTrainingPath(A), `/field/training/${A}`)
})

test('full-site form links map to the Field screens; others are left alone', () => {
  assert.equal(rules.fieldFormHrefFor(`/forms/fill/${T}`), `/field/forms/${T}`)
  assert.equal(rules.fieldFormHrefFor(`/forms/fill/${T}?assignment=${A}`), `/field/forms/${T}?assignment=${A}`)
  assert.equal(rules.fieldFormHrefFor(`/forms/fill/${T}?assignment=nope`), `/field/forms/${T}`, 'a bad assignment id is dropped')
  assert.equal(rules.fieldFormHrefFor(`/forms/submissions/${S}/edit`), `/field/forms/submissions/${S}`)
  assert.equal(rules.fieldFormHrefFor(`/forms/submissions/${S}`), `/field/forms/submissions/${S}`)
  assert.equal(rules.fieldFormHrefFor('/forms/fill/not-a-uuid'), '/forms/fill/not-a-uuid')
  assert.equal(rules.fieldFormHrefFor('/inspections/create'), '/inspections/create')
})

test('form search matches every word in title, category or description', () => {
  const form = { title: 'Forklift Pre-Shift', category: 'Equipment', description: 'Daily truck check' }

  assert.equal(rules.matchesFormSearch(form, ''), true)
  assert.equal(rules.matchesFormSearch(form, 'forklift'), true)
  assert.equal(rules.matchesFormSearch(form, 'truck equipment'), true)
  assert.equal(rules.matchesFormSearch(form, 'FORKLIFT daily'), true)
  assert.equal(rules.matchesFormSearch(form, 'forklift ladder'), false)
})

test('with a Field location, forms for it and for anywhere', () => {
  assert.equal(rules.formMatchesFieldLocation({ locationId: null }, A), true)
  assert.equal(rules.formMatchesFieldLocation({ locationId: A }, A), true)
  assert.equal(rules.formMatchesFieldLocation({ locationId: T }, A), false)
  assert.equal(rules.formMatchesFieldLocation({ locationId: T }, null), true, 'all my locations shows every form')
})

test('forms group by category, Other last, titles sorted', () => {
  const groups = rules.groupFormsByCategory([
    { title: 'Zeta', category: 'Safety' },
    { title: 'Alpha', category: null },
    { title: 'Beta', category: 'Safety' },
    { title: 'Gamma', category: 'Audit' },
    { title: 'Delta', category: '  ' }
  ])

  assert.deepEqual(
    groups.map(group => [group.category, group.forms.map(form => form.title)]),
    [
      ['Audit', ['Gamma']],
      ['Safety', ['Beta', 'Zeta']],
      ['Other', ['Alpha', 'Delta']]
    ]
  )
})

test('a save request is plain data with the id chosen on the phone', () => {
  const answers = { q1: 'Yes' }
  const created = rules.buildFieldFormSave({ isNew: true, templateId: T, submissionId: S, assignmentId: A, rowVersion: null, answers, locationId: '', divisionId: undefined, mode: 'submit' })

  assert.deepEqual(created, { templateId: T, newSubmissionId: S, assignmentId: A, answers, locationId: null, divisionId: null, mode: 'submit' })
  assert.deepEqual(JSON.parse(JSON.stringify(created)), created, 'survives a trip through a queue')

  const updated = rules.buildFieldFormSave({ isNew: false, templateId: null, submissionId: S, assignmentId: null, rowVersion: 3, answers, locationId: A, divisionId: null, mode: 'draft' })

  assert.deepEqual(updated, { submissionId: S, expectedRowVersion: 3, answers, locationId: A, divisionId: null, mode: 'draft' })
  assert.equal(rules.buildFieldFormSave({ isNew: false, templateId: null, submissionId: S, assignmentId: null, rowVersion: null, answers, locationId: null, divisionId: null, mode: 'other' }).mode, 'draft')
})

test('the phone keeps drafts per company, person and form or submission', () => {
  const base = { organizationId: 'org', userId: 'me' }

  assert.equal(rules.localDraftKey({ ...base, templateId: T }), `forge-field-form:v1:org:me:new:${T}`)
  assert.equal(rules.localDraftKey({ ...base, templateId: T, submissionId: S }), `forge-field-form:v1:org:me:submission:${S}`)
  assert.notEqual(rules.localDraftKey({ ...base, templateId: T }), rules.localDraftKey({ organizationId: 'org', userId: 'other', templateId: T }))
})

test('a kept draft is read back unless damaged, stale or older than the saved one', () => {
  const now = new Date('2026-12-17T12:00:00Z')
  const draft = { v: 1, submissionId: S, answers: { q1: 'No', q1__notes: 'Guard missing' }, locationId: A, divisionId: 'bad', savedAt: '2026-12-17T11:00:00.000Z' }
  const raw = JSON.stringify(draft)

  assert.deepEqual(rules.readLocalDraft(raw, now), { ...draft, divisionId: null })
  assert.equal(rules.readLocalDraft(null, now), null)
  assert.equal(rules.readLocalDraft('{not json', now), null)
  assert.equal(rules.readLocalDraft(JSON.stringify({ ...draft, v: 2 }), now), null)
  assert.equal(rules.readLocalDraft(JSON.stringify({ ...draft, submissionId: 'x' }), now), null)
  assert.equal(rules.readLocalDraft(JSON.stringify({ ...draft, answers: [] }), now), null)
  assert.equal(rules.readLocalDraft(JSON.stringify({ ...draft, savedAt: 'yesterday' }), now), null)
  assert.equal(rules.readLocalDraft(JSON.stringify({ ...draft, savedAt: '2026-12-01T11:00:00Z' }), now), null, 'older than 14 days')
  assert.equal(rules.readLocalDraft(raw, now, '2026-12-17T11:30:00Z'), null, 'the server draft is newer')
  assert.ok(rules.readLocalDraft(raw, now, '2026-12-17T10:30:00Z'), 'the phone copy is newer')
})

test('an empty form is not worth keeping', () => {
  assert.equal(rules.hasAnswers({}), false)
  assert.equal(rules.hasAnswers({ a: '', b: '  ', c: null, d: [], e: {} }), false)
  assert.equal(rules.hasAnswers({ a: 'x' }), true)
  assert.equal(rules.hasAnswers({ a: ['photo'] }), true)
  assert.equal(rules.hasAnswers({ a: 0 }), true)
  assert.equal(rules.hasAnswers({ a: false }), true)
})

test('a new form starts at the Field location when it may be placed there', () => {
  assert.equal(rules.defaultFormLocation(A, [{ id: A }]), A)
  assert.equal(rules.defaultFormLocation(A, [{ id: T }]), null)
  assert.equal(rules.defaultFormLocation(null, [{ id: A }]), null)
})

test('training: overdue first, then to do by due date, then recently completed', () => {
  const course = title => ({ title })
  const rows = [
    { id: '1', status: 'assigned', due_date: '2026-12-20', forge_training_courses: course('B') },
    { id: '2', status: 'overdue', due_date: '2026-12-01', forge_training_courses: course('C') },
    { id: '3', status: 'in_progress', due_date: null, forge_training_courses: course('A') },
    { id: '4', status: 'assigned', due_date: '2026-12-10', forge_training_courses: course('D') },
    { id: '5', status: 'completed', due_date: '2026-11-01', updated_at: '2026-11-02T00:00:00Z' },
    { id: '6', status: 'completed', due_date: null, updated_at: '2026-12-02T00:00:00Z' },
    { id: '7', status: 'exempt', due_date: '2026-11-01' },
    { id: '8', status: 'assigned', due_date: '2026-12-17', forge_training_courses: course('E') }
  ]
  const groups = rules.groupTraining(rows, '2026-12-17')

  assert.deepEqual(groups.overdue.map(row => row.id), ['2', '4'])
  assert.deepEqual(groups.due.map(row => row.id), ['8', '1', '3'], 'due today counts as to do; undated last')
  assert.deepEqual(groups.done.map(row => row.id), ['6', '5'])
})

test('in the Field app, a scanned form opens the Field form screen', () => {
  const view = (routes, permissions) => ({ moduleRoutes: new Set(routes), permissions: new Set(permissions) })
  const menu = () => [
    { id: 'fill_form', label: 'Fill out: Pre-use', description: 'Opens the form in Forge. Requires sign-in.', href: `/forms/fill/${T}` },
    { id: 'history', label: 'History', description: 'x', href: '/assets/a1/history' }
  ]
  const actions = field.fieldScanActions(menu(), { type: 'form', id: T }, view(['/forms'], ['forms.submit']))

  assert.equal(actions[0].href, `/field/forms/${T}`)
  assert.equal(actions[1].href, '/assets/a1/history', 'other actions are left alone')
  assert.equal(field.fieldScanActions(menu(), { type: 'form', id: T }, view(['/forms'], []))[0].href, `/forms/fill/${T}`, 'without forms.submit')
  assert.equal(field.fieldScanActions(menu(), { type: 'form', id: T }, view([], ['forms.submit']))[0].href, `/forms/fill/${T}`, 'without the module')
})

test('F1 links now open the Field screens', () => {
  const view = (routes, permissions) => ({ moduleRoutes: new Set(routes), permissions: new Set(permissions) })
  const forms = field.FIELD_QUICK_ACTIONS.find(link => link.key === 'forms')
  const training = field.FIELD_QUICK_ACTIONS.find(link => link.key === 'training')

  assert.equal(forms.href, '/field/forms')
  assert.equal(training.href, '/field/training')
  assert.equal(field.fieldLinkAvailable(training, view(['/my-training'], ['my_training.view'])), true)
  assert.equal(field.fieldLinkAvailable(training, view(['/my-training'], [])), false, 'training needs my_training.view')
  assert.equal(field.fieldLinkAvailable(forms, view(['/forms'], ['forms.view'])), false, 'forms needs forms.submit')
})
