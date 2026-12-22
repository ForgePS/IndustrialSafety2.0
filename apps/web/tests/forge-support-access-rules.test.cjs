/**
 * Unit tests for the Forge Support access rules (src/lib/forgeSupportAccessRules.ts): what a support session may
 * keep of a person's access, and which requests the middleware refuses while a session is open.
 * Run: node --experimental-strip-types --test apps/web/tests/forge-support-access-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeSupportAccessRules.ts'))

const perm = (permissionKey, extra = {}) => ({ permissionKey, allowed: true, scope: 'organization', source: 'role', ...extra })

test('read-only: only non-sensitive view permissions survive a support session', () => {
  const result = rules.supportReadOnlyAccess([
    perm('chemicals.view', { action: 'view' }),
    perm('chemicals.manage', { action: 'manage' }),
    perm('personnel.view_sensitive', { action: 'view_sensitive', isSensitive: true }),
    perm('incidents.view', { action: 'view', isSensitive: true }),
    perm('reports.export', { action: 'export' }),
    perm('tenant.users.manage', { action: 'manage' }),
    perm('training.view'),
    perm('training.edit'),
    perm('osha.view', { action: 'view', allowed: false })
  ])
  const allowed = result.filter(item => item.allowed).map(item => item.permissionKey)

  assert.deepEqual(allowed, ['chemicals.view', 'training.view'])
  const cut = result.find(item => item.permissionKey === 'chemicals.manage')

  assert.equal(cut.source, 'support_read_only')
  assert.equal(cut.scope, null)
  assert.equal(result.find(item => item.permissionKey === 'osha.view').source, 'role', 'not-granted entries are left alone')
})

test('middleware: writes are refused while the session cookie is set, except the support endpoints', () => {
  const blocked = (method, pathname, hasSessionCookie = true) => rules.isSupportWriteBlocked({ method, pathname, hasSessionCookie })

  assert.equal(blocked('GET', '/chemicals'), false)
  assert.equal(blocked('HEAD', '/chemicals'), false)
  assert.equal(blocked('POST', '/chemicals'), true, 'server actions post to the page path')
  assert.equal(blocked('post', '/api/chemicals/upload'), true)
  assert.equal(blocked('DELETE', '/company/settings/logo'), true)
  assert.equal(blocked('PATCH', '/api/forms/x'), true)
  assert.equal(blocked('POST', '/api/forge-support/session/end'), false)
  assert.equal(blocked('POST', '/api/forge-support/view'), false)
  assert.equal(blocked('POST', '/api/forge-supportx/evil'), true)
  assert.equal(blocked('POST', '/chemicals', false), false, 'no session, nothing changes')
})

test('staff roles match the database helper', () => {
  assert.equal(rules.isSupportStaffRole('forge_support'), true)
  assert.equal(rules.isSupportStaffRole('forge_creator'), true)
  assert.equal(rules.isSupportStaffRole('forge_owner'), true)
  assert.equal(rules.isSupportStaffRole('forge_billing'), false)
  assert.equal(rules.isSupportStaffRole('forge_read_only'), false)
  assert.equal(rules.isSupportStaffRole(null), false)
})

test('grant hours are whole hours between 1 and 168', () => {
  assert.equal(rules.clampGrantHours(4), 4)
  assert.equal(rules.clampGrantHours('72'), 72)
  assert.equal(rules.clampGrantHours(10000), 168)
  assert.equal(rules.clampGrantHours(0), 24)
  assert.equal(rules.clampGrantHours('abc'), 24)
  assert.equal(rules.clampGrantHours(0.4, 4), 4)
})

test('live sessions and time left', () => {
  const now = Date.parse('2026-12-21T12:00:00Z')

  assert.equal(rules.isLive({ ended_at: null, expires_at: '2026-12-21T13:00:00Z' }, now), true)
  assert.equal(rules.isLive({ ended_at: '2026-12-21T11:00:00Z', expires_at: '2026-12-21T13:00:00Z' }, now), false)
  assert.equal(rules.isLive({ ended_at: null, expires_at: '2026-12-21T11:59:59Z' }, now), false)
  assert.equal(rules.isLive(null, now), false)
  assert.equal(rules.timeLeft('2026-12-21T13:05:00Z', now), '1h 05m')
  assert.equal(rules.timeLeft('2026-12-21T12:12:30Z', now), '12m')
  assert.equal(rules.timeLeft('2026-12-21T11:00:00Z', now), '0m')
})

test('page labels drop ids and query strings', () => {
  assert.equal(rules.supportPageLabel('/incidents/0f8fad5b-d9cb-469f-a165-70867728950e/edit?tab=medical'), 'incidents/:id/edit')
  assert.equal(rules.supportPageLabel('/workers-comp/cases/1234'), 'workers-comp/cases/:id')
  assert.equal(rules.supportPageLabel('/'), 'dashboard')
})
