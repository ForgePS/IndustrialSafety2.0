/**
 * Port slice 28d (supply reports, reminders and imports): unit tests for src/lib/forgeSupplyReportRules.ts, the 28d
 * settings in src/lib/forgeSupplyRules.ts and the supply import rules in src/lib/forgeImportRules.ts. The database side
 * is covered by port-s28d-supply-reports-db.cjs.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s28d-supply-reports-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const report = require(path.join(__dirname, '../src/lib/forgeSupplyReportRules.ts'))
const rules = require(path.join(__dirname, '../src/lib/forgeSupplyRules.ts'))
const imports = require(path.join(__dirname, '../src/lib/forgeImportRules.ts'))

const GLOVES = 'item-gloves'
const ROOM = 'loc-main'
const SAFETY = 'dept-safety'

const move = (data = {}) => ({
  kind: 'issue',
  item_id: GLOVES,
  variant_id: null,
  location_id: ROOM,
  department_id: SAFETY,
  quantity: -3,
  unit_cost: 1.25,
  day: '2026-11-10',
  ...data
})

test('round2 rounds half away from zero without float noise', () => {
  assert.equal(report.round2(3 * 1.005), 3.02)
  assert.equal(report.round2(-2.675), -2.68)
  assert.equal(report.round2(0.1 + 0.2), 0.3)
  assert.equal(report.round2(4), 4)
})

test('department usage: issued, returned and moved per department, item and room, inside the period', () => {
  const rows = report.departmentUsage(
    [
      move(),
      move({ quantity: -2, unit_cost: 1.5 }),
      move({ kind: 'return', quantity: 1, unit_cost: null }),
      move({ kind: 'ppe_return', quantity: 1 }),
      move({ kind: 'transfer_out', quantity: -4 }),
      move({ kind: 'transfer_in', quantity: 6 }),
      move({ kind: 'receive', quantity: 50 }),
      move({ kind: 'adjust', quantity: -1 }),
      move({ department_id: null, quantity: -7 }),
      move({ day: '2026-10-31' }),
      move({ day: '2026-12-01' })
    ],
    '2026-11-01',
    '2026-11-30'
  )

  assert.equal(rows.length, 2, 'receipts and adjustments are not usage; out-of-period rows are dropped')
  const safety = rows.find(row => row.department_id === SAFETY)

  assert.deepEqual(
    {
      issued: safety.issued,
      returned: safety.returned,
      moved_out: safety.moved_out,
      moved_in: safety.moved_in,
      net: safety.net,
      cost: safety.cost
    },
    { issued: 5, returned: 2, moved_out: 4, moved_in: 6, net: 3, cost: 6.75 }
  )
  assert.equal(
    rows.find(row => row.department_id === null).issued,
    7,
    'issues with no department are kept on their own row'
  )
  assert.equal(
    report.departmentUsage([move({ day: '2020-01-01' })], null, null).length,
    1,
    'no bounds takes everything'
  )
})

test('department usage keeps sizes and rooms apart', () => {
  const rows = report.departmentUsage(
    [move(), move({ variant_id: 'large' }), move({ location_id: 'loc-other' })],
    null,
    null
  )

  assert.equal(rows.length, 3)
})

test('item usage: every movement kind, signed net change, no reservations', () => {
  const [row, ...rest] = report.itemUsage(
    [
      move({ kind: 'receive', quantity: 20 }),
      move({ quantity: -5 }),
      move({ kind: 'return', quantity: 2 }),
      move({ kind: 'adjust', quantity: -1.5 }),
      move({ kind: 'adjust', quantity: 0.5 }),
      move({ kind: 'transfer_in', quantity: 3 }),
      move({ kind: 'transfer_out', quantity: -4 }),
      move({ kind: 'kit_restock', quantity: -2 }),
      move({ kind: 'reserve', quantity: -9 }),
      move({ kind: 'release', quantity: 9 })
    ],
    '2026-11-01',
    '2026-11-30'
  )

  assert.equal(rest.length, 0)
  assert.deepEqual(
    {
      received: row.received,
      issued: row.issued,
      returned: row.returned,
      adjusted: row.adjusted,
      moved_in: row.moved_in,
      moved_out: row.moved_out,
      kit_restock: row.kit_restock,
      net_change: row.net_change
    },
    { received: 20, issued: 5, returned: 2, adjusted: -1, moved_in: 3, moved_out: 4, kit_restock: 2, net_change: 13 }
  )
})

const reminder = (data = {}) => ({
  kind: 'stock',
  subjectId: 's1',
  stage: 'low',
  dueKey: '',
  locationId: ROOM,
  text: 'Gloves: 2 left',
  ...data
})

test('reminder keys and rights: one key per subject, stage and due date', () => {
  assert.equal(report.reminderKey(reminder()), 'stock|s1|low|')
  assert.notEqual(report.reminderKey(reminder({ stage: 'out' })), report.reminderKey(reminder()))
  assert.notEqual(
    report.reminderKey(reminder({ kind: 'assignment', dueKey: '2027-01-01' })),
    report.reminderKey(reminder({ kind: 'assignment', dueKey: '2027-02-01' }))
  )
  assert.deepEqual(report.REMINDER_RIGHT, {
    stock: 'stock',
    lot: 'stock',
    assignment: 'issue',
    serial: 'inspect',
    kit: 'inspect'
  })

  for (const link of Object.values(report.REMINDER_LINKS)) assert.match(link, /^\/supplies(\/|$)/)
})

test('the digest leaves out what was sent, groups by kind and caps each list', () => {
  assert.equal(report.reminderDigest([], new Set()), null)
  assert.equal(
    report.reminderDigest([reminder()], new Set([report.reminderKey(reminder())])),
    null,
    'nothing new, no digest'
  )

  const one = report.reminderDigest([reminder(), reminder({ subjectId: 's2', text: 'Vests: out' })], new Set())

  assert.equal(one.title, 'Safety Supplies: low stock (2)')
  assert.equal(one.link, '/supplies/orders/reorder')
  assert.equal(one.body, 'Low stock (2):\n- Gloves: 2 left\n- Vests: out')
  assert.equal(one.fresh.length, 2)

  const many = Array.from({ length: 10 }, (_, index) =>
    reminder({ kind: 'lot', subjectId: `l${index}`, stage: 'expiring', text: `Lot ${index}` })
  )
  const mixed = report.reminderDigest(
    [...many, reminder({ kind: 'assignment', subjectId: 'a1', stage: 'overdue', text: 'Pat: harness' }), reminder()],
    new Set([report.reminderKey(reminder())]),
    3
  )

  assert.equal(mixed.title, 'Safety Supplies: 11 things need attention')
  assert.equal(mixed.link, '/supplies')
  assert.match(
    mixed.body,
    /^Lots expiring \(10\):\n- Lot 0\n- Lot 1\n- Lot 2\n- and 7 more\n\nPPE due for replacement \(1\):\n- Pat: harness$/
  )
  assert.equal(mixed.fresh.length, 11, 'fresh lists every new reminder, shown or not, so all are logged')
})

test('the 28d settings have defaults, are read from a row and are checked', () => {
  const blank = rules.normalizeSupplySettings(null)

  assert.equal(blank.reminders_enabled, true)
  assert.equal(blank.ppe_replacement_warning_days, 30)
  assert.equal(blank.monthly_department_report, false)

  const saved = rules.normalizeSupplySettings({
    reminders_enabled: false,
    ppe_replacement_warning_days: 14,
    monthly_department_report: true
  })

  assert.equal(saved.reminders_enabled, false)
  assert.equal(saved.ppe_replacement_warning_days, 14)
  assert.equal(saved.monthly_department_report, true)

  assert.deepEqual(rules.supplySettingsProblems({ ...blank, ppe_replacement_warning_days: 30 }), [])
  assert.ok(rules.supplySettingsProblems({ ...blank, ppe_replacement_warning_days: 0 }).length)
  assert.ok(rules.supplySettingsProblems({ ...blank, ppe_replacement_warning_days: 366 }).length)
})

test('PPE replacement warns by the company setting', () => {
  assert.equal(rules.replacementState('2027-01-01', '2026-12-07', 30), 'expiring')
  assert.equal(rules.replacementState('2027-01-01', '2026-12-07', 14), 'ok')
  assert.equal(rules.replacementState('2026-12-01', '2026-12-07', 14), 'expired')
})

test('supply import types are wired: labels, permissions, tables, default location', () => {
  for (const type of ['supply_items', 'supply_stock']) {
    assert.ok(imports.IMPORT_TYPES.includes(type))
    assert.ok(imports.IMPORT_TYPE_LABELS[type])
  }

  assert.equal(imports.IMPORT_TYPE_PERMISSION.supply_items, 'supplies.manage')
  assert.equal(imports.IMPORT_TYPE_PERMISSION.supply_stock, 'supplies.stock')
  assert.equal(imports.IMPORT_TARGET_TABLE.supply_items, 'forge_supply_items')
  assert.equal(imports.IMPORT_TARGET_TABLE.supply_stock, 'forge_supply_movements')
  assert.ok(imports.DEFAULT_LOCATION_TYPES.includes('supply_stock'))
  assert.ok(!imports.DEFAULT_LOCATION_TYPES.includes('supply_items'), 'the catalog is company-wide')
})

test('supply headers map from 1.0-style exports', () => {
  const items = imports.mapImportHeaders('supply_items', [
    'Item number',
    'Item name',
    'UOM',
    'Min',
    'Max',
    'Reorder point',
    'Unit cost',
    'Tracking',
    'Brand'
  ])

  assert.deepEqual(items.mapping, {
    'Item number': 'item_number',
    'Item name': 'name',
    UOM: 'unit_of_measure',
    Min: 'min_quantity',
    Max: 'max_quantity',
    'Reorder point': 'reorder_point',
    'Unit cost': 'standard_cost',
    Tracking: 'inventory_type',
    Brand: 'manufacturer'
  })
  assert.deepEqual(items.missing, [])

  const stock = imports.mapImportHeaders('supply_stock', ['Item', 'Size', 'Storeroom', 'Qty', 'Lot', 'Expiration date'])

  assert.equal(stock.mapping.Storeroom, 'supply_room')
  assert.equal(stock.mapping.Qty, 'quantity')
  assert.equal(stock.mapping['Expiration date'], 'expires_on')
  assert.deepEqual(stock.missing, [])
  assert.deepEqual(imports.mappingProblems('supply_stock', { Item: 'item', Qty: 'quantity' }), [
    'Map a column to Supply room.'
  ])
})

const row = (type, record) => {
  const headers = Object.keys(record)
  const { mapping } = imports.mapImportHeaders(type, headers)

  return imports.mapImportRow(type, headers, Object.values(record), mapping, 2)
}

test('supply item rows: tracking words, ranges, the min/max rule and expiry on lots only', () => {
  const ok = row('supply_items', {
    'Item number': 'SSI-000010',
    Name: 'Nitrile gloves',
    Tracking: 'Lots',
    'Tracks expiry': 'yes',
    Min: '10',
    Max: '40',
    'Lead time (days)': '7'
  })

  assert.deepEqual(ok.problems, [])
  assert.equal(ok.mapped.inventory_type, 'lot_controlled')
  assert.equal(ok.mapped.expiration_tracking, true)
  assert.equal(imports.importRowLabel('supply_items', ok.mapped, 2), 'SSI-000010 · Nitrile gloves')
  assert.deepEqual(imports.importMatchKeys('supply_items', ok.mapped), ['item:ssi-000010', 'name:nitrile gloves'])

  assert.equal(row('supply_items', { Name: 'Harness', Tracking: 'PPE' }).mapped.inventory_type, 'employee_assigned')

  const bad = row('supply_items', {
    Name: 'Vest',
    Tracking: 'consumable',
    'Tracks expiry': 'yes',
    Min: '10',
    Max: '5',
    'Pack size': '0',
    'Lead time (days)': '2.5',
    'Replace after (days)': '0'
  })

  assert.ok(bad.problems.includes("The maximum can't be less than the minimum."))
  assert.ok(bad.problems.includes('Expiry is kept per lot: make the tracking lot_controlled.'))
  assert.ok(bad.problems.includes('Pack size must be more than 0.'))
  assert.ok(bad.problems.some(problem => problem.startsWith('Lead time')))
  assert.ok(bad.problems.some(problem => problem.startsWith('Replace after')))
  assert.deepEqual(imports.supplyRowProblems('supply_items', { min_quantity: -1 }), ["Min quantity can't be negative."])
})

test('supply stock rows: quantity over zero, cost not negative, expiry after receipt; no match keys', () => {
  const ok = row('supply_stock', {
    Item: 'SSI-000010',
    Size: 'L',
    'Supply room': 'MAIN',
    Quantity: '24',
    Lot: 'A1',
    'Expires on': '2027-06-30',
    'Received on': '2026-12-01'
  })

  assert.deepEqual(ok.problems, [])
  assert.equal(imports.importRowLabel('supply_stock', ok.mapped, 2), 'SSI-000010 · L · MAIN · × 24')
  assert.deepEqual(
    imports.importMatchKeys('supply_stock', ok.mapped),
    [],
    'opening stock is always added, never matched'
  )

  const bad = row('supply_stock', {
    Item: 'Gloves',
    'Supply room': 'MAIN',
    Quantity: '0',
    'Unit cost': '-1',
    'Expires on': '2026-01-01',
    'Received on': '2026-12-01'
  })

  assert.deepEqual(
    bad.problems,
    [`Unit cost "-1" isn't a number.`, 'Quantity must be more than 0.', 'Expires on is before Received on.'],
    'the number parser refuses a negative first'
  )
  assert.deepEqual(imports.supplyRowProblems('supply_stock', { quantity: 2, unit_cost: -1 }), [
    "Unit cost can't be negative."
  ])
})

test('tracking flags follow the item type, as the database sets them', () => {
  assert.deepEqual(imports.supplyTracking('serialized'), {
    serial_tracking: true,
    lot_tracking: false,
    assign_to_employee: false
  })
  assert.deepEqual(imports.supplyTracking('lot_controlled'), {
    serial_tracking: false,
    lot_tracking: true,
    assign_to_employee: false
  })
  assert.deepEqual(imports.supplyTracking('employee_assigned'), {
    serial_tracking: false,
    lot_tracking: false,
    assign_to_employee: true
  })
  assert.deepEqual(imports.supplyTracking('consumable'), {
    serial_tracking: false,
    lot_tracking: false,
    assign_to_employee: false
  })
})
