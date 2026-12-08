/**
 * Port slice 28c (vendors, purchasing, counts, inspections, kits and recalls): unit tests for the 28c rules in
 * src/lib/forgeSupplyRules.ts. The database workflow functions are covered by port-s28c-supply-purchasing-db.cjs.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s28c-supply-purchasing-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeSupplyRules.ts'))

const GLOVES = '11111111-1111-4111-8111-111111111111'
const LARGE = '22222222-2222-4222-8222-222222222222'
const TODAY = '2026-12-07'

const line = (data = {}) => ({ item_id: GLOVES, variant_id: null, description: '', quantity: '2', unit_cost: '3.50', name: 'Gloves', ...data })
const received = (data = {}) => ({
  name: 'Gloves',
  outstanding: 10,
  quantity: '4',
  lot_tracking: false,
  expiration_tracking: false,
  serialized: false,
  lot_number: '',
  expires_on: '',
  serials: [],
  ...data
})

test('the 28c settings have defaults, are read from a row and are checked', () => {
  const blank = rules.normalizeSupplySettings(null)

  assert.equal(blank.require_count_approval, false)
  assert.equal(blank.blind_counts, false)
  assert.equal(blank.require_po_approval, false)
  assert.equal(blank.enable_purchase_requests, true)
  assert.equal(blank.inspection_warning_days, 14)

  const saved = rules.normalizeSupplySettings({ require_po_approval: true, enable_purchase_requests: false, inspection_warning_days: 30 })

  assert.equal(saved.require_po_approval, true)
  assert.equal(saved.enable_purchase_requests, false, 'false is kept, not replaced by the default')
  assert.equal(saved.inspection_warning_days, 30)

  assert.deepEqual(rules.supplySettingsProblems(blank), [])
  for (const days of [0, 366, 2.5])
    assert.match(rules.supplySettingsProblems({ ...blank, inspection_warning_days: days })[0], /inspections due/, String(days))
})

test('a vendor needs a name, and a valid email when one is given', () => {
  assert.deepEqual(rules.vendorProblems({ name: 'Acme Safety', email: '' }), [])
  assert.deepEqual(rules.vendorProblems({ name: 'Acme Safety', email: 'orders@acme.example' }), [])
  assert.deepEqual(rules.vendorProblems({ name: '  ' }), ["Enter the vendor's name."])
  assert.deepEqual(rules.vendorProblems({ name: 'Acme', email: 'not an email' }), ['Enter a valid email address for the vendor.'])
})

test('what a purchase order status allows next mirrors the database', () => {
  assert.equal(rules.poAllows('draft', 'edit'), true)
  assert.equal(rules.poAllows('approved', 'edit'), false)
  assert.equal(rules.poAllows('draft', 'approve'), true)
  assert.equal(rules.poAllows('draft', 'order'), true, 'a draft goes straight out when approval is not required')
  assert.equal(rules.poAllows('draft', 'order', true), false, 'with approval required a draft is approved first')
  assert.equal(rules.poAllows('approved', 'order', true), true)
  for (const status of ['ordered', 'partially_received']) assert.equal(rules.poAllows(status, 'receive'), true, status)
  for (const status of ['draft', 'approved', 'received', 'closed', 'cancelled']) assert.equal(rules.poAllows(status, 'receive'), false, status)
  assert.equal(rules.poAllows('partially_received', 'close'), true)
  assert.equal(rules.poAllows('ordered', 'close'), false, 'nothing received yet: cancel instead')
  for (const status of ['draft', 'approved', 'ordered']) assert.equal(rules.poAllows(status, 'cancel'), true, status)
  assert.equal(rules.poAllows('partially_received', 'cancel'), false, 'something came in: close short instead')
  assert.deepEqual(rules.OPEN_PO_STATUSES, ['draft', 'approved', 'ordered', 'partially_received'])
})

test('order totals are worked out line by line to the cent, as the database does', () => {
  assert.equal(rules.poLineTotal('3', '1.005'), 3.02)
  assert.equal(rules.poLineTotal('', '4'), 0)
  assert.deepEqual(rules.poTotals([{ quantity: '3', unit_cost: '107' }, { quantity: '1', unit_cost: '3.1' }], '12', ''), {
    subtotal: 324.1,
    total: 336.1
  })
  assert.deepEqual(rules.poTotals([], null, null), { subtotal: 0, total: 0 })
})

test('order and request lines are checked, and blank lines are dropped', () => {
  assert.deepEqual(rules.poLineProblems([line()]), [])
  assert.deepEqual(rules.poLineProblems([line({ item_id: null, name: undefined })]), ['Add at least one item.'])
  assert.deepEqual(rules.poLineProblems([line({ quantity: '0' })]), ['Enter a quantity over zero for Gloves.'])
  assert.deepEqual(rules.poLineProblems([line({ quantity: '1.5', serialized: true })]), ['Gloves is ordered in whole units.'])
  assert.deepEqual(rules.poLineProblems([line({ has_variants: true })]), ['Choose a size for Gloves.'])
  assert.deepEqual(rules.poLineProblems([line({ unit_cost: '-1' })]), ['Enter a cost of zero or more for Gloves.'])
  assert.deepEqual(rules.poLineProblems([line({ unit_cost: '' })]), [], 'cost may be left for the vendor price')
  assert.deepEqual(rules.poLineProblems([line({ unit_cost: '' })], { costRequired: true }), ['Enter the cost of Gloves.'])
  assert.deepEqual(
    rules.poLineProblems([line({ item_id: null, name: undefined, description: 'Custom signs', quantity: '' })]),
    ['Enter a quantity over zero for Custom signs.'],
    'a free-text line is named by its description'
  )

  assert.deepEqual(
    rules.poLinesPayload([
      line({ id: 'line-1', variant_id: LARGE, note: ' rush ' }),
      line({ item_id: null, description: '   ' }),
      line({ item_id: null, description: ' Custom signs ', quantity: ' 4 ', unit_cost: '' })
    ]),
    [
      { id: 'line-1', item_id: GLOVES, variant_id: LARGE, quantity: '2', unit_cost: '3.50', note: 'rush' },
      { description: 'Custom signs', quantity: '4', unit_cost: '' }
    ]
  )
  assert.equal(rules.poOutstanding({ quantity_ordered: 10, quantity_received: 4 }), 6)
  assert.equal(rules.poOutstanding({ quantity_ordered: 10, quantity_received: 12 }), 0)
})

test('receiving is checked against what is still to come, with lots, expiry and serials', () => {
  assert.deepEqual(rules.receiveProblems([received()], TODAY), [])
  assert.deepEqual(rules.receiveProblems([received({ quantity: '' }), received({ quantity: '0' })], TODAY), ['Enter what was received.'])
  assert.deepEqual(rules.receiveProblems([received({ quantity: '11' })], TODAY), ['Only 10 of Gloves is still to come on this order.'])
  assert.deepEqual(rules.receiveProblems([received({ quantity: '-1' })], TODAY), ['Enter the quantity received for Gloves.'])
  assert.deepEqual(rules.receiveProblems([received({ lot_tracking: true })], TODAY), ['Enter the lot number for Gloves.'])
  assert.deepEqual(rules.receiveProblems([received({ expiration_tracking: true })], TODAY), ['Enter the expiration date for Gloves.'])
  assert.deepEqual(rules.receiveProblems([received({ expires_on: '2026-12-01' })], TODAY), ['Gloves is already expired.'])
  assert.deepEqual(rules.receiveProblems([received({ serialized: true, quantity: '2.5' })], TODAY), ['Gloves is received in whole units.'])
  assert.deepEqual(rules.receiveProblems([received({ serialized: true, quantity: '2' })], TODAY), [], 'serials may be numbered by the system')
  assert.deepEqual(rules.receiveProblems([received({ serialized: true, quantity: '2', serials: ['A1', 'A2'] })], TODAY), [])
  assert.deepEqual(rules.receiveProblems([received({ serialized: true, quantity: '2', serials: ['A1', ' '] })], TODAY), [
    'Enter a serial number for each of the 2 units of Gloves, or none.'
  ])
})

test('what a purchase request status allows next', () => {
  assert.equal(rules.prAllows('submitted', 'decide'), true)
  assert.equal(rules.prAllows('approved', 'decide'), false)
  assert.equal(rules.prAllows('approved', 'order'), true)
  assert.equal(rules.prAllows('submitted', 'order'), false)
  for (const status of ['submitted', 'approved']) assert.equal(rules.prAllows(status, 'cancel'), true, status)
  for (const status of ['rejected', 'ordered', 'cancelled']) assert.equal(rules.prAllows(status, 'cancel'), false, status)
})

test('what a count status allows next, and how far it has got', () => {
  for (const action of ['record', 'submit']) {
    assert.equal(rules.countAllows('in_progress', action), true, action)
    assert.equal(rules.countAllows('submitted', action), false, action)
  }
  for (const action of ['approve', 'reopen']) {
    assert.equal(rules.countAllows('submitted', action), true, action)
    assert.equal(rules.countAllows('in_progress', action), false, action)
  }
  assert.equal(rules.countAllows('submitted', 'cancel'), true)
  assert.equal(rules.countAllows('completed', 'cancel'), false)

  assert.deepEqual(
    rules.countProgress([
      { expected: 5, counted: 5 },
      { expected: 5, counted: 3 },
      { expected: 2, counted: null }
    ]),
    { counted: 2, total: 3, differences: 1 }
  )
})

test('inspections: due dates, what may be recorded, and the next date', () => {
  assert.equal(rules.dueState(null, TODAY, 14), 'none')
  assert.equal(rules.dueState('2026-12-06', TODAY, 14), 'overdue')
  assert.equal(rules.dueState(TODAY, TODAY, 14), 'due_soon')
  assert.equal(rules.dueState('2026-12-21', TODAY, 14), 'due_soon')
  assert.equal(rules.dueState('2026-12-22', TODAY, 14), 'ok')

  const pass = { result: 'pass', condition: 'good', deficiencies: '', inspected_on: TODAY, next_inspection_on: '' }

  assert.deepEqual(rules.inspectionProblems(pass, TODAY), [])
  assert.deepEqual(rules.inspectionProblems({ ...pass, result: '' }, TODAY), ['Choose pass or fail.'])
  assert.deepEqual(rules.inspectionProblems({ ...pass, result: 'fail' }, TODAY), ['Describe what failed.'])
  assert.deepEqual(rules.inspectionProblems({ ...pass, condition: 'unsafe' }, TODAY), ["A damaged or unsafe unit can't pass."])
  assert.deepEqual(rules.inspectionProblems({ ...pass, inspected_on: '2026-12-08' }, TODAY), ["The inspection date can't be in the future."])
  assert.deepEqual(rules.inspectionProblems({ ...pass, next_inspection_on: TODAY }, TODAY), ['The next inspection must be after this one.'])

  assert.equal(rules.nextInspection(TODAY, 180), '2027-06-05')
  assert.equal(rules.nextInspection(TODAY, 180, '2027-01-01'), '2027-01-01', 'a date given wins')
  assert.equal(rules.nextInspection(TODAY, null), null)
})

test('kits: each line, the kit as a whole, and what to put back', () => {
  const ok = { expected_quantity: 4, current_quantity: 4, expires_on: '2027-06-01' }

  assert.equal(rules.kitContentState(ok, TODAY, 14), 'ok')
  assert.equal(rules.kitContentState({ ...ok, expires_on: '2026-12-01' }, TODAY, 14), 'expired')
  assert.equal(rules.kitContentState({ ...ok, current_quantity: 0, expires_on: '2026-12-01' }, TODAY, 14), 'short', 'nothing left to be expired')
  assert.equal(rules.kitContentState({ ...ok, current_quantity: 2 }, TODAY, 14), 'short')
  assert.equal(rules.kitContentState({ ...ok, expires_on: '2026-12-15' }, TODAY, 14), 'expiring')

  assert.equal(rules.kitStatusFor('ready', [ok], TODAY), 'ready')
  assert.equal(rules.kitStatusFor('ready', [ok, { ...ok, current_quantity: 1 }], TODAY), 'needs_restock')
  assert.equal(rules.kitStatusFor('ready', [{ ...ok, current_quantity: 1 }, { ...ok, expires_on: '2026-11-30' }], TODAY), 'expired', 'expired before short')
  assert.equal(rules.kitStatusFor('out_of_service', [{ ...ok, current_quantity: 0 }], TODAY), 'out_of_service')
  assert.equal(rules.kitStatusFor('archived', [], TODAY), 'archived')

  assert.deepEqual(
    rules.kitShortfall([
      { id: 'a', expected_quantity: 4, current_quantity: 1 },
      { id: 'b', expected_quantity: 2, current_quantity: 2 }
    ]),
    [{ content_id: 'a', quantity: 3 }]
  )
})

test('recalls: which action fits what was found, and lot and serial lists', () => {
  assert.equal(rules.recallActionAllowed({ match_kind: 'lot', held: false }, 'quarantine'), true)
  assert.equal(rules.recallActionAllowed({ match_kind: 'serial', held: false }, 'remove'), true)
  assert.equal(rules.recallActionAllowed({ match_kind: 'serial', held: true }, 'quarantine'), false, 'a unit with a person comes back first')
  assert.equal(rules.recallActionAllowed({ match_kind: 'serial', held: true }, 'clear'), true)
  assert.equal(rules.recallActionAllowed({ match_kind: 'assignment', held: false }, 'remove'), false)
  assert.equal(rules.recallActionAllowed({ match_kind: 'stock', held: false }, 'quarantine'), false, 'plain stock has no lot to hold')
  assert.equal(rules.recallActionAllowed({ match_kind: 'stock', held: false }, 'remove'), true)

  assert.deepEqual(rules.numberList('L1, L2\nL3\n\n L1 ,'), ['L1', 'L2', 'L3'])
  assert.deepEqual(rules.numberList('  '), [])
})
