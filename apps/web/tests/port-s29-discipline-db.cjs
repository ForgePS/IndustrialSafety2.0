/**
 * Port slice 29 (disciplinary actions): database contract checks. Points and counts-until set from the type and date
 * (Feb 29 ends Feb 28); types, categories, a reason, the company and the file checked; rescinding needs a reason and
 * freezes the action; no direct access for anon or signed-in users; permissions and grants.
 * Run: node apps/web/tests/port-s29-discipline-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const PERSON = '60000000-0000-4000-8000-000000003002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S29 ${RUN}`

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: {
      apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  return { status: response.status, data }
}

const rest = (table, query = '', options = {}) => request('/rest/v1/' + table + (query ? '?' + query : ''), options)
const rpc = (fn, body, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body })

async function ok(promise, label) {
  const result = await promise

  if (result.status >= 300) throw new Error(label + ' failed: ' + result.status + ' ' + JSON.stringify(result.data))

  return result.data
}

async function fails(promise, pattern, label) {
  const result = await promise

  assert.ok(
    result.status >= 400,
    label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data)
  )
  assert.match(String(result.data?.message || JSON.stringify(result.data)), pattern, label)
}

async function signIn(email) {
  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!' })
  })
  const data = await response.json()

  if (!data.access_token) throw new Error('Sign-in failed for ' + email)

  return data
}

const psql = sql =>
  execFileSync(
    'docker',
    ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }
  )

const TABLE = 'forge_personnel_disciplinary_actions'
const add = data =>
  rest(TABLE, '', {
    method: 'POST',
    body: {
      organization_id: ORG,
      personnel_id: PERSON,
      category: 'safety',
      action_date: '2026-03-10',
      ...data,
      reason: `${TAG} ${data.reason || 'Reason'}`
    }
  })
const change = (id, data) => rest(TABLE, 'id=eq.' + id, { method: 'PATCH', body: data })

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY)
    throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')
  const user = await signIn('user@forge2.local')
  const otherPerson = psql(
    `select id from public.forge_personnel where organization_id = '${OTHER_ORG}' limit 1;`
  ).trim()

  try {
    // Points and the end date come from the type and date, whatever is sent
    const [warning] = await ok(
      add({ action_type: 'written_warning', points: 99, counts_until: '2000-01-01', created_by: ADMIN }),
      'add'
    )

    assert.equal(warning.points, 10)
    assert.equal(warning.counts_until, '2027-03-10')
    assert.equal(warning.status, 'active')
    const [leap] = await ok(add({ action_type: 'coaching', action_date: '2024-02-29' }), 'leap day')

    assert.equal(leap.counts_until, '2025-02-28', 'Feb 29 counts until Feb 28')
    const [changed] = await ok(
      change(warning.id, { action_type: 'final_warning', action_date: '2026-04-01', points: 1 }),
      'edit'
    )

    assert.equal(changed.points, 15)
    assert.equal(changed.counts_until, '2027-04-01')
    console.log('ok - points and counts-until set from the type and date')

    // Checks
    await fails(add({ action_type: 'demotion' }), /check constraint/, 'unknown action type')
    await fails(add({ action_type: 'coaching', category: 'mood' }), /check constraint/, 'unknown category')
    await fails(
      rest(TABLE, '', {
        method: 'POST',
        body: {
          organization_id: ORG,
          personnel_id: PERSON,
          action_type: 'coaching',
          action_date: '2026-01-01',
          reason: '  '
        }
      }),
      /check constraint/,
      'blank reason'
    )
    if (otherPerson)
      await fails(
        add({ action_type: 'coaching', personnel_id: otherPerson }),
        /isn't in this company/,
        "another company's person"
      )
    await fails(
      change(warning.id, { personnel_id: '60000000-0000-4000-8000-000000003001' }),
      /stays on the file/,
      'moved to another person'
    )
    await fails(change(warning.id, { status: 'rescinded' }), /forge_discipline_rescinded/, 'rescinded without a reason')
    console.log('ok - types, categories, reason, company and file checked')

    // Rescinding
    const [rescinded] = await ok(
      change(warning.id, {
        status: 'rescinded',
        rescinded_at: new Date().toISOString(),
        rescinded_reason: 'Issued in error',
        rescinded_by: ADMIN
      }),
      'rescind'
    )

    assert.equal(rescinded.status, 'rescinded')
    await fails(change(warning.id, { reason: `${TAG} rewritten` }), /can't be changed/, 'edit after rescinding')
    await fails(
      change(warning.id, { status: 'active', rescinded_at: null, rescinded_reason: null }),
      /can't be changed/,
      'un-rescind'
    )
    await ok(change(warning.id, { archived_at: new Date().toISOString() }), 'archive a rescinded action')
    console.log('ok - rescinded actions are kept as they are')

    // No direct access for anon or signed-in users
    for (const token of [null, user.access_token]) {
      const read = await request('/rest/v1/' + TABLE + '?select=id&limit=1', token ? { token } : { token: ANON_KEY })

      assert.ok(
        read.status >= 400 || (Array.isArray(read.data) && read.data.length === 0),
        'closed to ' + (token ? 'signed-in users' : 'anon')
      )
    }
    console.log('ok - no direct access for anon or signed-in users')

    // Permissions and grants
    const permissions = psql(
      `select string_agg(permission_key || ':' || is_sensitive || ':' || default_scope, ',' order by permission_key) from public.forge_permission_registry where permission_key like 'personnel.discipline.%';`
    ).trim()

    assert.equal(
      permissions,
      'personnel.discipline.manage:true:organization,personnel.discipline.view:true:organization'
    )
    const roles = psql(
      `select string_agg(distinct r.role_key, ',' order by r.role_key) from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id where p.permission_key = 'personnel.discipline.manage' and rp.allowed;`
    ).trim()

    assert.equal(roles, 'company-administrator,company-owner,hr-manager')
    console.log('ok - permissions and grants')
  } finally {
    psql(
      `delete from public.forge_personnel_disciplinary_actions where organization_id = '${ORG}' and reason like '${TAG}%';`
    )
  }

  console.log('\nport-s29 disciplinary actions database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
