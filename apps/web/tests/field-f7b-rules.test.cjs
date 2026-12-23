/**
 * Field slice F7b (vehicle inspections, forklift checks, supply requests and equipment problems without a connection):
 * unit tests for its rules. The queue itself is tested in field-f7-rules.test.cjs.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f7b-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/fieldOffline/rules.ts'))
const field = require(path.join(__dirname, '../src/lib/forgeFieldRules.ts'))

const ID = '00000000-0000-4000-8000-000000000010'
const KINDS = ['dvir.submit', 'forklift.check', 'supply.request', 'equipment.problem']
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

test('the four screens open without a connection; what must be live still says so', () => {
  const cases = {
    '/field/fleet': { view: 'fleet' },
    [`/field/dvir/${ID}`]: { view: 'dvir', id: ID },
    [`/field/dvir/${ID}?fix=${ID}`]: { view: 'dvir', id: ID },
    '/field/forklifts': { view: 'forklifts' },
    [`/field/forklifts/${ID}`]: { view: 'forklift', id: ID },
    '/field/supplies': { view: 'supplies' },
    '/field/supplies/request': { view: 'supply_request' },
    '/field/report/equipment': { view: 'problem' },
    [`/field/report/equipment?asset=${ID}`]: { view: 'problem' },
    '/field/scan': { view: 'scan' },
    '/field/supplies/issue': { view: 'online_only', reason: 'supplies' },
    [`/field/equipment/${ID}`]: { view: 'online_only', reason: 'service_status' },
    [`/field/dvir/${ID}/review`]: { view: 'online_only', reason: 'dvir' },
    '/field/dvir/not-an-id': { view: 'online_only', reason: 'dvir' },
    [`/field/forklifts/${ID}/return`]: { view: 'online_only', reason: 'forklift' },
    '/field/report/incident': { view: 'online_only', reason: 'incident' }
  }

  for (const [address, view] of Object.entries(cases)) assert.deepEqual(rules.offlineView(address), view, address)
})

test('the phone, the server and the database know the same kinds', () => {
  const dir = path.join(__dirname, '../supabase/migrations')
  const latest = fs.readdirSync(dir).sort().filter(file => fs.readFileSync(path.join(dir, file), 'utf8').includes('add constraint forge_field_sync_receipts_kind_check')).pop()
  const check = fs.readFileSync(path.join(dir, latest), 'utf8').match(/forge_field_sync_receipts_kind_check check \(kind in \(([\s\S]*?)\)\)/)[1]
  const sync = read('src/lib/forgeFieldSync.ts')
  const unsent = read('src/components/field/offline/UnsentList.tsx')

  assert.deepEqual([...check.matchAll(/'([^']+)'/g)].map(match => match[1]).sort(), [...rules.QUEUE_KINDS].sort())

  for (const kind of KINDS) {
    assert.ok(rules.isQueueKind(kind))
    assert.ok(sync.includes(`kind === '${kind}'`) && sync.includes(`'${kind}': payload`), `${kind} is sent and audited`)
    assert.ok(unsent.includes(`'${kind}':`), `${kind} has a name on the unsent list`)
  }

  assert.equal(rules.isQueueKind('asset.service_status'), false, 'out of service and back stays online')
})

test('a defect that waits says the equipment is not out of service, to stop using it and to tag it by hand', () => {
  for (const state of ['before', 'waiting', 'rejected']) {
    assert.match(rules.NOT_OUT_YET[state]('forklift'), /Stop using this forklift now\. Tag it out by hand and tell your supervisor\./, state)
    assert.match(rules.NOT_OUT_YET[state]('forklift'), /can’t take the forklift out|NOT marked out|did not take/, state)
  }

  assert.equal(rules.unsafeThing({ payload: { unsafe: 'vehicle' } }), 'vehicle')
  for (const item of [{}, { payload: { unsafe: null } }, { payload: { unsafe: true } }, { payload: { unsafe: '' } }]) assert.equal(rules.unsafeThing(item), null)
})

test('what was entered can be read on the unsent list, whatever is stored', () => {
  assert.deepEqual(rules.enteredLines({ payload: { entered: ['Horn: silent', 4, null, 'Notes: x'] } }), ['Horn: silent', 'Notes: x'])
  assert.deepEqual(rules.enteredLines({ payload: { entered: 'x' } }), [])
  assert.deepEqual(rules.enteredLines({}), [])
})

test('a refused item opens on its own screen again', () => {
  const item = { id: ID, kind: 'dvir.submit', href: `/field/dvir/${ID}` }

  assert.equal(rules.fixHref(item), `/field/dvir/${ID}?fix=${ID}`)
  assert.equal(rules.fixHref({ ...item, kind: 'equipment.problem', href: '/field/report/equipment?code=abc' }), `/field/report/equipment?code=abc&fix=${ID}`)
  assert.equal(rules.fixHref({ ...item, kind: 'form.submit' }), null, 'forms and reports keep a draft instead')
  assert.equal(rules.fixHref({ ...item, href: null }), null)
})

test('when it was done: by how long it waited, so a wrong phone clock does not matter', () => {
  const now = Date.UTC(2026, 11, 23, 12)
  const HOUR = 3_600_000

  assert.equal(rules.doneAtOf({ createdAt: now - 5 * HOUR, sentAt: now }, now), now - 5 * HOUR)
  assert.equal(rules.doneAtOf({ createdAt: now + 90 * 24 * HOUR, sentAt: now + 90 * 24 * HOUR + 2 * HOUR }, now), now - 2 * HOUR, 'clock 90 days ahead')
  assert.equal(rules.doneAtOf({ createdAt: now, sentAt: now - HOUR }, now), now, 'clock moved back while it waited')
  assert.equal(rules.doneAtOf({ createdAt: now - HOUR }, now), now - HOUR, 'an earlier version of the app does not say when it sent')
  assert.equal(rules.doneAtOf({ createdAt: now + HOUR }, now), null)
  assert.equal(rules.doneAtOf({}, now), null)
})

test('equipment problems have one address, by code or by record', () => {
  assert.equal(field.fieldProblemPath({ code: 'a b/c' }), '/field/report/equipment?code=a%20b%2Fc')
  assert.equal(field.fieldProblemPath({ assetId: ID }), `/field/report/equipment?asset=${ID}`)
  assert.equal(field.FIELD_REPORT_TYPES.find(type => type.key === 'equipment').href, '/field/report/equipment')
})

test('saved copies of the four screens have limits', () => {
  for (const domain of ['fleet', 'forklifts', 'supplies', 'equipment']) {
    assert.ok(rules.OFFLINE_DOMAINS[domain].maxAgeMs <= 7 * 86_400_000)
    assert.ok(rules.OFFLINE_DOMAINS[domain].maxBytes <= 1_000_000)
  }
})
