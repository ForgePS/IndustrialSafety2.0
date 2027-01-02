/**
 * Photos on inspection checklist items: when they are offered, and which item a stored photo belongs to.
 * Run: node --experimental-strip-types --test apps/web/tests/inspection-item-photos.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeInspectionPhotoRules.ts'))

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const C = 'cccccccc-0000-4000-8000-000000000003'

const items = [
  { id: A, prompt: 'Guards in place' },
  { id: B, prompt: 'Aisle clear' },
  { id: C, prompt: 'Aisle clear' }
]

test('No and Fail offer photos, and so does any answer that raises a finding', () => {
  assert.equal(rules.answerOffersPhotos({ finding_on: ['no'] }, 'no'), true)
  assert.equal(rules.answerOffersPhotos({ finding_on: [] }, 'no'), true, 'even when the template raises no finding')
  assert.equal(rules.answerOffersPhotos({ finding_on: null }, ' FAIL '), true)
  assert.equal(rules.answerOffersPhotos({ finding_on: ['Yes'] }, 'yes'), true)
  for (const value of ['yes', 'pass', 'na', '', null, undefined, '12']) assert.equal(rules.answerOffersPhotos({ finding_on: ['no', 'fail'] }, value), false, String(value))
})

test('a photo belongs to the item it names', () => {
  assert.equal(rules.photoItemId({ inspection_item_id: B, description: 'anything' }, items), B)
  assert.equal(rules.photoItemId({ inspection_item_id: 'dddddddd-0000-4000-8000-000000000004', description: null }, items), null, 'an item of another inspection')
  assert.equal(rules.photoItemId({ inspection_item_id: null, description: 'Photo of the line' }, items), null)
  assert.equal(rules.photoItemId({ description: null }, items), null)
})

test('the Field app’s description names the item, whatever the length of the question', () => {
  const sent = rules.taggedPhotoDescription(A, 'x'.repeat(900))

  assert.equal(sent.length, 500)
  assert.equal(rules.taggedPhotoItemId(sent), A)
  assert.equal(rules.photoItemId({ description: sent }, items), A)
  assert.equal(rules.taggedPhotoItemId(rules.itemPhotoDescription('Guards in place')), null)
})

test('a photo copied from 1.0 goes to the one item with its question', () => {
  assert.equal(rules.photoItemId({ description: 'Photo from Forge 1.0: Guards in place' }, items), A)
  assert.equal(rules.photoItemId({ description: 'Photo from Forge 1.0: Aisle clear' }, items), null, 'two items ask it')
  const long = { id: A, prompt: 'y'.repeat(700) }

  assert.equal(rules.photoItemId({ description: ('Photo from Forge 1.0: ' + long.prompt).slice(0, 500) }, [long]), A)
})

test('only photos are item photos', () => {
  const row = (id, evidence_type) => ({ id, evidence_type, file_name: `${id}.jpg`, inspection_item_id: A, description: null })

  assert.deepEqual(rules.itemPhotos([row('1', 'photo'), row('2', 'signature')], items), [{ id: '1', itemId: A, fileName: '1.jpg' }])
})

test('photo addresses', () => {
  assert.equal(rules.inspectionPhotoPath('p'), '/inspections/photos/p')
  assert.equal(rules.inspectionPhotoPath('p', 'a'), '/inspections/photos/p?action=a')
})
