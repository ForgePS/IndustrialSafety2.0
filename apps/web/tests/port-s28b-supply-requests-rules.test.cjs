/**
 * Port slice 28b (supply requests and request stations): unit tests for the request rules in
 * src/lib/forgeSupplyRules.ts and the scan menu for a request station in src/lib/forgeScanRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s28b-supply-requests-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeSupplyRules.ts'))
const scan = require(path.join(__dirname, '../src/lib/forgeScanRules.ts'))

const GLOVES = '11111111-1111-4111-8111-111111111111'
const BOOTS = '33333333-3333-4333-8333-333333333333'
const NINE = '44444444-4444-4444-8444-444444444444'
const PERSON = '22222222-2222-4222-8222-222222222222'

const items = new Map([
  [GLOVES, { item_id: GLOVES, name: 'Gloves', max_per_request: 10, available: 4, variants: [] }],
  [BOOTS, { item_id: BOOTS, name: 'Boots', max_per_request: null, available: 0, variants: [{ id: NINE, name: 'Size 9' }] }]
])

const line = (data = {}) => ({ item_id: null, variant_id: null, custom_name: '', quantity: '1', ...data })
const request = (data = {}) => ({ requester_kind: 'employee', personnel_id: PERSON, requester_name: '', lines: [], ...data })

test('what each status allows next mirrors the database', () => {
  assert.equal(rules.requestAllows('submitted', 'review'), true)
  assert.equal(rules.requestAllows('in_review', 'review'), false)
  for (const status of ['submitted', 'in_review', 'backordered']) {
    assert.equal(rules.requestAllows(status, 'approve'), true, status)
    assert.equal(rules.requestAllows(status, 'deny'), true, status)
    assert.equal(rules.requestAllows(status, 'fulfil'), false, status)
  }
  assert.equal(rules.requestAllows('approved', 'deny'), false, 'deny only before anything is reserved')
  assert.equal(rules.requestAllows('approved', 'ready'), true)
  assert.equal(rules.requestAllows('ready', 'ready'), false)
  for (const status of ['approved', 'ready', 'partially_fulfilled']) assert.equal(rules.requestAllows(status, 'fulfil'), true, status)
  for (const status of ['fulfilled', 'denied', 'cancelled']) {
    assert.equal(rules.requestAllows(status, 'cancel'), false, status)
    assert.equal(rules.isOpenRequest(status), false, status)
  }
  assert.deepEqual(rules.OPEN_REQUEST_STATUSES.filter(status => rules.requestAllows(status, 'cancel')), rules.OPEN_REQUEST_STATUSES)
})

test('a request needs an item, the person and quantities in range', () => {
  assert.deepEqual(rules.requestProblems(request({ lines: [line()] }), items, null), ['Add at least one item.'])
  assert.deepEqual(rules.requestProblems(request({ personnel_id: null, lines: [line({ item_id: GLOVES })] }), items, null), [
    'Choose who the supplies are for.'
  ])
  assert.deepEqual(
    rules.requestProblems(request({ requester_kind: 'contractor', personnel_id: null, lines: [line({ item_id: GLOVES })] }), items, null),
    ['Enter your name.']
  )
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: GLOVES, quantity: '0' })] }), items, null), [
    'Enter a quantity over zero for Gloves.'
  ])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: GLOVES, quantity: '11' })] }), items, null), [
    'You can request at most 10 of Gloves at a time.'
  ])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: GLOVES, quantity: '10' })] }), items, null), [])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: GLOVES, quantity: 'abc' })] }), items, null), [
    'Enter a quantity over zero for Gloves.'
  ])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: '55555555-5555-4555-8555-555555555555' })] }), items, null), [
    "An item on the list can't be requested here."
  ])
  assert.equal(
    rules.requestProblems(request({ lines: Array.from({ length: 51 }, () => line({ item_id: GLOVES })) }), items, null)[0],
    'A request can have at most 50 items.'
  )
})

test('sizes, out-of-stock items and custom items follow the station', () => {
  const open = { allow_custom_items: true, allow_out_of_stock: true }
  const strict = { allow_custom_items: false, allow_out_of_stock: false }

  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: BOOTS })] }), items, open), ['Choose a size for Boots.'])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: BOOTS, variant_id: NINE })] }), items, open), [])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ item_id: BOOTS, variant_id: NINE })] }), items, strict), [
    'Boots is out of stock here.'
  ])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ custom_name: 'Face shield' })] }), items, open), [])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ custom_name: 'Face shield' })] }), items, strict), [
    'This station takes requests for listed items only.'
  ])
  assert.deepEqual(rules.requestProblems(request({ lines: [line({ custom_name: 'Face shield' })] }), items, null), [], 'the team may add anything')
})

test('request lines go to the database without blank lines', () => {
  assert.deepEqual(
    rules.requestLinesPayload([
      line({ item_id: BOOTS, variant_id: NINE, quantity: '2' }),
      line(),
      line({ custom_name: '  Face shield ', quantity: '1' })
    ]),
    [
      { item_id: BOOTS, variant_id: NINE, quantity: '2' },
      { custom_name: 'Face shield', quantity: '1' }
    ]
  )
})

test('what a station shows about stock', () => {
  assert.equal(rules.stationStockText(20, 'hidden'), null)
  assert.equal(rules.stationStockText(20, 'availability'), 'In stock')
  assert.equal(rules.stationStockText(5, 'availability'), 'Low stock')
  assert.equal(rules.stationStockText(0, 'availability'), 'Out of stock')
  assert.equal(rules.stationStockText(-2, 'exact'), 'Out of stock: 0')
  assert.equal(rules.stationStockText(12.5, 'exact'), 'In stock: 12.5')
})

test('what is still to hand over on a line', () => {
  assert.equal(rules.lineOutstanding({ quantity_approved: 5, quantity_issued: 2 }), 3)
  assert.equal(rules.lineOutstanding({ quantity_approved: 2, quantity_issued: 2 }), 0)
  assert.equal(rules.lineOutstanding({ quantity_approved: 0, quantity_issued: 0 }), 0)
})

test('a request station QR offers requests only while the station is active', () => {
  const input = { targetType: 'supply_station', token: 'abc', config: {}, supplyStationStatus: 'active' }
  const actions = scan.buildScanActions(input)

  assert.deepEqual(
    actions.map(action => [action.id, action.href]),
    [
      ['supply_request', '/scan/abc/supplies'],
      ['supply_request_status', '/scan/abc/supplies/mine']
    ]
  )
  assert.deepEqual(scan.buildScanActions({ ...input, supplyStationStatus: 'inactive' }), [])

  const [ask, mine] = actions
  const anonymous = { kind: 'anonymous' }
  const employee = { kind: 'employee', personnelId: PERSON, name: 'Pat' }

  assert.equal(scan.canUseScanAction(ask, anonymous, 'public_report'), true, 'contractors on an open QR')
  assert.equal(scan.canUseScanAction(ask, anonymous, 'employee_number'), false)
  assert.equal(scan.canUseScanAction(mine, anonymous, 'public_report'), false)
  assert.equal(scan.canUseScanAction(ask, employee, 'employee_number'), true)
  assert.equal(scan.canUseScanAction(mine, employee, 'employee_number'), true)
})
