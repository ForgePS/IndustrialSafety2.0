/**
 * Field slice F1 (Field app frame, Home, My Work, Me): unit tests for src/lib/forgeFieldRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f1-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFieldRules.ts'))

test('tabs are Home, My Work, Scan, Report, Me', () => {
  assert.deepEqual(
    rules.FIELD_TABS.map(tab => [tab.key, tab.href]),
    [
      ['home', '/field'],
      ['work', '/field/work'],
      ['scan', '/field/scan'],
      ['report', '/field/report'],
      ['me', '/field/me']
    ]
  )
})

test('the active tab follows the path', () => {
  assert.equal(rules.activeFieldTab('/field'), 'home')
  assert.equal(rules.activeFieldTab('/field/'), 'home')
  assert.equal(rules.activeFieldTab('/field/work'), 'work')
  assert.equal(rules.activeFieldTab('/field/work/task/1'), 'work')
  assert.equal(rules.activeFieldTab('/field/me'), 'me')
  assert.equal(rules.activeFieldTab('/field/alerts'), null, 'alerts sit on the bell, not a tab')
  assert.equal(rules.activeFieldTab('/field/workshop'), null, 'a prefix of another word is not the tab')
  assert.equal(rules.activeFieldTab('/dashboard'), null)
})

test('a link shows only with its module and its permission', () => {
  const view = (routes, permissions) => ({ moduleRoutes: new Set(routes), permissions: new Set(permissions) })
  const inspect = rules.FIELD_QUICK_ACTIONS.find(link => link.key === 'inspect')
  const report = rules.FIELD_QUICK_ACTIONS.find(link => link.key === 'report')

  // F3: Inspections opens the Field hub, so it needs view (starting one still needs create, on the hub).
  assert.equal(rules.fieldLinkAvailable(inspect, view(['/inspections'], ['inspections.view'])), true)
  assert.equal(rules.fieldLinkAvailable(inspect, view(['/inspections'], ['inspections.create'])), false, 'needs view')
  assert.equal(rules.fieldLinkAvailable(inspect, view([], ['inspections.view'])), false, 'module off or menu hidden')
  assert.equal(rules.fieldLinkAvailable(report, view([], [])), true, 'Report and Scan are always there')

  const keys = rules.availableFieldLinks(rules.FIELD_REPORT_TYPES, view(['/incidents', '/observations'], ['incidents.create'])).map(link => link.key)

  assert.deepEqual(keys, ['incident', 'near_miss', 'equipment', 'security'])
})

const item = (over = {}) => ({ kind: 'task', id: 'a', title: 'A', detail: null, due: null, href: '/tasks/a', locationId: null, locationName: null, ...over })

test('work is bucketed by due date', () => {
  const today = '2026-12-17'

  assert.equal(rules.workBucket(item({ due: '2026-12-16' }), today), 'overdue')
  assert.equal(rules.workBucket(item({ due: '2026-12-17' }), today), 'today')
  assert.equal(rules.workBucket(item({ due: '2026-12-18' }), today), 'upcoming')
  assert.equal(rules.workBucket(item(), today), 'no_date')
})

test('due dates take the day from dates and timestamps, and refuse junk', () => {
  assert.equal(rules.dueDay('2026-12-17'), '2026-12-17')
  assert.equal(rules.dueDay('2026-12-17T23:00:00+00:00'), '2026-12-17')
  assert.equal(rules.dueDay(''), null)
  assert.equal(rules.dueDay(null), null)
  assert.equal(rules.dueDay('soon'), null)
})

test('groups are sorted: earliest first, then by kind, then title', () => {
  const groups = rules.groupWork(
    [
      item({ id: '1', title: 'B', due: '2026-12-10' }),
      item({ id: '2', kind: 'inspection', title: 'Z', due: '2026-12-10' }),
      item({ id: '3', title: 'A', due: '2026-12-01' }),
      item({ id: '4', title: 'Later', due: '2027-01-01' }),
      item({ id: '5', title: 'Whenever' })
    ],
    '2026-12-17'
  )

  assert.deepEqual(groups.overdue.map(row => row.id), ['3', '2', '1'])
  assert.deepEqual(groups.upcoming.map(row => row.id), ['4'])
  assert.deepEqual(groups.no_date.map(row => row.id), ['5'])
  assert.deepEqual(rules.workCounts([item({ due: '2026-12-01' }), item({ due: '2026-12-17' }), item()], '2026-12-17'), { total: 3, overdue: 1, today: 1 })
})

test('a chosen location keeps its work and work tied to no location', () => {
  assert.equal(rules.matchesFieldLocation(item({ locationId: 'L1' }), null), true)
  assert.equal(rules.matchesFieldLocation(item({ locationId: 'L1' }), 'L1'), true)
  assert.equal(rules.matchesFieldLocation(item({ locationId: 'L2' }), 'L1'), false)
  assert.equal(rules.matchesFieldLocation(item(), 'L1'), true)
})

test('an inspection shows only when the inspections.view grant reaches it', () => {
  const who = { userId: 'me', locationIds: ['L1'], divisionIds: ['D1'] }
  const assigned = { inspector_user_id: 'other', assigned_to_user_id: 'me', location_id: 'L2', division_id: 'D2' }
  const mine = { inspector_user_id: 'me', assigned_to_user_id: null, location_id: 'L1', division_id: 'D2' }

  assert.equal(rules.inspectionInScope(assigned, 'organization', who), true)
  assert.equal(rules.inspectionInScope(assigned, 'assigned', who), true)
  assert.equal(rules.inspectionInScope(assigned, 'own', who), false, 'own scope covers only inspections they inspect')
  assert.equal(rules.inspectionInScope(mine, 'own', who), true)
  assert.equal(rules.inspectionInScope(assigned, 'location', who), false, 'outside their locations')
  assert.equal(rules.inspectionInScope(mine, 'location', who), true)
  assert.equal(rules.inspectionInScope(mine, 'division', who), false)
  assert.equal(rules.inspectionInScope(mine, null, who), false)
})

test('phones get the banner; tablets and desktops do not', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
  const androidPhone = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'
  const androidTablet = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
  const ipad = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
  const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

  assert.equal(rules.isPhoneUserAgent(iphone), true)
  assert.equal(rules.isPhoneUserAgent(androidPhone), true)
  assert.equal(rules.isPhoneUserAgent(androidTablet), false)
  assert.equal(rules.isPhoneUserAgent(ipad), false)
  assert.equal(rules.isPhoneUserAgent(desktop), false)
  assert.equal(rules.isPhoneUserAgent(undefined), false)
  assert.equal(rules.fieldBannerKey('u1'), 'forge-field-banner-dismissed:u1')
})

test('a remembered location counts only while it is still offered', () => {
  const options = [{ id: 'L1' }, { id: 'L2' }]

  assert.equal(rules.pickFieldLocation('L2', options), 'L2')
  assert.equal(rules.pickFieldLocation('L9', options), null)
  assert.equal(rules.pickFieldLocation(undefined, options), null)
})

test('certifications: newest passed completion per course, with its state', () => {
  const today = '2026-12-17'
  const course = title => ({ title })
  const rows = [
    { id: 'old', course_id: 'fork', completed_at: '2023-01-01', expires_at: '2026-01-01', result: 'passed', forge_training_courses: course('Forklift') },
    { id: 'new', course_id: 'fork', completed_at: '2026-01-02', expires_at: '2029-01-02', result: 'passed', forge_training_courses: course('Forklift') },
    { id: 'fail', course_id: 'fork', completed_at: '2026-06-01', expires_at: '2029-06-01', result: 'failed', forge_training_courses: course('Forklift') },
    { id: 'soon', course_id: 'cpr', completed_at: '2024-12-30', expires_at: '2027-01-05', result: 'passed', forge_training_courses: course('CPR') },
    { id: 'gone', course_id: 'haz', completed_at: '2020-01-01', expires_at: '2025-01-01', result: 'completed', forge_training_courses: course('Hazcom') },
    { id: 'wait', course_id: 'loto', completed_at: '2026-12-01', expires_at: null, result: 'passed', approval_status: 'pending', forge_training_courses: course('LOTO') },
    { id: 'none', course_id: 'ppe', completed_at: '2026-03-01', expires_at: null, result: 'passed', approval_status: 'approved', forge_training_courses: course('PPE') }
  ]

  assert.deepEqual(
    rules.currentCertifications(rows, today).map(row => [row.id, row.state]),
    [
      ['gone', 'expired'],
      ['soon', 'expiring'],
      ['new', 'valid'],
      ['none', 'no_expiry']
    ]
  )
})
