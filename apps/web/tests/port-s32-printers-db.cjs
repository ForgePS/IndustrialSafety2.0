/**
 * Port slice 32b (Labels & Printing: printers and bridges): database contract checks. Pairing codes work once, before
 * they expire, never for a device another bridge has; one printer per device and one default per location; jobs stay
 * claimable by their bridge until reported (as in 1.0), priority first, unpublished printers wait and old jobs expire;
 * finished jobs never change (but lose links to deleted rows); events are append-only; no direct access for anon or
 * signed-in users; printing.manage and its grants.
 * Run: node apps/web/tests/port-s32-printers-db.cjs   (needs Docker for the local database)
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
const TAG = `DBS32B-${RUN}`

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

const sha = value => require('crypto').createHash('sha256').update(value).digest('hex')
const LAYOUT = { kind: 'ELEMENTS', elements: [{ id: 't', type: 'text', x: 0.1, y: 0.1, width: 1.5, height: 0.3, content: 'x' }] }
const PNG = '\\x89504e470d0a1a0a'

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')
  const user = await signIn('user@forge2.local')

  try {
    // Pairing: a code works once, before it expires, and never for a device another bridge has
    const [bridge] = await ok(rest('forge_printer_bridges', '', { method: 'POST', body: { organization_id: ORG, name: `${TAG} A`, device_id: `pending:${TAG}-a` } }), 'add bridge')
    const [other] = await ok(rest('forge_printer_bridges', '', { method: 'POST', body: { organization_id: ORG, name: `${TAG} B`, device_id: `${TAG}-taken` } }), 'add other bridge')
    const code = (n, minutes = 10, bridgeId = bridge.id) =>
      rest('forge_bridge_pairing_codes', '', { method: 'POST', body: { organization_id: ORG, bridge_id: bridgeId, code_hash: sha(`${TAG}-${n}`), expires_at: new Date(Date.now() + minutes * 60000).toISOString() } })
    const pair = (n, device) => rpc('forge_bridge_pair', { p_code_hash: sha(`${TAG}-${n}`), p_device_id: device, p_token_hash: sha('token'), p_computer_name: 'PC', p_os_version: 'Windows', p_bridge_version: '1.4.0', p_name: '' })

    await ok(code(1, -1), 'expired code')
    await fails(pair(1, `${TAG}-dev`), /expired/, 'expired code')
    await ok(code(2), 'code')
    await fails(pair(2, `${TAG}-taken`), /already paired/, 'device of another bridge')
    const paired = await ok(pair(2, `${TAG}-dev`), 'pair')

    assert.equal(paired.status, 'ONLINE')
    assert.equal(paired.device_id, `${TAG}-dev`)
    assert.equal(paired.name, `${TAG} A`, 'an empty name keeps the bridge name')
    await fails(pair(2, `${TAG}-dev`), /not found or already used/, 'code used twice')
    await fails(pair(99, `${TAG}-dev`), /not found/, 'unknown code')
    await fails(rest('forge_printer_bridges', 'id=eq.' + bridge.id, { method: 'PATCH', body: { organization_id: OTHER_ORG } }), /stays in its company/, 'bridge moved company')
    await fails(rest('forge_printer_bridges', 'id=eq.' + bridge.id, { method: 'PATCH', body: { access_token_hash: 'plain' } }), /check constraint/, 'token kept in plain')
    console.log('ok - pairing')

    // Printers: one per device on a bridge, one default per location
    const [printer] = await ok(rest('forge_printers', '', { method: 'POST', body: { organization_id: ORG, bridge_id: bridge.id, device_identifier: 'Brady', name: 'Brady' } }), 'add printer')

    assert.equal(printer.enabled, false, 'printers start unpublished')
    await fails(rest('forge_printers', '', { method: 'POST', body: { organization_id: ORG, bridge_id: bridge.id, device_identifier: 'Brady', name: 'Again' } }), /duplicate key|unique/, 'same device twice')
    const [second] = await ok(rest('forge_printers', '', { method: 'POST', body: { organization_id: ORG, bridge_id: bridge.id, device_identifier: 'Other', name: 'Other', is_default: true } }), 'default printer')

    await fails(rest('forge_printers', 'id=eq.' + printer.id, { method: 'PATCH', body: { is_default: true } }), /duplicate key|unique/, 'two defaults')
    await ok(rest('forge_printers', 'id=eq.' + second.id, { method: 'PATCH', body: { is_default: false } }), 'clear default')
    console.log('ok - printers')

    // Jobs: claimed once each, priority first, unpublished printers wait, old jobs expire
    const job = (name, extra = {}) =>
      ok(rest('forge_print_jobs', '', { method: 'POST', body: { organization_id: ORG, printer_id: printer.id, bridge_id: bridge.id, label_name: `${TAG} ${name}`, width_in: 2, height_in: 1, dpi: 300, ...extra } }), 'job ' + name).then(rows => rows[0])

    await fails(rest('forge_print_jobs', '', { method: 'POST', body: { organization_id: OTHER_ORG, printer_id: printer.id, label_name: 'x', width_in: 2, height_in: 1, dpi: 300 } }), /isn't in this company/, "another company's printer")
    const low = await job('low')
    const high = await job('high', { priority: 5 })
    const old = await job('old', { expires_at: new Date(Date.now() - 60000).toISOString() })

    assert.deepEqual(await ok(rpc('forge_bridge_claim_jobs', { p_bridge_id: bridge.id, p_limit: 10 }), 'claim unpublished'), [], 'unpublished printers wait')
    await ok(rest('forge_printers', 'id=eq.' + printer.id, { method: 'PATCH', body: { enabled: true } }), 'publish printer')
    const [a, b] = await Promise.all([rpc('forge_bridge_claim_jobs', { p_bridge_id: bridge.id, p_limit: 1 }), rpc('forge_bridge_claim_jobs', { p_bridge_id: bridge.id, p_limit: 1 })])
    const firstIds = [...a.data, ...b.data].map(row => row.id)

    // As in 1.0, a job stays claimable by its bridge until the bridge reports on it (the bridge skips ids it already
    // has), so when one poll waits for the other, it can be handed the job the first just took. Neither poll fails,
    // and only this bridge's waiting jobs are handed out, each logged as delivering once.
    assert.ok(!a.error && !b.error, 'two polls at once both succeed')
    assert.equal(firstIds.length, 2)
    assert.ok(firstIds.every(id => id === low.id || id === high.id), 'only waiting jobs are handed out')
    assert.ok(firstIds.includes(high.id), 'highest priority first')
    const claimed = await ok(rpc('forge_bridge_claim_jobs', { p_bridge_id: bridge.id, p_limit: 1 }), 'claim again')

    assert.equal(claimed[0].id, high.id, 'highest priority first, and handed out again until reported')
    assert.equal(claimed[0].status, 'DELIVERING')
    const events = await ok(rest('forge_print_job_events', `job_id=eq.${high.id}&event=eq.job.delivering`), 'delivering events')

    assert.equal(events.length, 1, 'handing a job out again adds no event')
    const expired = await ok(rest('forge_print_jobs', 'id=eq.' + old.id), 'old job')

    assert.equal(expired[0].status, 'EXPIRED')
    assert.ok(!firstIds.includes(old.id), 'expired jobs are never handed out')
    const all = await ok(rpc('forge_bridge_claim_jobs', { p_bridge_id: bridge.id, p_limit: 10 }), 'claim all')

    assert.deepEqual(all.map(row => row.id).sort(), [high.id, low.id].sort(), 'every waiting job is handed out')
    console.log('ok - claiming')

    // Finished jobs: never change, except losing links to deleted rows; events append-only
    await ok(rest('forge_print_jobs', 'id=eq.' + high.id, { method: 'PATCH', body: { status: 'PRINTING' } }), 'printing')
    await ok(rest('forge_print_jobs', 'id=eq.' + high.id, { method: 'PATCH', body: { status: 'COMPLETED' } }), 'completed')
    const [done] = await ok(rest('forge_print_jobs', 'id=eq.' + high.id), 'done job')

    assert.ok(done.started_at && done.completed_at && done.delivered_at)
    await ok(rest('forge_print_jobs', 'id=eq.' + high.id, { method: 'PATCH', body: { status: 'COMPLETED' } }), 'completed again')
    await fails(rest('forge_print_jobs', 'id=eq.' + high.id, { method: 'PATCH', body: { status: 'FAILED' } }), /finished/, 'fail a printed job')
    await fails(rest('forge_print_jobs', 'id=eq.' + high.id, { method: 'PATCH', body: { copies: 3 } }), /finished/, 'change a printed job')
    await fails(rest('forge_print_jobs', 'id=eq.' + low.id, { method: 'PATCH', body: { field_values: { a: 'b' } } }), /don't change/, 'change the label')
    const [event] = await ok(rest('forge_print_job_events', `job_id=eq.${high.id}&limit=1`), 'an event')

    await fails(rest('forge_print_job_events', 'id=eq.' + event.id, { method: 'PATCH', body: { message: 'x' } }), /record/, 'edit an event')
    await fails(rest('forge_print_job_events', 'id=eq.' + event.id, { method: 'DELETE' }), /record/, 'delete an event')
    await ok(rest('forge_print_job_artifacts', '', { method: 'POST', body: { job_id: high.id, organization_id: ORG, bytes: PNG } }), 'label')
    await fails(rest('forge_print_job_artifacts', 'job_id=eq.' + high.id, { method: 'PATCH', body: { download_token: 'short' } }), /check constraint/, 'weak link')
    await ok(rest('forge_printer_bridges', 'id=eq.' + bridge.id, { method: 'DELETE' }), 'delete the bridge')
    const [kept] = await ok(rest('forge_print_jobs', 'id=eq.' + high.id), 'kept job')

    assert.equal(kept.status, 'COMPLETED')
    assert.equal(kept.printer_id, null)
    assert.equal(kept.bridge_id, null)
    console.log('ok - finished jobs, events and deletes')

    // Closed to anon and signed-in users
    for (const token of [null, user.access_token])
      for (const table of ['forge_printer_bridges', 'forge_bridge_pairing_codes', 'forge_printers', 'forge_print_jobs', 'forge_print_job_artifacts', 'forge_print_job_events']) {
        const read = await request('/rest/v1/' + table + '?select=*&limit=1', token ? { token } : { token: ANON_KEY })

        assert.ok(read.status >= 400 || (Array.isArray(read.data) && read.data.length === 0), table + ' closed to ' + (token ? 'signed-in users' : 'anon'))
      }
    for (const token of [ANON_KEY, user.access_token]) {
      for (const [fn, body] of [
        ['forge_bridge_claim_jobs', { p_bridge_id: other.id, p_limit: 1 }],
        ['forge_bridge_pair', { p_code_hash: sha('x'), p_device_id: 'x', p_token_hash: sha('x'), p_computer_name: null, p_os_version: null, p_bridge_version: null, p_name: null }]
      ]) {
        const call = await request('/rest/v1/rpc/' + fn, { token, method: 'POST', body })

        assert.ok(call.status >= 400, fn + ' closed to anon and signed-in users')
      }
    }
    console.log('ok - no direct access for anon or signed-in users')

    // printing.manage and its grants
    const scope = psql(`select tenant_can_scope || ':' || default_scope from public.forge_permission_registry where permission_key = 'printing.manage';`).trim()

    assert.equal(scope, 'true:location')
    const ownerHas = psql(
      `select count(*) from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id where p.permission_key = 'printing.manage' and rp.allowed and r.role_key = 'company-owner';`
    ).trim()

    assert.ok(Number(ownerHas) > 0, 'company owners can manage printers')
    const employeeHas = psql(
      `select count(*) from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id where p.permission_key = 'printing.manage' and rp.allowed and r.role_key = 'employee';`
    ).trim()

    assert.equal(employeeHas, '0', 'employees can’t manage printers')
    console.log('ok - permission and grants')
  } finally {
    psql(`delete from public.forge_print_jobs where organization_id = '${ORG}' and label_name like '${TAG}%'; delete from public.forge_printer_bridges where organization_id = '${ORG}' and name like '${TAG}%';`)
  }

  console.log('\nport-s32 printers database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
