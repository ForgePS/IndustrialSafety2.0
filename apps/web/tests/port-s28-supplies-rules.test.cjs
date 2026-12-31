/**
 * Port slice 28 (Safety Supplies): unit tests for src/lib/forgeSupplyRules.ts (mirrors of the SQL rules).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s28-supplies-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeSupplyRules.ts'))

const ITEM = '11111111-1111-4111-8111-111111111111'
const PERSON = '22222222-2222-4222-8222-222222222222'

test('returned PPE: only good or fair goes back to stock', () => {
  assert.equal(rules.returnDisposition('good'), 'return_to_stock')
  assert.equal(rules.returnDisposition('fair'), 'return_to_stock')
  assert.equal(rules.returnDisposition('good', 'scrap'), 'scrap', 'good PPE may still be scrapped on purpose')
  assert.equal(rules.returnDisposition('damaged'), 'scrap')
  assert.equal(rules.returnDisposition('unsafe', 'return_to_stock'), 'scrap')
  assert.equal(rules.returnDisposition('lost'), 'lost')
})

test('settings fill in defaults and check the expiry warning window', () => {
  assert.deepEqual(rules.normalizeSupplySettings(null), rules.DEFAULT_SUPPLY_SETTINGS)
  assert.deepEqual(rules.normalizeSupplySettings({ allow_negative_stock: true, expiry_warning_days: 14 }), {
    ...rules.DEFAULT_SUPPLY_SETTINGS,
    allow_negative_stock: true,
    expiry_warning_days: 14
  })
  assert.equal(rules.normalizeSupplySettings({ require_signature: false }).require_signature, false)
  assert.deepEqual(rules.supplySettingsProblems(rules.DEFAULT_SUPPLY_SETTINGS), [])
  for (const days of [0, 366, 2.5])
    assert.equal(rules.supplySettingsProblems({ ...rules.DEFAULT_SUPPLY_SETTINGS, expiry_warning_days: days }).length, 1)
})

test('inventory type sets the tracking; serial and lot together, or expiry without lots, are refused', () => {
  assert.deepEqual(rules.trackingFor('serialized'), { serial_tracking: true, lot_tracking: false, assign_to_employee: false })
  assert.deepEqual(rules.trackingFor('lot_controlled'), { serial_tracking: false, lot_tracking: true, assign_to_employee: false })
  assert.deepEqual(rules.trackingFor('employee_assigned'), { serial_tracking: false, lot_tracking: false, assign_to_employee: true })
  assert.deepEqual(rules.trackingFor('consumable'), { serial_tracking: false, lot_tracking: false, assign_to_employee: false })

  const base = { inventory_type: 'consumable', lot_tracking: false, serial_tracking: false, expiration_tracking: false }

  assert.deepEqual(rules.itemTrackingProblems(base), [])
  assert.deepEqual(rules.itemTrackingProblems({ ...base, lot_tracking: true, expiration_tracking: true }), [])
  assert.match(rules.itemTrackingProblems({ ...base, lot_tracking: true, serial_tracking: true })[0], /not both/)
  assert.match(rules.itemTrackingProblems({ ...base, expiration_tracking: true })[0], /lot tracking/)
})

test('quantities and money', () => {
  assert.equal(rules.numberOrNull(''), null)
  assert.equal(rules.numberOrNull('  '), null)
  assert.equal(rules.numberOrNull(null), null)
  assert.equal(rules.numberOrNull('abc'), null)
  assert.equal(rules.numberOrNull('2.5'), 2.5)
  assert.equal(rules.numberOrNull(0), 0)
  assert.equal(rules.formatQuantity('12.0000'), '12')
  assert.equal(rules.formatQuantity(2.5), '2.5')
  assert.equal(rules.formatQuantity(1 / 3), '0.3333')
  assert.equal(rules.formatQuantity(null), '')
  assert.equal(rules.formatMoney(1234.5), '$1,234.50')
  assert.equal(rules.formatMoney(''), '')
})

test('stock state against the reorder point', () => {
  assert.equal(rules.stockState(0, 5), 'out')
  assert.equal(rules.stockState(-2, null), 'out')
  assert.equal(rules.stockState(5, 5), 'low')
  assert.equal(rules.stockState(6, 5), 'ok')
  assert.equal(rules.stockState(1, null), 'ok', 'no reorder point: only out counts')
})

test('suggested order: reorder quantity, else up to the maximum, else back to the reorder point', () => {
  assert.equal(rules.suggestedOrder({ available: 2, reorder_point: 5, max_quantity: 20, reorder_quantity: 12 }), 12)
  assert.equal(rules.suggestedOrder({ available: 2, reorder_point: 5, max_quantity: 20, reorder_quantity: null }), 18)
  assert.equal(rules.suggestedOrder({ available: 2, reorder_point: 5, max_quantity: null, reorder_quantity: 0 }), 3)
  assert.equal(rules.suggestedOrder({ available: 9, reorder_point: 5, max_quantity: null, reorder_quantity: null }), 0)
})

test('dates: today in the company time zone, adding days, display', () => {
  const late = new Date('2026-12-08T03:00:00Z')

  assert.equal(rules.todayIn('America/Chicago', late), '2026-12-07')
  assert.equal(rules.todayIn('UTC', late), '2026-12-08')
  assert.equal(rules.addDays('2026-12-30', 3), '2027-01-02')
  assert.equal(rules.addDays('2026-03-07', 1), '2026-03-08')
  assert.equal(rules.formatDate('2026-12-07'), 'Dec 7, 2026')
  assert.equal(rules.formatDate(null), '')
})

test('lot expiry and PPE replacement standing', () => {
  const today = '2026-12-07'

  assert.equal(rules.expiryState(null, today, 30), 'none')
  assert.equal(rules.expiryState('2026-12-06', today, 30), 'expired')
  assert.equal(rules.expiryState('2026-12-07', today, 30), 'expiring', 'expires today: still usable, but warn')
  assert.equal(rules.expiryState('2027-01-06', today, 30), 'expiring')
  assert.equal(rules.expiryState('2027-01-07', today, 30), 'ok')
  assert.equal(rules.replacementState('2026-12-20', today), 'expiring')
  assert.equal(rules.replacementState('2026-11-20', today), 'expired')
})

test('FEFO takes the first-expiring lot first and skips expired, quarantined and empty lots', () => {
  const today = '2026-12-07'
  const lots = [
    { id: 'no-expiry', expires_on: null, received_on: '2026-01-01', status: 'current', quantity: 5 },
    { id: 'late', expires_on: '2027-06-01', received_on: '2026-02-01', status: 'current', quantity: 5 },
    { id: 'soon-b', expires_on: '2027-01-01', received_on: '2026-03-01', status: 'current', quantity: 5 },
    { id: 'soon-a', expires_on: '2027-01-01', received_on: '2026-02-01', status: 'current', quantity: 5 },
    { id: 'expired', expires_on: '2026-12-01', received_on: '2026-01-01', status: 'current', quantity: 5 },
    { id: 'quarantined', expires_on: '2026-12-20', received_on: '2026-01-01', status: 'quarantined', quantity: 5 },
    { id: 'empty', expires_on: '2026-12-15', received_on: '2026-01-01', status: 'depleted', quantity: 0 }
  ]

  assert.deepEqual(
    rules.fefoOrder(lots, today).map(lot => lot.id),
    ['soon-a', 'soon-b', 'late', 'no-expiry']
  )
})

test('issue cart problems', () => {
  const items = new Map([
    [ITEM, { id: ITEM, name: 'Harness', serial_tracking: true, lot_tracking: false, assign_to_employee: true, has_variants: true }]
  ])
  const line = { item_id: ITEM, variant_id: null, quantity: '2', lot_id: null, serial_ids: ['a'], assign: true }

  assert.deepEqual(
    rules.cartProblems({ personnel_id: null, recipient_name: ' ', signature: null, lines: [] }, items, { require_signature: true }),
    ['Add at least one item.', 'Enter who is receiving the supplies.', 'The person receiving the supplies must sign.']
  )
  assert.deepEqual(
    rules.cartProblems({ personnel_id: null, recipient_name: 'Visitor', signature: 'data:', lines: [line] }, items, {
      require_signature: true
    }),
    [
      'Choose a size for Harness.',
      'Choose the 2 unit(s) of Harness being issued.',
      'Harness is assigned to a person: choose who is receiving it.'
    ]
  )
  assert.deepEqual(
    rules.cartProblems(
      { personnel_id: PERSON, recipient_name: '', signature: null, lines: [{ ...line, variant_id: ITEM, serial_ids: ['a', 'b'] }] },
      items,
      { require_signature: false }
    ),
    []
  )
  assert.deepEqual(
    rules.cartProblems({ personnel_id: PERSON, recipient_name: '', signature: null, lines: [{ ...line, quantity: '0' }] }, items, {
      require_signature: false
    }).slice(0, 1),
    ['Enter a quantity over zero for Harness.']
  )
  assert.deepEqual(
    rules.cartProblems({ personnel_id: PERSON, recipient_name: '', signature: null, lines: [{ ...line, item_id: PERSON }] }, items, {
      require_signature: false
    }),
    ['An item in the list was not found.']
  )
})

test('input helpers', () => {
  assert.equal(rules.isUuid(ITEM), true)
  assert.equal(rules.isUuid('nope'), false)
  assert.equal(rules.uuidOrNull('x'), null)
  assert.equal(rules.text('  hello  ', 3), 'hel')
  assert.equal(rules.text('   ', 10), null)
  assert.equal(rules.text(5, 10), null)
  assert.equal(rules.flag('on'), true)
  assert.equal(rules.flag('true'), true)
  assert.equal(rules.flag('false'), false)
  assert.equal(rules.dateOrNull('2026-12-07'), '2026-12-07')
  assert.equal(rules.dateOrNull('12/07/2026'), null)
  assert.equal(rules.numberText(''), '')
  assert.equal(rules.numberText('3.50'), '3.5')
  assert.equal(rules.numberText('abc'), 'not a number')
  assert.equal(rules.pick('cabinet', rules.ROOM_KINDS, 'supply_room'), 'cabinet')
  assert.equal(rules.pick('garage', rules.ROOM_KINDS, 'supply_room'), 'supply_room')
  assert.match(rules.friendly('new row violates check constraint "x"'), /out of range/)
  assert.equal(rules.friendly('Not enough stock.'), 'Not enough stock.')
})

test('every vocabulary value has a label', () => {
  for (const [values, labels] of [
    [rules.INVENTORY_TYPES, rules.INVENTORY_TYPE_LABELS],
    [rules.ROOM_KINDS, rules.ROOM_KIND_LABELS],
    [rules.MOVEMENT_KINDS, rules.MOVEMENT_LABELS],
    [rules.SERIAL_STATUSES, rules.SERIAL_STATUS_LABELS],
    [rules.RETURN_CONDITIONS, rules.RETURN_CONDITION_LABELS]
  ])
    for (const value of values) assert.ok(labels[value], `label for ${value}`)
})

test('item numbers: each refused field is named, and prices or thousands as people type them are read', () => {
  const ok = values => {
    const { numbers, problems } = rules.itemNumbers(values)

    assert.deepEqual(problems, [])

    return numbers
  }

  assert.equal(ok({ standard_cost: '$12.50' }).standard_cost, '12.5')
  assert.equal(ok({ standard_cost: '$1,250.00' }).standard_cost, '1250')
  assert.equal(ok({ max_quantity: '1,000' }).max_quantity, '1000')
  assert.equal(ok({ min_quantity: ' 0 ', max_quantity: '10' }).min_quantity, '0', 'a minimum of zero is kept')
  assert.ok(Object.values(ok({})).every(value => value === ''))
  for (const key of ['package_quantity', 'replace_after_days', 'inspection_interval_days', 'max_per_request'])
    assert.equal(ok({ [key]: '0' })[key], '', key + ' of zero means not set')

  const problem = values => rules.itemNumbers(values).problems.join(' ')

  assert.match(problem({ package_quantity: '100 ct' }), /Per package: enter a number only, not "100 ct"/)
  assert.match(problem({ standard_cost: '1,2' }), /Standard cost/)
  assert.match(problem({ lead_time_days: '7-10' }), /Lead time/)
  assert.match(problem({ lead_time_days: '2.5' }), /Lead time \(days\) must be a whole number/)
  assert.match(problem({ reorder_point: '-1' }), /Reorder at can't be below zero/)
  assert.match(problem({ replace_after_days: '99999999999' }), /too large/)
  assert.match(problem({ min_quantity: '20', max_quantity: '10' }), /Maximum can't be less than Minimum/)
  assert.equal(rules.itemNumbers({ lead_time_days: 'x', package_quantity: 'y' }).problems.length, 2)
})
