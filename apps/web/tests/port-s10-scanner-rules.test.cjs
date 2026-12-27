/**
 * Port slice 10: unit tests for src/lib/forgeScanRules.ts (action config parsing, the scan menu per
 * target and asset status, who may use which action, menu locking, and reading a token from QR text).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s10-scanner-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeScanRules.ts'))

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'
const F1 = '33333333-3333-4333-8333-333333333333'
const TOKEN = 'ab'.repeat(24)

const anonymous = { kind: 'anonymous' }
const employee = { kind: 'employee', personnelId: T1, name: 'Pat Doe' }
const user = (...permissions) => ({ kind: 'user', userId: T2, personnelId: null, name: 'Sam', permissions })
const ids = actions => actions.map(action => action.id)

const menu = (overrides = {}) =>
  rules.buildScanActions({
    targetType: 'asset',
    targetId: T1,
    token: TOKEN,
    accessMode: 'employee_number',
    config: rules.parseQrActionConfig({ inspectionTemplates: { daily: T1 } }),
    assetStatus: 'active',
    lotoAvailable: true,
    forms: [],
    ...overrides
  })

test('parseQrActionConfig: defaults for junk input', () => {
  for (const junk of [null, undefined, 'x', 42, [], [1, 2], true]) {
    assert.deepEqual(rules.parseQrActionConfig(junk), rules.DEFAULT_QR_ACTION_CONFIG)
  }
})

test('parseQrActionConfig: camelCase, snake_case aliases and string booleans', () => {
  const config = rules.parseQrActionConfig({
    report_issue: false,
    mark_out_of_service: 'false',
    return_to_service: false,
    employee_return_to_service: 'true',
    out_of_service_on_failed_inspection: false,
    equipment_history: false,
    view_loto: false,
    inspection_templates: { Daily: T1, WEEKLY: T2, monthly: 'not-a-uuid', yearly: T1 },
    form_template_ids: [F1, F1, 'nope', 7, T2]
  })

  assert.equal(config.reportIssue, false)
  assert.equal(config.markOutOfService, false)
  assert.equal(config.returnToService, false)
  assert.equal(config.employeeReturnToService, true)
  assert.equal(config.outOfServiceOnFailedInspection, false)
  assert.equal(config.history, false)
  assert.equal(config.lotoView, false)
  assert.deepEqual(config.inspectionTemplates, { daily: T1, weekly: T2 })
  assert.deepEqual(config.formTemplateIds, [F1, T2])

  const camel = rules.parseQrActionConfig({ reportIssue: false, viewLoto: true, lotoView: false, history: 'yes', formTemplateIds: 'x' })

  assert.equal(camel.reportIssue, false)
  assert.equal(camel.lotoView, false, 'first known key wins')
  assert.equal(camel.history, true, 'unrecognized value falls back to the default')
  assert.deepEqual(camel.formTemplateIds, [])
})

test('parseQrActionConfig caps form templates at 20 and parseScanAccessMode falls back to signed_in', () => {
  const many = Array.from({ length: 30 }, (_, i) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`)

  assert.equal(rules.parseQrActionConfig({ formTemplateIds: many }).formTemplateIds.length, 20)
  assert.equal(rules.parseScanAccessMode('employee_number'), 'employee_number')
  assert.equal(rules.parseScanAccessMode('public_report'), 'public_report')
  assert.equal(rules.parseScanAccessMode('admin'), 'signed_in')
  assert.equal(rules.parseScanAccessMode(null), 'signed_in')
  assert.equal(rules.allowsEmployeeIdentification('signed_in'), false)
  assert.equal(rules.allowsEmployeeIdentification('employee_number'), true)
  assert.equal(rules.allowsEmployeeIdentification('public_report'), true)
})

test('buildScanActions: asset in service', () => {
  const actions = menu()

  assert.deepEqual(ids(actions), ['report_issue', 'inspect_daily', 'out_of_service', 'history', 'view_loto', 'open_record'])
  assert.equal(actions.find(a => a.id === 'view_loto').href, `/q/${TOKEN}/loto`)
  assert.equal(actions.find(a => a.id === 'open_record').href, `/assets/${T1}`)
  assert.equal(actions.find(a => a.id === 'inspect_daily').templateId, T1)
})

test('buildScanActions: asset out of service offers return to service, not out of service', () => {
  const actions = ids(menu({ assetStatus: 'out_of_service' }))

  assert.ok(actions.includes('return_to_service'))
  assert.ok(!actions.includes('out_of_service'))
})

test('buildScanActions: retired asset has no inspections or service changes; no LOTO without a procedure', () => {
  assert.deepEqual(ids(menu({ assetStatus: 'retired', lotoAvailable: false })), ['report_issue', 'history', 'open_record'])
})

test('buildScanActions: config switches actions off', () => {
  const config = rules.parseQrActionConfig({ reportIssue: false, markOutOfService: false, history: false, lotoView: false })

  assert.deepEqual(ids(menu({ config })), ['open_record'])
  assert.deepEqual(ids(menu({ config: rules.parseQrActionConfig({ returnToService: false }), assetStatus: 'out_of_service' })), [
    'report_issue',
    'history',
    'view_loto',
    'open_record'
  ])
})

test('buildScanActions: location and form targets', () => {
  const config = rules.parseQrActionConfig({ inspectionTemplates: { weekly: T2 } })
  const location = menu({ targetType: 'location', config, assetStatus: null, forms: [{ id: F1, title: 'Daily huddle' }] })

  assert.deepEqual(ids(location), ['report_issue', 'inspect_weekly', 'fill_form'])
  assert.equal(location[2].href, `/forms/fill/${F1}`)
  assert.equal(location[2].label, 'Fill out: Daily huddle')

  const form = menu({ targetType: 'form', config, assetStatus: null, forms: [{ id: F1, title: 'JHA' }] })

  assert.deepEqual(ids(form), ['report_issue', 'fill_form'], 'form QRs have no inspections')
})

test('canUseScanAction: anonymous', () => {
  const config = rules.DEFAULT_QR_ACTION_CONFIG
  const all = menu({ forms: [{ id: F1, title: 'F' }] }).concat(menu({ assetStatus: 'out_of_service' }))
  const allowed = mode => [...new Set(all.filter(a => rules.canUseScanAction(a, anonymous, mode, config)).map(a => a.id))]

  assert.deepEqual(allowed('employee_number'), ['view_loto'])
  assert.deepEqual(allowed('signed_in'), ['view_loto'])
  assert.deepEqual(allowed('public_report'), ['report_issue', 'view_loto'])
})

test('canUseScanAction: employee, with and without employeeReturnToService', () => {
  const all = menu({ forms: [{ id: F1, title: 'F' }] }).concat(menu({ assetStatus: 'out_of_service' }))
  const allowed = config => [...new Set(all.filter(a => rules.canUseScanAction(a, employee, 'employee_number', config)).map(a => a.id))].sort()

  assert.deepEqual(allowed(rules.DEFAULT_QR_ACTION_CONFIG), ['history', 'inspect_daily', 'out_of_service', 'report_issue', 'view_loto'])
  assert.deepEqual(allowed(rules.parseQrActionConfig({ employeeReturnToService: true })), [
    'history',
    'inspect_daily',
    'out_of_service',
    'report_issue',
    'return_to_service',
    'view_loto'
  ])
})

test('canUseScanAction: signed-in user by permission', () => {
  const config = rules.DEFAULT_QR_ACTION_CONFIG
  const all = menu({ forms: [{ id: F1, title: 'F' }] }).concat(menu({ assetStatus: 'out_of_service' }))
  const allowed = viewer => [...new Set(all.filter(a => rules.canUseScanAction(a, viewer, 'signed_in', config)).map(a => a.id))].sort()

  assert.deepEqual(allowed(user()), ['report_issue', 'view_loto'], 'any member can report')
  assert.deepEqual(allowed(user('inspections.create')), ['inspect_daily', 'report_issue', 'view_loto'])
  assert.deepEqual(allowed(user('qr_management.service_status')), ['out_of_service', 'report_issue', 'return_to_service', 'view_loto'])
  assert.deepEqual(allowed(user('assets_equipment.edit')), ['out_of_service', 'report_issue', 'return_to_service', 'view_loto'])
  assert.deepEqual(allowed(user('assets_equipment.view')), ['history', 'open_record', 'report_issue', 'view_loto'])
  assert.deepEqual(allowed(user('qr_management.view_scans')), ['history', 'report_issue', 'view_loto'])
  assert.deepEqual(allowed(user('forms.submit')), ['fill_form', 'report_issue', 'view_loto'])
  assert.equal(rules.canUseScanAction({ id: 'bogus' }, user('assets_equipment.edit'), 'signed_in', config), false)
})

test('scanMenuForViewer: anonymous on an employee-number QR sees locked actions', () => {
  const config = rules.DEFAULT_QR_ACTION_CONFIG
  const result = rules.scanMenuForViewer(menu({ forms: [{ id: F1, title: 'F' }] }), anonymous, 'employee_number', config)
  const locks = Object.fromEntries(result.map(a => [a.id, a.locked || null]))

  assert.deepEqual(locks, {
    report_issue: 'identify',
    inspect_daily: 'identify',
    out_of_service: 'identify',
    history: 'identify',
    view_loto: null,
    fill_form: 'sign_in',
    open_record: 'sign_in'
  })
})

test('scanMenuForViewer: anonymous on a signed-in QR is told to sign in; public_report opens reporting', () => {
  const config = rules.DEFAULT_QR_ACTION_CONFIG
  const signedIn = rules.scanMenuForViewer(menu(), anonymous, 'signed_in', config)

  assert.ok(signedIn.filter(a => a.id !== 'view_loto').every(a => a.locked === 'sign_in'))

  const publicReport = rules.scanMenuForViewer(menu(), anonymous, 'public_report', config)

  assert.equal(publicReport.find(a => a.id === 'report_issue').locked, undefined)
  assert.equal(publicReport.find(a => a.id === 'history').locked, 'identify')
})

test('scanMenuForViewer: employee and user', () => {
  const config = rules.DEFAULT_QR_ACTION_CONFIG
  const oos = menu({ assetStatus: 'out_of_service', forms: [{ id: F1, title: 'F' }] })
  const asEmployee = rules.scanMenuForViewer(oos, employee, 'employee_number', config)

  assert.equal(asEmployee.find(a => a.id === 'report_issue').locked, undefined)
  assert.equal(asEmployee.find(a => a.id === 'return_to_service'), undefined, 'employees never see return to service unless allowed')
  assert.equal(asEmployee.find(a => a.id === 'fill_form').locked, 'sign_in')
  assert.equal(asEmployee.find(a => a.id === 'open_record').locked, 'sign_in')

  const allowedEmployee = rules.scanMenuForViewer(oos, employee, 'employee_number', rules.parseQrActionConfig({ employeeReturnToService: true }))

  assert.equal(allowedEmployee.find(a => a.id === 'return_to_service').locked, undefined)

  const asUser = rules.scanMenuForViewer(oos, user('assets_equipment.view'), 'employee_number', config)

  assert.deepEqual(ids(asUser), ['report_issue', 'history', 'view_loto', 'open_record'], 'users only see what they can use')
  assert.ok(asUser.every(a => !a.locked))
})

test('extractTokenFromQrText', () => {
  const token = 'a1'.repeat(24)
  const upper = token.toUpperCase()

  assert.equal(rules.extractTokenFromQrText(token), token)
  assert.equal(rules.extractTokenFromQrText(`  ${upper}  `), token)
  assert.equal(rules.extractTokenFromQrText(`https://forge.example.com/q/${token}`), token)
  assert.equal(rules.extractTokenFromQrText(`https://forge.example.com/scan/${upper}/history?x=1`), token)
  assert.equal(rules.extractTokenFromQrText(`/q/${token}?utm=1`), token)
  assert.equal(rules.extractTokenFromQrText(`/scan/${token}#top`), token)
  assert.equal(rules.extractTokenFromQrText(`/q/${token}0`), null, 'too long')
  assert.equal(rules.extractTokenFromQrText(token.slice(1)), null, 'too short')
  assert.equal(rules.extractTokenFromQrText(`https://example.com/other/${token}`), null)
  assert.equal(rules.extractTokenFromQrText('hello'), null)
  assert.equal(rules.extractTokenFromQrText(''), null)
  assert.equal(rules.extractTokenFromQrText(null), null)
  assert.equal(rules.scanPath(token), `/scan/${token}`)
})

test('1.0 sticker tokens: kept as printed, so the scan page can find the QR copied from them', () => {
  // 1.0's generatePublicToken: 24 random bytes as base64url.
  const legacy = 'Ab3_x-9QzLm2Pq7Rs1Tu4Vw6Xy8Za0Bc'

  assert.equal(rules.isLegacyQrToken(legacy), true)
  assert.equal(rules.isLegacyQrToken('a1'.repeat(24)), false, "2.0's own token")
  assert.equal(rules.isLegacyQrToken('short'), false)
  assert.equal(rules.isLegacyQrToken('has space in it 123'), false)
  assert.equal(rules.extractTokenFromQrText(`https://producersrice.forgeindustrialsafety.com/scan/${legacy}`), legacy, 'case kept')
  assert.equal(rules.extractTokenFromQrText(`https://producersrice.forgeindustrialsafety.com/scan/${legacy}?src=sticker`), legacy)
  assert.equal(rules.extractTokenFromQrText(`https://producersrice.forgeindustrialsafety.com/q/${legacy}`), null, '1.0 printed /scan/ only')
  assert.equal(rules.extractTokenFromQrText('Forklift-inspection'), null, 'a bare word is too ambiguous to be a 1.0 token')
})

test('1.0 sanitation labels and DVIR stickers: a bare token opens its menu, a DVIR link its DVIR', () => {
  const legacy = 'Ab3_x-9QzLm2Pq7Rs1Tu4Vw6Xy8Za0Bc'
  const app = 'https://company.example.com'

  assert.equal(rules.extractTokenFromQrText(` ${legacy}\n`), legacy, 'a sanitation label holds the bare token')
  assert.equal(rules.scanPathFromQrText(legacy), `/scan/${legacy}`)
  assert.equal(rules.extractTokenFromQrText(legacy.slice(1)), null, 'not the length 1.0 makes')
  assert.equal(rules.extractTokenFromQrText(legacy + 'x'), null)
  for (const kind of ['location', 'pest-device']) assert.equal(rules.scanPathFromQrText(`${app}/scan/sanitation-${kind}/${legacy}/`), `/scan/${legacy}`)
  assert.equal(rules.scanPathFromQrText(`${app}/scan/?token=${legacy}`), `/scan/${legacy}`)

  for (const link of [`/dvir/${legacy}`, `/dvir/${legacy}/`, `/dvir/?token=${legacy}`, `/dvir?a=1&token=${legacy}`, `/dvir/${legacy}?trip=PRE_TRIP`]) {
    assert.equal(rules.scanPathFromQrText(app + link), `/scan/${legacy}?next=dvir-pre_trip`, link)
  }
  for (const link of [`/dvir/${legacy}?tripType=POST_TRIP`, `/dvir/?token=${legacy}&trip=post`]) assert.equal(rules.scanPathFromQrText(app + link), `/scan/${legacy}?next=dvir-post_trip`, link)

  // A supply request station's sticker opens its request form, as the redirect from 1.0 does.
  for (const end of ['', '/', '?src=sticker']) assert.equal(rules.scanPathFromQrText(`${app}/safety-supplies/request/q/${legacy}${end}`), `/scan/${legacy}?next=supply-request`)
  assert.equal(rules.extractTokenFromQrText(`${app}/safety-supplies/request/status/${legacy}`), null, "a request's status link isn't a sticker")
  for (const link of [`/scan/${legacy}/`, `/scan/equipment/${legacy}`]) assert.equal(rules.scanPathFromQrText(app + link), `/scan/${legacy}`, link)

  assert.equal(rules.extractTokenFromQrText(`${app}/dvir/20000000-0000-4000-8000-000000000001`), null, "1.0's Field app opens a vehicle by id there, not a sticker")
  assert.equal(rules.extractTokenFromQrText(`${app}/other/${legacy}`), null)
  assert.equal(rules.scanPathFromQrText('hello'), null)
  assert.equal(rules.scanPathFromQrText(`${app}/scan/${TOKEN}/dvir/post_trip`), `/scan/${TOKEN}`, "2.0's own link is its menu, as before")
})

test('1.0 stickers copied from 1.0: one LOTO procedure, or nothing', () => {
  const config = rules.parseQrActionConfig({})
  const procedure = menu({ targetType: 'loto_procedure', accessMode: 'public_report', config, lotoAvailable: false, assetStatus: null })

  assert.deepEqual(ids(procedure), ['report_issue', 'view_loto'], 'as 1.0: report a problem and the procedure, nothing on equipment')
  assert.equal(procedure[1].href, `/q/${TOKEN}/loto`)
  assert.deepEqual(ids(rules.scanMenuForViewer(procedure, anonymous, 'public_report', config).filter(action => !action.locked)), ['report_issue', 'view_loto'], 'no sign-in needed')
  assert.deepEqual(ids(menu({ targetType: 'loto_procedure', config: rules.parseQrActionConfig({ lotoView: false, reportIssue: false }) })), [])

  const nothing = menu({ targetType: 'unassigned', accessMode: 'public_report', config, assetStatus: null })

  assert.deepEqual(ids(nothing), ['report_issue'], "its name and 1.0's report a problem")
  assert.deepEqual(ids(rules.scanMenuForViewer(menu({ targetType: 'unassigned', accessMode: 'signed_in', config }), anonymous, 'signed_in', config)), ['report_issue'])
  assert.equal(rules.scanMenuForViewer(menu({ targetType: 'unassigned', accessMode: 'signed_in', config }), anonymous, 'signed_in', config)[0].locked, 'sign_in', 'a sign-in sticker asks for a sign-in, as 1.0 did')
})

test("a form's own sticker: an employee number is enough, and formOnly offers nothing else", () => {
  const form = (config, employeeFill = true) => menu({ targetType: 'form', targetId: F1, config: rules.parseQrActionConfig(config), forms: [{ id: F1, title: 'LOTO policy', employeeFill }] })
  const config = rules.parseQrActionConfig({})
  const view = (actions, viewer) => rules.scanMenuForViewer(actions, viewer, 'employee_number', config).filter(action => action.id === 'fill_form')[0]

  assert.deepEqual(ids(form({ formOnly: true })), ['fill_form'])
  assert.deepEqual(ids(form({})), ['report_issue', 'fill_form'])
  assert.equal(view(form({}), anonymous).locked, 'identify')
  assert.equal(view(form({}), employee).href, `/scan/${TOKEN}/form`)
  assert.equal(view(form({}), user('forms.submit')).href, `/forms/fill/${F1}`, 'someone who may fill forms in Forge does it there')
  assert.equal(view(form({}), { ...user(), personnelId: T1 }).href, `/scan/${TOKEN}/form`)
  assert.equal(view(form({}), user()), undefined)

  // A form that needs Forge (photos), and a form linked to equipment, still ask for a sign-in.
  assert.equal(view(form({}, false), anonymous).locked, 'sign_in')
  assert.equal(view(menu({ forms: [{ id: F1, title: 'Pre-use' }] }), employee).locked, 'sign_in')
})
