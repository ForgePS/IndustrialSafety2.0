/**
 * Port slice 32a (Labels & Printing): database contract checks. Template codes; versions start as drafts, one draft at
 * a time, publishing archives the last published version, published versions never change and only drafts are
 * deleted; new drafts copy the latest version; media defaults once per company; no direct access for anon or signed-in
 * users; permissions, grants and the menu.
 * Run: node apps/web/tests/port-s32-labels-db.cjs   (needs Docker for the local database)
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
const RUN = Date.now().toString().slice(-7)
const TAG = `DBS32-${RUN}`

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

const add = (code, extra = {}) =>
  rest('forge_label_templates', '', { method: 'POST', body: { organization_id: ORG, code: `${TAG}-${code}`, name: `${TAG} ${code}`, ...extra } })
const versions = id => rest('forge_label_template_versions', `template_id=eq.${id}&select=id,version,status,published_at,layout&order=version`)
const LAYOUT = { kind: 'ELEMENTS', elements: [{ id: 't', type: 'text', x: 0.1, y: 0.1, width: 3, height: 0.3, content: '{{title}}' }] }

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY)
    throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')
  const user = await signIn('user@forge2.local')

  try {
    // Templates: plain codes, unique in the company, code and company fixed
    const [template] = await ok(add('A'), 'add template')

    await fails(add('A'), /duplicate key|unique/, 'same code twice')
    await fails(add('B', { code: 'has space' }), /check constraint/, 'code with a space')
    await fails(rest('forge_label_templates', 'id=eq.' + template.id, { method: 'PATCH', body: { code: `${TAG}-Z` } }), /don't change/, 'code changed')
    console.log('ok - template codes checked')

    // Versions: drafts only on insert, one draft, publish archives the last, published frozen
    await fails(
      rest('forge_label_template_versions', '', { method: 'POST', body: { organization_id: ORG, template_id: template.id, version: 1, status: 'published', published_at: new Date().toISOString() } }),
      /starts as a draft/,
      'insert published'
    )
    await fails(
      rest('forge_label_template_versions', '', { method: 'POST', body: { organization_id: OTHER_ORG, template_id: template.id, version: 1 } }),
      /template's company/,
      "another company's version"
    )
    const first = await ok(rpc('forge_label_new_draft', { p_template_id: template.id, p_user_id: ADMIN }), 'first draft')

    assert.equal(first.version, 1)
    assert.equal(first.status, 'draft')
    await fails(rpc('forge_label_new_draft', { p_template_id: template.id, p_user_id: ADMIN }), /already has a draft/, 'second draft')
    await fails(rpc('forge_label_publish', { p_template_id: template.id, p_user_id: ADMIN }), /Add something/, 'publish an empty label')
    await fails(
      rest('forge_label_template_versions', 'id=eq.' + first.id, { method: 'PATCH', body: { layout: { kind: 'POSTER' } } }),
      /forge_label_version_layout_shape/,
      'unknown layout kind'
    )
    await ok(rest('forge_label_template_versions', 'id=eq.' + first.id, { method: 'PATCH', body: { layout: LAYOUT, fields: [{ key: 'title', required: true }] } }), 'save draft')
    const v1 = await ok(rpc('forge_label_publish', { p_template_id: template.id, p_user_id: ADMIN }), 'publish v1')

    assert.equal(v1.status, 'published')
    assert.ok(v1.published_at)
    await fails(rest('forge_label_template_versions', 'id=eq.' + first.id, { method: 'PATCH', body: { dpi: 203 } }), /doesn't change/, 'change published')
    await fails(rest('forge_label_template_versions', 'id=eq.' + first.id, { method: 'PATCH', body: { status: 'draft' } }), /can only be archived/, 'unpublish')
    await fails(rest('forge_label_template_versions', 'id=eq.' + first.id, { method: 'DELETE' }), /Only a draft/, 'delete published')
    const second = await ok(rpc('forge_label_new_draft', { p_template_id: template.id, p_user_id: ADMIN }), 'second draft')

    assert.equal(second.version, 2)
    assert.deepEqual(second.layout, LAYOUT, 'a new draft copies the latest version')
    await ok(rpc('forge_label_publish', { p_template_id: template.id, p_user_id: ADMIN }), 'publish v2')
    const after = await ok(versions(template.id), 'versions')

    assert.deepEqual(after.map(row => row.version + ':' + row.status), ['1:archived', '2:published'])
    const third = await ok(rpc('forge_label_new_draft', { p_template_id: template.id, p_user_id: ADMIN }), 'third draft')

    await ok(rest('forge_label_template_versions', 'id=eq.' + third.id, { method: 'DELETE' }), 'discard a draft')
    console.log('ok - one draft, publish archives the last, published versions frozen')

    // Media defaults, once per company
    const before = await ok(rest('forge_label_media_profiles', `organization_id=eq.${ORG}&select=id`), 'media')

    await ok(rpc('forge_label_media_defaults', { p_organization_id: ORG }), 'defaults')
    await ok(rpc('forge_label_media_defaults', { p_organization_id: ORG }), 'defaults again')
    const media = await ok(rest('forge_label_media_profiles', `organization_id=eq.${ORG}&select=name,width_in,height_in`), 'media after')

    assert.ok(media.length >= 4)
    if (!before.length) assert.equal(media.length, 4, 'four Brady defaults')
    await fails(
      rest('forge_label_media_profiles', '', { method: 'POST', body: { organization_id: ORG, name: `${TAG} wide`, width_in: 4, height_in: 2, printable_width_in: 5 } }),
      /check constraint/,
      'printable wider than the media'
    )
    console.log('ok - media defaults and checks')

    // No direct access for anon or signed-in users
    for (const table of ['forge_label_templates', 'forge_label_template_versions', 'forge_label_media_profiles'])
      for (const token of [null, user.access_token]) {
        const read = await request('/rest/v1/' + table + '?select=id&limit=1', token ? { token } : { token: ANON_KEY })

        assert.ok(read.status >= 400 || (Array.isArray(read.data) && read.data.length === 0), table + ' closed to ' + (token ? 'signed-in users' : 'anon'))
      }
    for (const token of [ANON_KEY, user.access_token]) {
      const call = await request('/rest/v1/rpc/forge_label_publish', { token, method: 'POST', body: { p_template_id: template.id, p_user_id: ADMIN } })

      assert.ok(call.status >= 400, 'publish closed to anon and signed-in users')
    }
    console.log('ok - no direct access for anon or signed-in users')

    // Permissions, grants and the menu
    const permissions = psql(
      `select string_agg(permission_key || ':' || tenant_can_scope, ',' order by permission_key) from public.forge_permission_registry where feature_key = 'label_printing';`
    ).trim()

    assert.equal(permissions, 'printing.manage:true,printing.print:true,printing.templates:false,printing.view:true')
    const roles = psql(
      `select string_agg(distinct r.role_key, ',' order by r.role_key) from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id where p.permission_key = 'printing.templates' and rp.allowed;`
    ).trim()

    assert.equal(roles, 'company-administrator,company-owner')
    const nav = psql(`select route || ':' || category || ':' || (settings->>'required_permission') from public.forge_experience_elements where element_key = 'nav.label_printing';`).trim()

    assert.equal(nav, '/printing:System Tools:printing.view')
    console.log('ok - permissions, grants and the menu')
  } finally {
    psql(
      `delete from public.forge_label_templates where organization_id = '${ORG}' and code like '${TAG}%'; delete from public.forge_label_media_profiles where organization_id = '${ORG}' and name like '${TAG}%';`
    )
  }

  console.log('\nport-s32 labels database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
