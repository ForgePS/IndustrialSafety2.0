/**
 * Field slice F6 (operations, emergency, messages): unit tests for src/lib/forgeFieldOpsRules.ts and the F6 links in
 * src/lib/forgeFieldRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f6-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFieldOpsRules.ts'))
const shell = require(path.join(__dirname, '../src/lib/forgeFieldRules.ts'))

const LOC = '20000000-0000-4000-8000-000000000300'
const OTHER = '20000000-0000-4000-8000-000000000301'

test('quick actions open the F6 Field screens', () => {
  const href = key => shell.FIELD_QUICK_ACTIONS.find(link => link.key === key).href

  assert.equal(href('fleet'), '/field/fleet')
  assert.equal(href('forklifts'), '/field/forklifts')
  assert.equal(href('supplies'), '/field/supplies')
  assert.equal(href('sds'), '/field/sds')
  assert.equal(href('emergency'), '/field/emergency')
  assert.equal(href('sanitation'), '/field/sanitation')
  assert.equal(href('messages'), '/field/messages')
})

test('Emergency is offered to everyone: numbers and alerts are for all; procedures check their own permission', () => {
  const emergency = shell.FIELD_QUICK_ACTIONS.find(link => link.key === 'emergency')

  assert.equal(shell.fieldLinkAvailable(emergency, { moduleRoutes: new Set(), permissions: new Set() }), true)
})

test('other F6 quick actions keep their module and permission gates', () => {
  const view = (routes, permissions) => ({ moduleRoutes: new Set(routes), permissions: new Set(permissions) })
  const supplies = shell.FIELD_QUICK_ACTIONS.find(link => link.key === 'supplies')
  const fleet = shell.FIELD_QUICK_ACTIONS.find(link => link.key === 'fleet')

  assert.equal(shell.fieldLinkAvailable(supplies, view(['/supplies'], [])), false)
  assert.equal(shell.fieldLinkAvailable(supplies, view(['/supplies'], ['supplies.request'])), true)
  assert.equal(shell.fieldLinkAvailable(fleet, view([], ['fleet.dvir'])), false)
})

test('F6 screens light no tab', () => {
  for (const route of Object.values(rules.FIELD_OPS_ROUTES).filter(route => !route.startsWith('/field/me'))) assert.equal(shell.activeFieldTab(route), null, route)
  assert.equal(shell.activeFieldTab('/field/me/records'), 'me')
})

test('return paths stay inside the Field app', () => {
  assert.equal(rules.safeFieldReturn('/field/fleet', '/field'), '/field/fleet')
  assert.equal(rules.safeFieldReturn('/field', '/x'), '/field')
  assert.equal(rules.safeFieldReturn('https://evil.example/field', '/field'), '/field')
  assert.equal(rules.safeFieldReturn('//evil.example', '/field'), '/field')
  assert.equal(rules.safeFieldReturn('/field//evil', '/field'), '/field')
  assert.equal(rules.safeFieldReturn('/dashboard', '/field'), '/field')
  assert.equal(rules.safeFieldReturn(undefined, '/field/sds'), '/field/sds')
})

test('emergency numbers: what is accepted', () => {
  const clean = raw => rules.cleanEmergencyNumber(raw)

  assert.deepEqual(clean({ label: ' Plant line ', phone: ' 555-0100 ', isPrimary: 'on', sortOrder: '2' }), { locationId: null, label: 'Plant line', phone: '555-0100', isPrimary: true, sortOrder: 2 })
  assert.equal(clean({ label: 'Security', phone: '+1 (555) 010-0100 x12', locationId: LOC }).locationId, LOC)
  assert.equal(clean({ label: 'Nurse', phone: '555.0100 ext. 7' }).phone, '555.0100 ext. 7')
  assert.match(clean({ label: '', phone: '555-0100' }).error, /name/)
  assert.match(clean({ label: 'x'.repeat(81), phone: '555-0100' }).error, /80/)
  assert.match(clean({ label: 'A', phone: '' }).error, /phone/)
  assert.match(clean({ label: 'A', phone: 'call me' }).error, /phone number/)
  assert.match(clean({ label: 'A', phone: '12' }).error, /phone number/)
  assert.match(clean({ label: 'A', phone: '555-0100', locationId: 'nope' }).error, /location/)
  assert.match(clean({ label: 'A', phone: '555-0100', sortOrder: '1.5' }).error, /Order/)
  assert.match(clean({ label: 'A', phone: '555-0100', sortOrder: 5000 }).error, /Order/)
})

test('tel links keep the + and dial an extension after a pause', () => {
  assert.equal(rules.telHref('555-0100'), 'tel:5550100')
  assert.equal(rules.telHref('+1 (555) 010-0100 x12'), 'tel:+15550100100,12')
  assert.equal(rules.telHref('555.0100 ext. 7'), 'tel:5550100,7')
  assert.equal(rules.telHref('911'), 'tel:911')
})

test("a location's numbers come before the company's, and its main number wins", () => {
  const row = (id, location_id, label, is_primary = false, sort_order = 0) => ({ id, location_id, label, phone: '555-0100', is_primary, sort_order })
  const rows = [row('1', null, 'Company line', true), row('2', null, 'Corporate security', false, 1), row('3', LOC, 'Plant line', true), row('4', LOC, 'Gate', false, 5), row('5', OTHER, 'Other plant', true)]

  const here = rules.numbersForPlace(rows, LOC)

  assert.equal(here.main.id, '3')
  assert.deepEqual(
    here.others.map(item => item.id),
    ['4', '1', '2']
  )

  const nowhere = rules.numbersForPlace(rows, null)

  assert.equal(nowhere.main.id, '1', 'no location chosen: company-wide only')
  assert.deepEqual(
    nowhere.others.map(item => item.id),
    ['2']
  )

  assert.equal(rules.numbersForPlace([row('4', LOC, 'Gate')], LOC).main.id, '4', 'no main number: the first one')
  assert.equal(rules.numbersForPlace([row('1', null, 'Company', true), row('4', LOC, 'Gate')], LOC).main.id, '1', "the company's main number when the location has none")
  assert.equal(rules.numbersForPlace([], LOC).main, null)
})

test('procedures: active plans by type, upcoming drills, the location first', () => {
  const plan = (id, kind, patch = {}) => ({ id, kind, title: id, status: kind === 'drill' ? 'scheduled' : 'active', scenario_type: null, location_id: null, summary: null, event_date: null, ...patch })
  const rows = [
    plan('EAP company', 'plan'),
    plan('EAP here', 'plan', { location_id: LOC }),
    plan('EAP elsewhere', 'plan', { location_id: OTHER }),
    plan('Draft plan', 'plan', { status: 'draft' }),
    plan('Retired plan', 'plan', { status: 'retired' }),
    plan('Fire', 'scenario', { scenario_type: 'fire' }),
    plan('Tornado', 'scenario', { scenario_type: 'severe_weather' }),
    plan('Odd', 'scenario', { scenario_type: 'unknown' }),
    plan('ERT', 'team'),
    plan('Old drill', 'drill', { event_date: '2026-01-01' }),
    plan('Next drill', 'drill', { event_date: '2026-12-20' }),
    plan('Canceled drill', 'drill', { status: 'canceled', event_date: '2026-12-30' })
  ]

  const groups = rules.groupProcedures(rows, LOC, '2026-12-17')
  const byKey = Object.fromEntries(groups.map(group => [group.key, group.items.map(item => item.id)]))

  assert.deepEqual(
    groups.map(group => group.key),
    ['plan', 'fire', 'severe_weather', 'other', 'team', 'drill']
  )
  assert.deepEqual(byKey.plan, ['EAP here', 'EAP company'], "the location's own first, other locations and drafts left out")
  assert.deepEqual(byKey.other, ['Odd'])
  assert.deepEqual(byKey.drill, ['Next drill'])

  const all = rules.groupProcedures(rows, null, '2026-12-17')

  assert.deepEqual(
    all.find(group => group.key === 'plan').items.map(item => item.id),
    ['EAP elsewhere', 'EAP here', 'EAP company']
  )
})

test('SDS search matches every word across number, name, maker, code and synonyms', () => {
  const chem = { chemical_number: 'CH-0012', product_name: 'Brake Cleaner', manufacturer: 'CRC', product_code: '05089', synonyms: 'degreaser', status: 'approved' }

  assert.equal(rules.sdsMatches(chem, 'brake'), true)
  assert.equal(rules.sdsMatches(chem, 'crc cleaner'), true)
  assert.equal(rules.sdsMatches(chem, 'ch-0012'), true)
  assert.equal(rules.sdsMatches(chem, 'degreaser 05089'), true)
  assert.equal(rules.sdsMatches(chem, 'brake acetone'), false)
  assert.equal(rules.sdsMatches(chem, '   '), true)
  assert.deepEqual(rules.FIELD_SDS_STATUSES, ['approved', 'restricted'])
})

test('restricted chemicals say whether they are allowed here', () => {
  assert.equal(rules.sdsAllowedHere({ status: 'approved', allowed_location_ids: [OTHER] }, LOC), true)
  assert.equal(rules.sdsAllowedHere({ status: 'restricted', allowed_location_ids: [] }, LOC), true)
  assert.equal(rules.sdsAllowedHere({ status: 'restricted', allowed_location_ids: [LOC] }, LOC), true)
  assert.equal(rules.sdsAllowedHere({ status: 'restricted', allowed_location_ids: [OTHER] }, LOC), false)
  assert.equal(rules.sdsAllowedHere({ status: 'restricted', allowed_location_ids: [OTHER] }, null), null)
})

test('first aid splits into lines', () => {
  assert.deepEqual(rules.firstAidLines('Eyes: rinse 15 min.\r\n\r\n  Skin: wash.  \n'), ['Eyes: rinse 15 min.', 'Skin: wash.'])
  assert.deepEqual(rules.firstAidLines(null), [])
})

test('sanitation: due today or overdue, and the chosen location', () => {
  assert.equal(rules.dueByToday('2026-12-17T23:00:00Z', '2026-12-17'), true)
  assert.equal(rules.dueByToday('2026-12-10T08:00:00Z', '2026-12-17'), true)
  assert.equal(rules.dueByToday('2026-12-18T00:00:00Z', '2026-12-17'), false)
  assert.equal(rules.dueByToday(null, '2026-12-17'), false)
  assert.equal(rules.atFieldLocation({ location_id: LOC }, LOC), true)
  assert.equal(rules.atFieldLocation({ location_id: OTHER }, LOC), false)
  assert.equal(rules.atFieldLocation({ location_id: OTHER }, null), true)
})

test('my records are newest first, and every kind has a label', () => {
  const record = (kind, id, at) => ({ kind, id, title: id, number: null, status: null, at, href: null })
  const sorted = rules.sortRecords([record('dvir', 'a', '2026-12-01T10:00:00Z'), record('inspection', 'b', '2026-12-15'), record('form', 'c', '2026-12-15T09:00:00Z')])

  assert.deepEqual(
    sorted.map(item => item.id),
    ['c', 'b', 'a']
  )

  for (const kind of ['inspection', 'incident', 'observation', 'form', 'jsa', 'document', 'dvir', 'forklift_check', 'spill', 'concern']) assert.ok(rules.RECORD_KIND_LABELS[kind], kind)
  assert.equal(rules.statusWords('awaiting_verification'), 'Awaiting verification')
  assert.equal(rules.statusWords(null), null)
})

test('field ids are UUIDs', () => {
  assert.equal(rules.isFieldId(LOC), true)
  assert.equal(rules.isFieldId('../etc'), false)
  assert.equal(rules.isFieldId(undefined), false)
})

test("a Field screen's place is the picked location, or the person's only one", () => {
  assert.equal(rules.fieldPlace(LOC, [{ id: 'x' }, { id: LOC }]), LOC)
  assert.equal(rules.fieldPlace(null, [{ id: LOC }]), LOC)
  assert.equal(rules.fieldPlace(null, [{ id: 'x' }, { id: LOC }]), null)
  assert.equal(rules.fieldPlace(null, []), null)
})
