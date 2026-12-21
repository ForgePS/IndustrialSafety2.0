/**
 * Field slice F4 (LOTO, JSAs, permits in the Field app): unit tests for src/lib/forgeFieldSafetyRules.ts and the
 * F4 entries in src/lib/forgeFieldRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f4-safety-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeFieldSafetyRules.ts'))
const field = require(path.join(__dirname, '../src/lib/forgeFieldRules.ts'))
const permits = require(path.join(__dirname, '../src/lib/forgePermitRules.ts'))

const PNG = 'data:image/png;base64,' + 'A'.repeat(300)

test('signature images: a PNG data URL of sensible size, as the database checks', () => {
  assert.equal(rules.signatureImageOk(PNG), true)
  assert.equal(rules.signatureImageOk(PNG + '=='), true)
  assert.equal(rules.signatureImageOk('data:image/png;base64,AAAA'), false, 'empty pad')
  assert.equal(rules.signatureImageOk('data:image/jpeg;base64,' + 'A'.repeat(300)), false, 'not a PNG')
  assert.equal(rules.signatureImageOk('data:image/png;base64,' + 'A'.repeat(rules.SIGNATURE_MAX_CHARS)), false, 'too large')
  assert.equal(rules.signatureImageOk('data:image/png;base64,' + 'A'.repeat(300) + '"><script>'), false, 'no markup')
  assert.equal(rules.signatureImageOk(null), false)
  assert.equal(rules.signatureImageOf({ image: PNG }), PNG)
  assert.equal(rules.signatureImageOf({ image: 'https://evil.example/x.png' }), null, 'links are never shown')
  assert.equal(rules.signatureImageOf(null), null)
})

test('database errors are shown as their plain message', () => {
  assert.equal(rules.plainDbError({ message: 'ERROR:  You are not on the crew for this JSA.' }), 'You are not on the crew for this JSA.')
  assert.equal(rules.plainDbError({ message: 'Only people named on the permit can sign it.' }), 'Only people named on the permit can sign it.')
  assert.equal(rules.plainDbError(null, 'Nope.'), 'Nope.')
})

const procedure = (id, extra = {}) => ({
  id,
  procedureNumber: 'LOTO-' + id,
  title: 'Procedure ' + id,
  status: 'approved',
  revision: 1,
  assetNumber: 'A-' + id,
  assetName: 'Machine ' + id,
  locationId: 'L1',
  locationName: 'Plant 1',
  lockedOut: false,
  ...extra
})

test('LOTO list: approved procedures only, searched, at the chosen location, locked-out first', () => {
  const rows = [
    procedure('1', { assetName: 'Conveyor C-3' }),
    procedure('2', { assetName: 'Bagger', lockedOut: true }),
    procedure('3', { assetName: 'Dryer', status: 'draft' }),
    procedure('4', { assetName: 'Retired press', status: 'retired' }),
    procedure('5', { assetName: 'Air compressor', locationId: 'L2', locationName: 'Plant 2' }),
    procedure('6', { assetName: 'Yard pump', locationId: null, locationName: null })
  ]

  assert.deepEqual(rules.fieldLotoProcedures(rows, '', null).map(row => row.id), ['2', '5', '1', '6'])
  assert.deepEqual(rules.fieldLotoProcedures(rows, '', 'L1').map(row => row.id), ['2', '1', '6'], 'other locations drop out; untied ones stay')
  assert.deepEqual(rules.fieldLotoProcedures(rows, 'conveyor', null).map(row => row.id), ['1'])
  assert.deepEqual(rules.fieldLotoProcedures(rows, 'a-5', null).map(row => row.id), ['5'], 'asset number')
  assert.deepEqual(rules.fieldLotoProcedures(rows, 'plant 2 air', null).map(row => row.id), ['5'], 'every word must match')
  assert.deepEqual(rules.fieldLotoProcedures(rows, 'dryer', null), [], 'drafts never show')
})

test('LOTO sign-off is kept per revision', () => {
  assert.equal(rules.lotoAckVersion(3), 'rev 3')
  assert.equal(rules.lotoAckVersion(null), 'rev 1')
})

test('JSA run: crew signs once while open; crew or the runner can stop active work', () => {
  const crew = { acknowledgedAt: null, requiresAcknowledgement: true }

  assert.deepEqual(rules.fieldJsaRunActions({ status: 'briefing', participant: crew, canExecute: false }), { sign: true, signed: false, stopWork: false })
  assert.deepEqual(rules.fieldJsaRunActions({ status: 'active', participant: crew, canExecute: false }), { sign: true, signed: false, stopWork: true })
  assert.deepEqual(rules.fieldJsaRunActions({ status: 'active', participant: { ...crew, acknowledgedAt: '2026-12-17T10:00:00Z' }, canExecute: false }), { sign: false, signed: true, stopWork: true })
  assert.deepEqual(rules.fieldJsaRunActions({ status: 'active', participant: null, canExecute: true }), { sign: false, signed: false, stopWork: true }, 'the runner may stop work without being on the crew')
  assert.deepEqual(rules.fieldJsaRunActions({ status: 'active', participant: null, canExecute: false }), { sign: false, signed: false, stopWork: false }, 'an onlooker can read, not act')
  assert.equal(rules.fieldJsaRunActions({ status: 'completed', participant: crew, canExecute: true }).sign, false, 'closed runs are not signed')
  assert.equal(rules.fieldJsaRunActions({ status: 'stopped', participant: crew, canExecute: true }).stopWork, false, 'already stopped')
  assert.ok(rules.FIELD_JSA_OPEN_STATUSES.includes('stopped'), 'stopped runs stay listed')
})

test('JSA list order: waiting on my signature, then mine, then stopped, then by start', () => {
  const run = (id, extra) => ({ id, status: 'active', locationId: null, mine: false, needsMySignature: false, startedAt: '2026-12-17T08:00:00Z', title: 'JSA ' + id, ...extra })
  const sorted = rules.sortFieldJsaRuns([
    run('a'),
    run('b', { status: 'stopped' }),
    run('c', { mine: true }),
    run('d', { mine: true, needsMySignature: true }),
    run('e', { startedAt: '2026-12-17T06:00:00Z' })
  ])

  assert.deepEqual(sorted.map(row => row.id), ['d', 'c', 'b', 'e', 'a'])
})

test("today's permits: field statuses starting within a day, overdue ones kept", () => {
  const now = new Date('2026-12-17T12:00:00Z')
  const permit = extra => ({ status: 'active', valid_from: '2026-12-17T08:00:00Z', valid_until: '2026-12-17T20:00:00Z', ...extra })

  assert.equal(rules.isFieldPermitNow(permit(), now), true)
  assert.equal(rules.isFieldPermitNow(permit({ status: 'requested', valid_from: '2026-12-18T07:00:00Z' }), now), true, 'tomorrow morning counts')
  assert.equal(rules.isFieldPermitNow(permit({ status: 'approved', valid_from: '2026-12-20T07:00:00Z' }), now), false, 'next week does not')
  assert.equal(rules.isFieldPermitNow(permit({ status: 'draft' }), now), false, 'drafts stay on desktop')
  assert.equal(rules.isFieldPermitNow(permit({ status: 'closed' }), now), false)
  assert.equal(rules.isFieldPermitNow(permit({ valid_until: '2026-12-17T09:00:00Z' }), now), true, 'past its end and still open: still needs closing')
})

test('my roles on a permit come from my personnel record, ignoring removed rows', () => {
  const people = [
    { id: '1', role: 'entrant', personnelId: 'me', removedAt: null },
    { id: '2', role: 'attendant', personnelId: 'other', removedAt: null },
    { id: '3', role: 'rescuer', personnelId: 'me', removedAt: '2026-12-17T09:00:00Z' },
    { id: '4', role: 'entry_supervisor', personnelId: 'me', removedAt: null }
  ]

  assert.deepEqual(rules.myPermitRoles(people, 'me').roles, ['entrant', 'entry_supervisor'])
  assert.deepEqual(rules.myPermitRoles(people, null).roles, [], 'no personnel record, no roles')
})

test('permit actions in the field: sign and stop work for the people on it; workflow from the desktop rules', () => {
  const settings = permits.DEFAULT_PERMIT_SETTINGS
  const now = new Date('2026-12-17T12:00:00Z')
  const permit = extra => ({ status: 'active', permit_type: 'confined_space', valid_until: '2026-12-17T20:00:00Z', requested_by: 'boss', created_by: 'boss', work_completed_at: null, ...extra })
  const viewOnly = { request: false, approve: false, manage: false }
  const onIt = { onPermit: true, signed: false }

  const worker = rules.fieldPermitActions(permit(), viewOnly, 'me', settings, onIt, 0, now)

  assert.equal(worker.sign, true)
  assert.equal(worker.stopWork, true, 'anyone on the permit can stop the work')
  assert.equal(worker.recordGasTest, false, 'gas tests need permits.request')
  assert.equal(worker.signIn, false)
  assert.equal(worker.approve || worker.issue || worker.close, false)

  const onlooker = rules.fieldPermitActions(permit(), viewOnly, 'me', settings, { onPermit: false, signed: false }, 0, now)

  assert.equal(onlooker.sign || onlooker.stopWork, false, 'view only and not on it: read only')

  const signed = rules.fieldPermitActions(permit(), viewOnly, 'me', settings, { onPermit: true, signed: true }, 0, now)

  assert.equal(signed.sign, false)
  assert.equal(signed.signed, true)
  assert.equal(rules.fieldPermitActions(permit({ status: 'requested' }), viewOnly, 'me', settings, onIt, 0, now).sign, false, 'not before approval')
  assert.equal(rules.fieldPermitActions(permit({ status: 'approved' }), viewOnly, 'me', settings, onIt, 0, now).sign, true, 'approved: sign before it is issued')
  assert.equal(rules.fieldPermitActions(permit({ status: 'approved' }), viewOnly, 'me', settings, onIt, 0, now).stopWork, false, 'nothing to stop before it is issued')
  assert.equal(rules.fieldPermitActions(permit({ valid_until: '2026-12-17T11:00:00Z' }), viewOnly, 'me', settings, onIt, 0, now).sign, false, 'not after its end time')

  const supervisor = rules.fieldPermitActions(permit(), { request: true, approve: false, manage: false }, 'me', settings, { onPermit: false, signed: false }, 1, now)

  assert.equal(supervisor.stopWork && supervisor.recordGasTest && supervisor.signIn && supervisor.signOut, true, 'permits.request: gas tests, entry log, stop work')
  assert.equal(supervisor.sign, false, 'only people named on it sign')

  const approver = rules.fieldPermitActions(permit({ status: 'approved' }), { request: true, approve: true, manage: false }, 'me', settings, { onPermit: false, signed: false }, 0, now)

  assert.equal(approver.issue, true)
  assert.equal(rules.fieldPermitActions(permit(), { request: true, approve: true, manage: false }, 'me', settings, { onPermit: false, signed: false }, 2, now).close, false, 'not closed with people inside')
})

test('Home quick actions open the Field LOTO, JSA and permit screens, gated as before', () => {
  const byKey = Object.fromEntries(field.FIELD_QUICK_ACTIONS.map(action => [action.key, action]))

  assert.equal(byKey.loto.href, '/field/loto')
  assert.equal(byKey.jsa.href, '/field/jsa')
  assert.equal(byKey.permits.href, '/field/permits')

  const view = keys => ({ moduleRoutes: new Set(['/loto', '/jsas', '/permits']), permissions: new Set(keys) })

  assert.equal(field.fieldLinkAvailable(byKey.loto, view(['loto.view'])), true)
  assert.equal(field.fieldLinkAvailable(byKey.loto, view([])), false, 'LOTO needs loto.view')
  assert.equal(field.fieldLinkAvailable(byKey.jsa, { moduleRoutes: new Set(), permissions: new Set() }), false, 'JSAs need the module')
})
