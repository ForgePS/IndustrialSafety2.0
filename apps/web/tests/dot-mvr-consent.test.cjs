/**
 * MVR consent forms filled out in Forms (src/lib/forgeDotConsent.ts and the prefill in src/lib/forgeFormRules.ts):
 * - a consent is recorded only from a fully signed form, submitted by the driver or by someone with DOT edit on them;
 * - a date of birth is never filled into a form or copied to the roster (it needs personnel.view_sensitive).
 *
 * Run from apps/web: node --experimental-strip-types --test tests/dot-mvr-consent.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const ts = require('typescript')

const rules = require('../src/lib/forgeFormRules.ts')

const TITLE = 'MVR Consent'

/** Loads forgeDotConsent.ts with its database and access checks replaced. */
const setUp = ({ submission = {}, driver = {}, own = [], dotEdit = null, inScope = true, events = [] } = {}) => {
  const writes = []

  const tables = {
    forge_form_submissions: { submission_number: 'FS-1', status: 'submitted', subject_personnel_id: 'driver-person', submitted_by: 'user-1', ...submission },
    forge_dot_company_drivers: driver && { id: 'driver-1', mvr_consent_on: null, ...driver },
    forge_dot_mvr_events: events
  }

  const from = table => {
    const result = { data: tables[table], error: null }
    const query = {}

    for (const step of ['select', 'eq', 'is', 'limit']) query[step] = () => query
    query.update = values => (writes.push({ table, values }), query)
    query.insert = values => (writes.push({ table, values }), query)
    query.maybeSingle = async () => result
    query.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject)

    return query
  }

  const modules = {
    '@repo/supabase/server': { createServiceRoleClient: () => ({ from }) },
    '@/lib/forgeDot': { loadPersonForScope: async id => ({ id }), personWithinScope: async () => inScope },
    '@/lib/forgeEffectiveAccess': { getEffectiveTenantAccess: async () => ({ effective: dotEdit ? [{ permissionKey: 'dot.edit', ...dotEdit }] : [] }) },
    '@/lib/forgeFormAccess': { ownPersonnelIds: async () => own },
    '@/lib/forgeFormRules': rules
  }

  const source = fs.readFileSync(path.join(__dirname, '../src/lib/forgeDotConsent.ts'), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const loaded = { exports: {} }

  new Function('require', 'module', 'exports', code)(name => modules[name], loaded, loaded.exports)

  return { writes, record: (versionTitle = TITLE) => loaded.exports.recordMvrConsentForm({ organizationId: 'org', submissionId: 'sub', versionTitle }) }
}

const EDITOR = { allowed: true, scope: 'organization' }

test('a form the driver submitted signed in as themselves is recorded', async () => {
  const { record, writes } = setUp({ own: ['driver-person'] })

  assert.equal(await record(), true)
  assert.deepEqual(writes.map(write => write.table), ['forge_dot_company_drivers', 'forge_dot_mvr_events'])
  assert.match(writes[0].values.mvr_consent_on, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(writes[1].values.note, 'Form FS-1')
})

test('a form submitted by someone with DOT edit on the driver is recorded', async () => {
  assert.equal(await setUp({ dotEdit: EDITOR }).record(), true)
})

test('anyone else typing the driver\'s employee number records nothing', async () => {
  for (const options of [{}, { own: ['someone-else'] }, { dotEdit: { allowed: false, scope: 'organization' } }, { dotEdit: { allowed: true, scope: 'location' }, inScope: false }, { submission: { submitted_by: null } }]) {
    const { record, writes } = setUp(options)

    assert.equal(await record(), false, JSON.stringify(options))
    assert.deepEqual(writes, [])
  }
})

test('a draft, or a form still waiting for a signature, records nothing', async () => {
  for (const status of ['draft', 'pending_signature', 'archived']) {
    const { record, writes } = setUp({ dotEdit: EDITOR, submission: { status } })

    assert.equal(await record(), false, status)
    assert.deepEqual(writes, [])
  }
})

test('other forms, and people who are not company drivers, record nothing', async () => {
  assert.equal(await setUp({ dotEdit: EDITOR }).record('Toolbox talk'), false)
  assert.equal(await setUp({ dotEdit: EDITOR, driver: null }).record(), false)
})

test('an earlier consent date is kept, and one form is logged once', async () => {
  const kept = setUp({ dotEdit: EDITOR, driver: { mvr_consent_on: '2026-01-05' } })

  assert.equal(await kept.record(), true)
  assert.deepEqual(kept.writes.map(write => write.table), ['forge_dot_mvr_events'])

  const again = setUp({ dotEdit: EDITOR, driver: { mvr_consent_on: '2026-01-05' }, events: [{ id: 'event-1' }] })

  assert.equal(await again.record(), true)
  assert.deepEqual(again.writes, [])
})

test('the prefill fills name, number and license, and never a date of birth', () => {
  const fields = [
    { id: 'number', type: 'employee_number', label: 'Employee number' },
    { id: 'name', type: 'text', label: 'Driver name' },
    { id: 'license', type: 'text', label: 'License number' },
    { id: 'state', type: 'text', label: 'License state' },
    { id: 'dob', type: 'date', label: 'Date of birth' },
    { id: 'dobText', type: 'text', label: 'DOB' },
    { id: 'supervisor', type: 'text', label: 'Supervisor name' }
  ]

  assert.deepEqual(rules.prefillFormAnswers(fields, { employeeNumber: '42', name: 'Pat Lee', licenseNumber: 'D123', licenseState: 'LA', dateOfBirth: '1990-01-01' }), {
    number: '42',
    name: 'Pat Lee',
    license: 'D123',
    state: 'LA'
  })
})

test('the roster migration does not touch the date of birth', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20270224100000_dot_company_driver_prefill.sql'), 'utf8').replace(/--.*$/gm, '')

  assert.doesNotMatch(sql, /birth|personnel_sensitive/i)
})
