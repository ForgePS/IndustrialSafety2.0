/**
 * Field slice F8a (crane, machine, warehouse and manufacturing screens): unit tests for
 * src/lib/forgeFieldModuleRules.ts and what it adds to the Home tiles, the scan menu and My records.
 * Run from apps/web: node --experimental-strip-types --test tests/field-f8a-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const lib = name => require(path.join(__dirname, '../src/lib', name))
const rules = lib('forgeFieldModuleRules.ts')
const field = lib('forgeFieldRules.ts')
const ops = lib('forgeFieldOpsRules.ts')
const view = (routes, permissions = []) => ({ moduleRoutes: new Set(routes), permissions: new Set(permissions) })

test('the last check is "today" by the company\'s day, not the server\'s', () => {
  const now = new Date('2026-12-21T04:30:00Z') // still 20 December in Chicago
  const evening = { performed_at: '2026-12-20T23:00:00Z', result: 'pass' }

  assert.deepEqual(rules.lastCheckText(evening, 'America/Chicago', now), { today: true, text: 'Checked today at 5:00 PM, passed' })
  assert.deepEqual(rules.lastCheckText(evening, 'UTC', now), { today: false, text: 'Last check Dec 20, passed' })
  assert.deepEqual(rules.lastCheckText({ performed_at: '2026-12-18T12:00:00Z', result: 'fail' }, 'UTC', now), { today: false, text: 'Last check Dec 18, failed' })
  assert.deepEqual(rules.lastCheckText(null, 'UTC', now), { today: false, text: 'No check in 14 days' })
})

test('rack inspection due dates in words', () => {
  assert.equal(rules.rackDueText('2026-12-20', '2026-12-21'), 'Inspection overdue since Dec 20')
  assert.equal(rules.rackDueText('2026-12-21', '2026-12-21'), 'Inspection due today')
  assert.equal(rules.rackDueText('2027-01-03', '2026-12-21'), 'Inspection due Jan 3')
  assert.equal(rules.rackDueText(null, '2026-12-21'), null)
})

test('search needs every word, in any part and any case', () => {
  assert.equal(rules.matchesWords('BRIDGE 12', 'Bridge crane', 'CR-12', null), true)
  assert.equal(rules.matchesWords('bridge 13', 'Bridge crane', 'CR-12'), false)
  assert.equal(rules.matchesWords('', 'anything'), true)
})

test('records that must not be used are red and come first; the rest keep their order', () => {
  assert.equal(rules.statusTone('out_of_service'), 'danger')
  assert.equal(rules.statusTone('safety_hold'), 'danger')
  assert.equal(rules.statusTone('removed'), 'danger')
  assert.equal(rules.statusTone('restricted'), 'warning')
  assert.equal(rules.statusTone('active'), 'default')
  assert.equal(rules.statusTone(null), 'default')

  const rows = ['active', 'restricted', 'in_service', 'out_of_service'].map((status, id) => ({ id, status }))

  assert.deepEqual(
    rules.byTone(rows, row => rules.statusTone(row.status)).map(row => row.id),
    [3, 1, 0, 2]
  )
})

test('without a connection nothing is sent', async () => {
  let sent = 0

  const result = await rules.sendOnline(
    async () => {
      sent++

      return {}
    },
    () => false
  )

  assert.equal(sent, 0)
  assert.deepEqual(result, { error: rules.NO_CONNECTION })
})

test('a dropped connection becomes a message; answers and errors from the server pass through', async () => {
  const online = () => true

  assert.deepEqual(await rules.sendOnline(() => Promise.reject(new TypeError('Failed to fetch')), online), { error: rules.LOST_CONNECTION })
  assert.deepEqual(await rules.sendOnline(async () => ({ id: '1' }), online), { id: '1' })
  assert.deepEqual(await rules.sendOnline(async () => ({ error: 'Not here.' }), online), { error: 'Not here.' })
})

test('redirects thrown by Next.js still reach the router', async () => {
  const redirect = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/auth/login;307;' })

  await assert.rejects(
    rules.sendOnline(() => Promise.reject(redirect), () => true),
    error => error === redirect
  )
})

test('Home has a tile for each module, only when the person has the module', () => {
  const modules = { cranes: '/cranes', machines: '/machines', warehouse: '/warehouse', manufacturing: '/manufacturing' }

  for (const [key, route] of Object.entries(modules)) {
    const tile = field.FIELD_QUICK_ACTIONS.find(link => link.key === key)

    assert.equal(tile.href, `/field${route}`)
    assert.equal(field.fieldLinkAvailable(tile, view([route])), true, key)
    assert.equal(field.fieldLinkAvailable(tile, view([])), false, key)
  }
})

test('a scanned rack, dock door or line gets its Field page, and its checks keep the scan pages', () => {
  const check = { id: 'warehouse_dock_check', label: 'Dock check', description: '', href: '/scan/t/warehouse/dock' }
  const dock = field.fieldScanActions([check], { type: 'warehouse_dock', id: 'd1' }, view(['/warehouse']))

  assert.deepEqual(dock.map(action => [action.id, action.href]), [
    ['warehouse_dock_check', '/scan/t/warehouse/dock'],
    ['open_record', '/field/warehouse/docks/d1']
  ])
  assert.equal(field.fieldScanActions([], { type: 'warehouse_rack', id: 'r1' }, view(['/warehouse']))[0].href, '/field/warehouse/racks/r1')
  assert.equal(field.fieldScanActions([], { type: 'mfg_line', id: 'l1' }, view(['/manufacturing']))[0].href, '/field/manufacturing/l1')
  assert.deepEqual(field.fieldScanActions([check], { type: 'warehouse_dock', id: 'd1' }, view([])), [check], 'without the module, unchanged')
  assert.equal(rules.fieldModuleScanLink({ type: 'asset', id: 'a1' }, new Set(['/warehouse', '/manufacturing'])), null)
})

test('My records has a name for each new kind', () => {
  for (const kind of ['crane_check', 'machine_check', 'warehouse_check', 'line_check']) assert.ok(ops.RECORD_KIND_LABELS[kind], kind)
})
