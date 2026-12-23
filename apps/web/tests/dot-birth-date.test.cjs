/**
 * A company driver's date of birth (/dot/company-drivers) is private, like the one in personnel: seeing it needs
 * personnel.view_sensitive over that driver and changing it personnel.edit_sensitive too. DOT staff without them can
 * still save the driver, which must not erase it, and the audit log never holds it.
 *
 * Runs the real server actions, access check and form; only the database, sign-in and UI kit are replaced.
 * Run from apps/web: node --experimental-strip-types --test tests/dot-birth-date.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const ORG = 'org-1'
const SECRET = '1980-02-02'

const load = (file, modules) => {
  const source = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8')

  const code = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }
  }).outputText

  const loaded = { exports: {} }

  const requireFrom = name => {
    if (name in modules) return modules[name]
    if (name.startsWith('react')) return require(name)

    return {}
  }

  new Function('require', 'module', 'exports', code)(requireFrom, loaded, loaded.exports)

  return loaded.exports
}

/** The caller holds these permissions; `reach` lists the scopes that cover the driver. */
const setUp = ({ permissions = {}, reach = ['organization'], personnelId = 'person-1' } = {}) => {
  const writes = []
  const audits = []
  const row = { id: 'driver-1', organization_id: ORG, personnel_id: personnelId, driver_name: 'Pat Lee', license_number: 'D123', date_of_birth: SECRET }
  let created = false

  const from = table => {
    const query = {}
    const result = () => ({ data: table === 'forge_dot_company_drivers' && (created || query.whole) ? row : null, error: null })

    query.select = columns => ((query.whole = columns === '*'), query)
    for (const step of ['eq', 'is', 'order']) query[step] = () => query

    query.update = values => {
      if (table === 'forge_personnel') created = true
      writes.push({ table, values })

      return query
    }

    query.insert = values => ((created = true), writes.push({ table, values }), query)
    query.maybeSingle = async () => result()
    query.single = async () => ({ data: { id: 'driver-1' }, error: null })
    query.then = (resolve, reject) => Promise.resolve({ data: null, error: null }).then(resolve, reject)

    return query
  }

  const context = {
    user: { id: 'user-1' },
    activeOrganization: { id: ORG },
    permission: { scope: 'organization' },
    access: { effective: Object.entries(permissions).map(([permissionKey, scope]) => ({ permissionKey, scope, allowed: scope !== null })) }
  }

  const database = { createServiceRoleClient: () => ({ from }) }

  const server = load('lib/forgeDotServer.ts', {
    '@repo/supabase/server': database,
    '@/lib/forgeDot': {
      loadPersonForScope: async id => (id ? { id, organization_id: ORG } : null),
      personWithinScope: async ({ scope, person }) => (person ? reach.includes(scope) : scope === 'organization')
    }
  })

  const actions = load('app/(back)/dot/actions.ts', {
    'next/cache': { revalidatePath: () => {} },
    '@repo/supabase/server': database,
    '@/lib/forgeDotServer': server,
    '@/lib/forgeTenantAuth': { requireTenantPermission: async () => context },
    '@/lib/forgeLotoServer': { cleanText: value => (typeof value === 'string' && value.trim() ? value.trim() : null), audit: async entry => void audits.push(entry) }
  })

  const roster = () => writes.filter(write => write.table === 'forge_dot_company_drivers').map(write => write.values)

  return { actions, server, context, audits, roster }
}

const VALUES = {
  driver_name: 'Pat Lee', employee_number: '42', license_number: '', license_state: '', license_expires_on: '', date_of_birth: '', status: 'pending_mvr',
  mvr_consent_on: '', initial_mvr_on: '', last_mvr_on: '', next_mvr_due_on: '', insurance_effective_on: '', notes: ''
}

const BOTH = { 'personnel.view_sensitive': 'organization', 'personnel.edit_sensitive': 'organization' }

test('access follows the sensitive permissions and their scope', async () => {
  const access = options => {
    const { server, context } = setUp(options)

    return server.companyDriverBirthDateAccess(context, options.personnelId === undefined ? 'person-1' : options.personnelId)
  }

  assert.deepEqual(await access({}), { canView: false, canEdit: false })
  assert.deepEqual(await access({ permissions: BOTH }), { canView: true, canEdit: true })
  assert.deepEqual(await access({ permissions: { 'personnel.view_sensitive': 'organization' } }), { canView: true, canEdit: false })
  assert.deepEqual(await access({ permissions: { 'personnel.edit_sensitive': 'organization' } }), { canView: false, canEdit: false })
  assert.deepEqual(await access({ permissions: { 'personnel.view_sensitive': null } }), { canView: false, canEdit: false })
  assert.deepEqual(await access({ permissions: { 'personnel.view_sensitive': 'location' } }), { canView: false, canEdit: false }, 'outside their location')
  assert.deepEqual(await access({ permissions: { 'personnel.view_sensitive': 'location' }, personnelId: null, reach: ['location'] }), { canView: false, canEdit: false }, 'not in personnel')
})

test('saving without access neither erases nor replaces the date of birth', async () => {
  for (const permissions of [{}, { 'personnel.view_sensitive': 'organization' }]) {
    for (const date_of_birth of ['', '2001-01-01']) {
      const { actions, roster } = setUp({ permissions })
      const result = await actions.updateCompanyDriver({ driverId: 'driver-1', values: { ...VALUES, date_of_birth } })

      assert.equal(result.error, undefined)
      assert.equal(roster().length, 1)
      assert.ok(!('date_of_birth' in roster()[0]))
      assert.equal(roster()[0].driver_name, 'Pat Lee')
    }
  }
})

test('with access it can be changed and cleared', async () => {
  for (const [typed, saved] of [['2001-01-01', '2001-01-01'], ['', null]]) {
    const { actions, roster } = setUp({ permissions: BOTH })

    await actions.updateCompanyDriver({ driverId: 'driver-1', values: { ...VALUES, date_of_birth: typed } })
    assert.equal(roster()[0].date_of_birth, saved)
  }
})

test('the audit log never holds a date of birth', async () => {
  for (const run of [
    actions => actions.updateCompanyDriver({ driverId: 'driver-1', values: { ...VALUES, date_of_birth: '2001-01-01' } }),
    actions => actions.createCompanyDriver({ personnelId: null, values: { ...VALUES, date_of_birth: '2001-01-01' } })
  ]) {
    const { actions, audits } = setUp({ permissions: BOTH })

    await run(actions)
    assert.equal(audits.length, 1)
    assert.doesNotMatch(JSON.stringify(audits[0], (key, value) => (key === 'supabase' ? undefined : value)), /1980-02-02|2001-01-01/)
  }
})

test('adding a person does not clear what their driver file already filled in', async () => {
  const { actions, roster } = setUp()
  const result = await actions.createCompanyDriver({ personnelId: 'person-1', values: VALUES })

  // The roster row is found only after the company-driver flag is set.
  assert.equal(result.error, undefined)
  assert.deepEqual(Object.keys(roster().at(-1)).sort(), ['driver_name', 'employee_number', 'status', 'updated_by'])
})

test('the form shows the field only with access, and read-only without the right to change it', () => {
  const plain = tag => props => React.createElement(tag, props)

  const { default: CompanyDriverForm } = load('app/(back)/dot/company-drivers/[id]/CompanyDriverForm.tsx', {
    'next/navigation': { useRouter: () => ({ refresh: () => {} }) },
    '@repo/ui/components/ui/button': { Button: plain('button') },
    '@repo/ui/components/ui/input': { Input: plain('input') },
    '@repo/ui/components/ui/label': { Label: plain('label') },
    '@repo/ui/components/ui/textarea': { Textarea: plain('textarea') },
    '@/lib/forgeDotRules': { COMPANY_DRIVER_STATUS_LABELS: { pending_mvr: 'Pending MVR' } }
  })

  const birthInput = birthDateAccess =>
    renderToStaticMarkup(React.createElement(CompanyDriverForm, { driverId: 'driver-1', canEdit: true, birthDateAccess, initial: { ...VALUES, date_of_birth: birthDateAccess.canView ? SECRET : '' } })).match(/<input[^>]*cd-date_of_birth[^>]*>/)?.[0]

  assert.equal(birthInput({ canView: false, canEdit: false }), undefined)
  assert.match(birthInput({ canView: true, canEdit: false }), /readonly/i)
  assert.doesNotMatch(birthInput({ canView: true, canEdit: true }), /readonly/i)
})

test('the page sends the date of birth to the browser only with access', () => {
  const page = fs.readFileSync(path.join(__dirname, '../src/app/(back)/dot/company-drivers/[id]/page.tsx'), 'utf8')
  const uses = page.match(/[^\n]*driver\.date_of_birth[^\n]*/g) || []

  assert.equal(uses.length, 1)
  assert.match(uses[0], /birthDate\.canView &&/)
})
