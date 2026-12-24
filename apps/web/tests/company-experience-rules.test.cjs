/**
 * Company Settings, the customization list (src/lib/forgeCompanyExperienceRules.ts).
 * Run: node --experimental-strip-types --test apps/web/tests/company-experience-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const {
  canReset,
  companyPermissions,
  isCustomized,
  isUnsaved,
  moveRow,
  parseOrder,
  saveInput,
  savedDraft
} = require(path.join(__dirname, '../src/lib/forgeCompanyExperienceRules.ts'))

const item = (change = {}) => ({
  id: 'one',
  element_key: 'nav.one',
  element_type: 'menu',
  name: 'Item One',
  default_label: 'One',
  default_description: 'About one.',
  category: 'Compliance Programs',
  sort_order: 160,
  tenant_edit_mode: 'full',
  can_hide: true,
  can_rename: true,
  can_reorder: true,
  override: null,
  ...change
})

const stored = { label: 'Uno', description: 'Sobre', hidden: true, sort_order: 5 }
const row = (id, order, change = {}) => ({ id, order, preferred: [], canReorder: true, ...change })

/** The ids in order once a move is applied. */
const after = (rows, moved) =>
  rows.map(entry => ({ ...entry, order: moved[entry.id] ?? entry.order })).sort((a, b) => a.order - b.order).map(entry => entry.id)

test('an item shows what is saved, and the default where nothing is', () => {
  assert.deepEqual(savedDraft(item()), { label: 'One', description: 'About one.', hidden: false, order: '160' })
  assert.deepEqual(savedDraft(item({ override: stored })), { label: 'Uno', description: 'Sobre', hidden: true, order: '5' })
  assert.equal(savedDraft(item({ default_label: null })).label, 'Item One')
})

test('unsaved and changed-from-default are told apart', () => {
  const plain = item()
  const custom = item({ override: stored })

  assert.equal(isUnsaved(plain, savedDraft(plain)), false)
  assert.equal(isUnsaved(plain, { ...savedDraft(plain), hidden: true }), true)
  assert.equal(isUnsaved(plain, { ...savedDraft(plain), label: ' One ' }), false)
  assert.equal(isUnsaved(plain, { ...savedDraft(plain), label: '', order: '' }), false, 'blank means the default')
  assert.equal(isUnsaved(custom, { ...savedDraft(custom), label: '' }), true)
  assert.equal(isUnsaved(plain, { ...savedDraft(plain), order: '1.5' }), true)
  assert.equal(isCustomized(plain), false)
  assert.equal(isCustomized(custom), true)
})

test('reset is offered only when the company has something of its own', () => {
  const none = { label: null, description: null, hidden: null, sort_order: null }

  assert.equal(canReset(item()), false)
  assert.equal(canReset(item({ override: none })), false)
  assert.equal(canReset(item({ override: { ...none, hidden: false } })), true)
  assert.equal(canReset(item({ override: { ...none, sort_order: 0 } })), true)
})

test('a display order is a whole number the database can hold', () => {
  const one = item()

  assert.equal(parseOrder(one, ' 12 '), 12)
  assert.equal(parseOrder(one, '-3'), -3)
  assert.equal(parseOrder(one, ''), 160)
  for (const bad of ['1.5', '1e3', 'abc', '99999999999']) assert.equal(parseOrder(one, bad), null, bad)
})

test('only what differs from the default is stored', () => {
  const one = item()

  assert.deepEqual(saveInput(one, { ...savedDraft(one), order: '165' }), {
    elementId: 'one', label: '', description: '', hidden: null, sortOrder: 165
  })
  assert.deepEqual(saveInput(one, { label: ' DOT ', description: 'New', hidden: true, order: '160' }), {
    elementId: 'one', label: 'DOT', description: 'New', hidden: true, sortOrder: null
  })
})

test('a locked field goes back as it is stored', () => {
  const locked = item({ can_hide: false, can_rename: false, can_reorder: false, tenant_edit_mode: 'presentation', override: stored })
  const typed = { label: 'X', description: 'X', hidden: false, order: '9' }

  assert.deepEqual(saveInput(locked, typed), { elementId: 'one', label: 'Uno', description: 'Sobre', hidden: true, sortOrder: 5 })
  assert.deepEqual(saveInput({ ...locked, override: null }, typed), {
    elementId: 'one', label: undefined, description: undefined, hidden: null, sortOrder: null
  })
})

test('what Creator set for the company wins over the item, either way', () => {
  const open = { tenant_edit_mode: 'full', can_hide: true, can_rename: true, can_reorder: true }
  const shut = { tenant_edit_mode: 'none', can_hide: false, can_rename: false, can_reorder: false }
  const asOverride = value => Object.fromEntries(Object.entries(value).map(([key, entry]) => [`${key}_override`, entry]))

  assert.deepEqual(companyPermissions(open, asOverride(shut)), shut)
  assert.deepEqual(companyPermissions(shut, asOverride(open)), open)
  assert.deepEqual(companyPermissions(open, null), open)
  assert.deepEqual(companyPermissions(shut, { can_rename_override: null, can_hide_override: true }), { ...shut, can_hide: true })
})

test('a move changes only the moved item when there is a free number', () => {
  const rows = [row('a', 10), row('b', 20), row('c', 30)]

  assert.deepEqual(moveRow(rows, 'c', -1), { c: 15 })
  assert.deepEqual(moveRow(rows, 'a', 1), { a: 25 })
  assert.deepEqual(moveRow(rows, 'b', -1), { b: 5 })
  assert.deepEqual(moveRow(rows, 'b', 1), { b: 40 })
})

test('moving back returns the number it had', () => {
  assert.deepEqual(moveRow([row('a', 10), row('c', 15, { preferred: [30] }), row('b', 20)], 'c', 1), { c: 30 })
})

test('with no free number the neighbours make room', () => {
  const tight = [row('a', 1), row('b', 2), row('c', 3), row('d', 4)]
  const moved = moveRow(tight, 'c', -1)

  assert.deepEqual(moved, { c: 2, b: 3 })
  assert.deepEqual(after(tight, moved), ['a', 'c', 'b', 'd'])

  const same = [row('a', 7), row('b', 7), row('c', 7)]

  assert.deepEqual(after(same, moveRow(same, 'c', -1)), ['a', 'c', 'b'])
  assert.deepEqual(after(same, moveRow(same, 'a', 1)), ['b', 'a', 'c'])
})

test('a locked item is never renumbered', () => {
  const locked = { canReorder: false }

  assert.equal(moveRow([row('a', 1, locked), row('b', 2)], 'a', 1), null)
  // b can't shift up for c, so a shifts down.
  assert.deepEqual(moveRow([row('a', 1), row('b', 2, locked), row('c', 3)], 'c', -1), { c: 1, a: 0 })
  assert.equal(moveRow([row('a', 1, locked), row('b', 2, locked), row('c', 3)], 'c', -1), null)
})

test('the first and last items stay where they are', () => {
  const rows = [row('a', 1), row('b', 2)]

  assert.equal(moveRow(rows, 'a', -1), null)
  assert.equal(moveRow(rows, 'b', 1), null)
})
