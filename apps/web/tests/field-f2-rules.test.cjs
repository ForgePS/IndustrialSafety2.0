/**
 * Field slice F2 (scan, location and equipment): unit tests for the F2 part of src/lib/forgeFieldRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f2-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFieldRules.ts'))

const view = (routes, permissions) => ({ moduleRoutes: new Set(routes), permissions: new Set(permissions) })
const ASSET = { type: 'asset', id: 'a1', locationId: 'l1' }
const menu = () => [
  { id: 'open_record', label: 'Open asset record', description: 'Full record', href: '/assets/a1' },
  { id: 'report_issue', label: 'Report an issue', description: '' }
]

test('scan pages, equipment and locations light up the Scan tab', () => {
  assert.equal(rules.activeFieldTab('/scan/abc'), 'scan')
  assert.equal(rules.activeFieldTab('/scan/abc/issue'), 'scan')
  assert.equal(rules.activeFieldTab('/field/equipment'), 'scan')
  assert.equal(rules.activeFieldTab('/field/equipment/a1'), 'scan')
  assert.equal(rules.activeFieldTab('/field/location/l1'), 'scan')
  assert.equal(rules.activeFieldTab('/scanner'), null)
  assert.equal(rules.activeFieldTab('/field/work'), 'work')
})

test('in the Field app, equipment opens its Field page when the person can see assets', () => {
  const actions = rules.fieldScanActions(menu(), ASSET, view(['/assets'], ['assets_equipment.view']))

  assert.equal(actions[0].href, '/field/equipment/a1')
  assert.equal(actions[0].label, 'Equipment details')
  assert.equal(actions[1].id, 'report_issue')
  assert.equal(actions.length, 2)
})

test('without the assets module or permission, the scan menu is unchanged', () => {
  assert.equal(rules.fieldScanActions(menu(), ASSET, view([], ['assets_equipment.view']))[0].href, '/assets/a1')
  assert.equal(rules.fieldScanActions(menu(), ASSET, view(['/assets'], []))[0].href, '/assets/a1')
})

test('other targets keep their record link; a location gets its overview', () => {
  const vehicle = [{ id: 'open_record', label: 'Open vehicle', description: '', href: '/fleet/v1' }]

  assert.equal(rules.fieldScanActions(vehicle, { type: 'vehicle', id: 'v1' }, view(['/assets'], ['assets_equipment.view']))[0].href, '/fleet/v1')

  const location = rules.fieldScanActions([], { type: 'location', id: 'l1', locationId: 'l1' }, view([], []))

  assert.deepEqual(
    location.map(action => [action.id, action.href]),
    [['open_record', '/field/location/l1']]
  )
})

test('reporting a problem on scanned equipment opens the Field form (F7b), unless the person must identify first', () => {
  const problem = { id: 'report_issue', label: 'Report an issue', description: '' }
  const href = (action, target) => rules.fieldScanActions([action], target, view([], [])).find(item => item.id === 'report_issue').href

  assert.equal(href(problem, { ...ASSET, token: 'abc123' }), '/field/report/equipment?code=abc123')
  assert.equal(href(problem, { type: 'vehicle', id: 'v1', token: 'abc123' }), '/field/report/equipment?code=abc123')
  assert.equal(href(problem, { type: 'area', id: 'r1', token: 'abc123' }), undefined, 'a place keeps the scan page')
  assert.equal(href({ ...problem, locked: 'identify' }, { ...ASSET, token: 'abc123' }), undefined)
})

test('the service change offered follows the status', () => {
  assert.equal(rules.serviceChangeFor('active'), 'out_of_service')
  assert.equal(rules.serviceChangeFor('maintenance'), 'out_of_service')
  assert.equal(rules.serviceChangeFor('reserved'), 'out_of_service')
  assert.equal(rules.serviceChangeFor('out_of_service'), 'active')
  assert.equal(rules.serviceChangeFor('retired'), null)
  assert.equal(rules.serviceChangeFor(null), null)
})

test('out of service needs a reason; return to service does not', () => {
  assert.match(rules.validateServiceChange('out_of_service', '  '), /why/)
  assert.equal(rules.validateServiceChange('out_of_service', 'Hydraulic leak'), null)
  assert.equal(rules.validateServiceChange('active', null), null)
  assert.match(rules.validateServiceChange('retired', 'x'), /Choose/)
  assert.match(rules.validateServiceChange('out_of_service', 'x'.repeat(501)), /500/)
})

test('equipment search matches every word across number, name, serial and type', () => {
  const asset = { asset_number: 'FL-12', name: 'Forklift Toyota', serial_number: 'SN998', asset_type: 'forklift' }

  assert.equal(rules.matchesEquipmentSearch(asset, ''), true)
  assert.equal(rules.matchesEquipmentSearch(asset, 'fl-12'), true)
  assert.equal(rules.matchesEquipmentSearch(asset, 'toyota sn998'), true)
  assert.equal(rules.matchesEquipmentSearch(asset, 'toyota crane'), false)
})

test('equipment sorts out of service first, then by number naturally', () => {
  const rows = [
    { asset_number: 'A-10', status: 'active' },
    { asset_number: 'A-2', status: 'active' },
    { asset_number: 'A-30', status: 'out_of_service' }
  ]

  assert.deepEqual(
    rows.sort(rules.compareEquipment).map(row => row.asset_number),
    ['A-30', 'A-2', 'A-10']
  )
})
