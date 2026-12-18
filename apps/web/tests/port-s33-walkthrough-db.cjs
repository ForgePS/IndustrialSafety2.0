/**
 * Port slice 33 (Executive Walkthrough): database contract checks. Settings are saved in one step with their limits
 * (voices, speed, scene changes); share links expire within 90 days, at most 25 open per company, keep their token and
 * PIN, stay revoked once revoked and are never deleted on their own; opening a link counts a view and is rate limited
 * per address; PIN failures block; events are append-only and stay in their company; no direct access for anon or
 * signed-in users; permissions, grants and the menu.
 * Run: node apps/web/tests/port-s33-walkthrough-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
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
const TAG = `DBS33-${RUN}`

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

  assert.ok(result.status >= 400, label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data))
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
  execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore']
  })

const sha = value => crypto.createHash('sha256').update(value).digest('hex')
const inDays = days => new Date(Date.now() + days * 86400000).toISOString()
const PIN_HASH = 'scrypt$' + 'a'.repeat(32) + '$' + 'b'.repeat(128)

const makeLink = (label, extra = {}) =>
  rpc('forge_walkthrough_create_share_link', {
    p_organization_id: ORG,
    p_user_id: ADMIN,
    p_token_hash: sha(TAG + label),
    p_label: `${TAG} ${label}`,
    p_expires_at: inDays(7),
    p_pin_hash: null,
    p_allow_chapter_navigation: true,
    ...extra
  })

const open = (label, bucket = sha(TAG + 'visitor'), count = true) =>
  rpc('forge_walkthrough_open_share', { p_token_hash: sha(TAG + label), p_bucket_key: bucket, p_count_view: count })

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')
  const user = await signIn('user@forge2.local')
  const before = psql(`select row_to_json(s) from public.forge_walkthrough_settings s where organization_id = '${OTHER_ORG}';`).trim()
  const beforeOrg = psql(`select row_to_json(s) from public.forge_walkthrough_settings s where organization_id = '${ORG}';`).trim()

  try {
    // Settings: one step, fields left out keep their value, limits held
    const saved = await ok(
      rpc('forge_walkthrough_save_settings', {
        p_organization_id: OTHER_ORG,
        p_user_id: ADMIN,
        p_settings: { voice_profile: 'forge-female-warm', narration_speed: 110, closing_text: '  Thanks.  ', scene_overrides: { osha: { narrationText: 'Ours.', durationMs: 9000 } } }
      }),
      'save settings'
    )

    assert.equal(saved.voice_profile, 'forge-female-warm')
    assert.equal(saved.narration_speed, 110)
    assert.equal(saved.closing_text, 'Thanks.')
    assert.equal(saved.enabled, true)
    const again = await ok(rpc('forge_walkthrough_save_settings', { p_organization_id: OTHER_ORG, p_user_id: ADMIN, p_settings: { captions_default: false } }), 'save one field')

    assert.equal(again.voice_profile, 'forge-female-warm', 'a field left out keeps its value')
    assert.equal(again.captions_default, false)
    await fails(rpc('forge_walkthrough_save_settings', { p_organization_id: OTHER_ORG, p_user_id: ADMIN, p_settings: { voice_profile: 'Joanna' } }), /narration voices/, 'unknown voice')
    await fails(rpc('forge_walkthrough_save_settings', { p_organization_id: OTHER_ORG, p_user_id: ADMIN, p_settings: { narration_speed: 200 } }), /check constraint/, 'speed out of range')
    await fails(rpc('forge_walkthrough_save_settings', { p_organization_id: OTHER_ORG, p_user_id: ADMIN, p_settings: { theme: 'dark' } }), /Unknown walkthrough setting/, 'unknown setting')
    for (const overrides of [
      { osha: { narrationText: '' } },
      { osha: { durationMs: 1000 } },
      { osha: { voice: 'x' } },
      { 'Bad Key': { hidden: true } },
      { osha: { hidden: 'yes' } },
      []
    ])
      await fails(
        rpc('forge_walkthrough_save_settings', { p_organization_id: OTHER_ORG, p_user_id: ADMIN, p_settings: { scene_overrides: overrides } }),
        /Scene changes/,
        'bad scene change ' + JSON.stringify(overrides)
      )
    await fails(rest('forge_walkthrough_settings', 'organization_id=eq.' + OTHER_ORG, { method: 'PATCH', body: { scene_overrides: { osha: { durationMs: 1 } } } }), /check constraint/, 'direct write with a bad change')
    console.log('ok - settings saved in one step with their limits')

    // Share links: expiry, token and PIN shape, the 25 open link limit
    const link = await ok(makeLink('A', { p_pin_hash: PIN_HASH }), 'make link')

    assert.equal(link.revoked_at, null)
    assert.equal(link.view_count, 0)
    await fails(makeLink('B', { p_expires_at: inDays(91) }), /within 90 days/, 'expiry past 90 days')
    await fails(makeLink('B', { p_expires_at: inDays(-1) }), /within 90 days/, 'expiry in the past')
    await fails(makeLink('B', { p_token_hash: 'short' }), /check constraint/, 'token hash that is not a SHA-256')
    await fails(makeLink('B', { p_pin_hash: 'b'.repeat(64) }), /check constraint/, 'an unsalted PIN hash')
    await fails(makeLink('A'), /duplicate key|unique/, 'same token twice')
    await fails(makeLink('B', { p_label: '   ' }), /check constraint/, 'empty label')
    const open25 = Number(psql(`select count(*) from public.forge_walkthrough_share_links where organization_id = '${ORG}' and revoked_at is null and expires_at > now();`))

    for (let i = open25; i < 25; i += 1) await ok(makeLink('fill' + i), 'fill link ' + i)
    await fails(makeLink('C'), /25 open share links/, '26th open link')
    psql(`update public.forge_walkthrough_share_links set revoked_at = now() where label like '${TAG} fill%';`)
    console.log('ok - links expire within 90 days, keep a hashed token and a salted PIN, 25 open at most')

    // Rules: token, PIN and company fixed; expiry only earlier; revoked stays revoked; no deletes
    await fails(rest('forge_walkthrough_share_links', 'id=eq.' + link.id, { method: 'PATCH', body: { token_hash: sha('other') } }), /don't change/, 'token changed')
    await fails(rest('forge_walkthrough_share_links', 'id=eq.' + link.id, { method: 'PATCH', body: { pin_hash: null } }), /don't change/, 'PIN removed')
    await fails(rest('forge_walkthrough_share_links', 'id=eq.' + link.id, { method: 'PATCH', body: { organization_id: OTHER_ORG } }), /don't change/, 'company changed')
    await fails(rest('forge_walkthrough_share_links', 'id=eq.' + link.id, { method: 'PATCH', body: { expires_at: inDays(30) } }), /only move earlier/, 'expiry extended')
    await fails(rest('forge_walkthrough_share_links', 'id=eq.' + link.id, { method: 'DELETE' }), /revoked, not deleted/, 'delete a link')
    console.log('ok - token, PIN and company fixed, expiry only earlier, links never deleted')

    // Opening: ready with the link's company, counted; states for unknown, malformed, revoked, expired and off
    const first = await ok(open('A'), 'open link')

    assert.equal(first.state, 'ready')
    assert.equal(first.organization_id, ORG)
    assert.equal(first.pin_hash, PIN_HASH)
    assert.deepEqual(Object.keys(first).sort(), ['allow_chapter_navigation', 'expires_at', 'label', 'link_id', 'organization_id', 'pin_hash', 'state'])
    await ok(open('A', undefined, false), 'open without counting')
    const viewed = await ok(rest('forge_walkthrough_share_links', 'id=eq.' + link.id + '&select=view_count,last_viewed_at'), 'views')

    assert.equal(viewed[0].view_count, 1, 'a PIN attempt does not count as a view')
    assert.ok(viewed[0].last_viewed_at)
    assert.equal((await ok(open('nope'), 'unknown')).state, 'not_found')
    assert.equal(
      (await ok(rpc('forge_walkthrough_open_share', { p_token_hash: 'x', p_bucket_key: sha(TAG + 'visitor') }), 'malformed')).state,
      'not_found'
    )
    const late = await ok(makeLink('late', { p_expires_at: inDays(1) }), 'link to expire')

    psql(`alter table public.forge_walkthrough_share_links disable trigger forge_walkthrough_share_rules;
          update public.forge_walkthrough_share_links set created_at = now() - interval '2 days', expires_at = now() - interval '1 hour' where id = '${late.id}';
          alter table public.forge_walkthrough_share_links enable trigger forge_walkthrough_share_rules;`)
    assert.equal((await ok(open('late'), 'expired')).state, 'expired')
    await ok(rpc('forge_walkthrough_save_settings', { p_organization_id: ORG, p_user_id: ADMIN, p_settings: { enabled: false } }), 'turn off')
    assert.equal((await ok(open('A'), 'off')).state, 'off')
    await ok(rpc('forge_walkthrough_save_settings', { p_organization_id: ORG, p_user_id: ADMIN, p_settings: { enabled: true } }), 'turn on')
    const revoked = await ok(rpc('forge_walkthrough_revoke_share_link', { p_organization_id: ORG, p_link_id: link.id, p_user_id: ADMIN }), 'revoke')

    assert.ok(revoked.revoked_at)
    assert.equal((await ok(open('A'), 'revoked')).state, 'revoked')
    await fails(rpc('forge_walkthrough_revoke_share_link', { p_organization_id: ORG, p_link_id: link.id, p_user_id: ADMIN }), /already revoked/, 'revoke twice')
    await fails(rpc('forge_walkthrough_revoke_share_link', { p_organization_id: OTHER_ORG, p_link_id: late.id, p_user_id: ADMIN }), /not found/, "revoke another company's link")
    await fails(rest('forge_walkthrough_share_links', 'id=eq.' + link.id, { method: 'PATCH', body: { revoked_at: null } }), /stays revoked/, 'un-revoke')
    console.log('ok - opening counts a view; unknown, expired, revoked and switched-off links do not open')

    // Rate limits: 60 opens per 10 minutes per address, 5 PIN failures per 15 minutes
    const busy = sha(TAG + 'busy')

    for (let i = 0; i < 60; i += 1) assert.notEqual((await ok(open('nope', busy), 'open ' + i)).state, 'limited')
    assert.equal((await ok(open('nope', busy), 'open 61')).state, 'limited')
    assert.equal((await ok(open('late', sha(TAG + 'other visitor')), 'another address')).state, 'expired', 'another address is not limited')
    const pin = sha(TAG + 'pin')

    for (let i = 0; i < 5; i += 1) assert.equal(await ok(rpc('forge_walkthrough_rate_hit', { p_bucket_key: pin, p_kind: 'pin' }), 'pin ' + i), true)
    assert.equal(await ok(rpc('forge_walkthrough_rate_blocked', { p_bucket_key: pin, p_kind: 'pin' }), 'not yet blocked'), false)
    assert.equal(await ok(rpc('forge_walkthrough_rate_hit', { p_bucket_key: pin, p_kind: 'pin' }), 'pin 6'), false)
    assert.equal(await ok(rpc('forge_walkthrough_rate_blocked', { p_bucket_key: pin, p_kind: 'pin' }), 'blocked'), true)
    await fails(rest('forge_walkthrough_rate_limits', '', { method: 'POST', body: { bucket_key: '1.2.3.4', kind: 'open' } }), /check constraint/, 'an address as a bucket')
    console.log('ok - opening and PIN guesses rate limited per address')

    // Events: append-only and in the link's company
    const events = await ok(rest('forge_walkthrough_events', `share_link_id=eq.${link.id}&select=id,kind&order=created_at`), 'events')

    assert.deepEqual(events.map(row => row.kind), ['share_created', 'share_opened', 'share_revoked'])
    await fails(rest('forge_walkthrough_events', 'id=eq.' + events[0].id, { method: 'PATCH', body: { kind: 'started' } }), /don't change/, 'change an event')
    await fails(
      rest('forge_walkthrough_events', '', { method: 'POST', body: { organization_id: OTHER_ORG, kind: 'share_opened', share_link_id: link.id } }),
      /another company/,
      "an event on another company's link"
    )
    await fails(rest('forge_walkthrough_events', '', { method: 'POST', body: { organization_id: ORG, kind: 'share_opened' } }), /check constraint/, 'share event without a link')
    console.log('ok - events append-only and in their company')

    // No direct access for anon or signed-in users
    for (const table of ['forge_walkthrough_settings', 'forge_walkthrough_share_links', 'forge_walkthrough_events', 'forge_walkthrough_rate_limits'])
      for (const token of [ANON_KEY, user.access_token]) {
        const read = await request('/rest/v1/' + table + '?select=*&limit=1', { token })

        assert.ok(read.status >= 400 || (Array.isArray(read.data) && read.data.length === 0), table + ' closed')
      }
    for (const [fn, body] of [
      ['forge_walkthrough_open_share', { p_token_hash: sha(TAG + 'A'), p_bucket_key: sha('x') }],
      ['forge_walkthrough_save_settings', { p_organization_id: ORG, p_user_id: ADMIN, p_settings: {} }],
      ['forge_walkthrough_create_share_link', { p_organization_id: ORG, p_user_id: ADMIN, p_token_hash: sha('x'), p_label: 'x', p_expires_at: inDays(1) }],
      ['forge_walkthrough_rate_hit', { p_bucket_key: sha('x'), p_kind: 'open' }]
    ])
      for (const token of [ANON_KEY, user.access_token]) assert.ok((await request('/rest/v1/rpc/' + fn, { token, method: 'POST', body })).status >= 400, fn + ' closed')
    console.log('ok - no direct access for anon or signed-in users')

    // Permissions, grants and the menu
    const permissions = psql(
      `select string_agg(permission_key || ':' || is_sensitive, ',' order by permission_key) from public.forge_permission_registry where feature_key = 'executive_walkthrough';`
    ).trim()

    assert.equal(permissions, 'presentation.manage:false,presentation.share:true,presentation.view:false')
    const roles = psql(
      `select string_agg(distinct r.role_key, ',' order by r.role_key) from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id where p.permission_key = 'presentation.share' and rp.allowed;`
    ).trim()

    assert.equal(roles, 'company-administrator,company-owner')
    const nav = psql(`select route || ':' || category || ':' || (settings->>'required_permission') from public.forge_experience_elements where element_key = 'nav.executive_walkthrough';`).trim()

    assert.equal(nav, '/presentation:System Tools:presentation.view')
    console.log('ok - permissions, grants and the menu')
  } finally {
    psql(`alter table public.forge_walkthrough_share_links disable trigger forge_walkthrough_share_rules;
          delete from public.forge_walkthrough_share_links where label like '${TAG}%';
          alter table public.forge_walkthrough_share_links enable trigger forge_walkthrough_share_rules;
          delete from public.forge_walkthrough_rate_limits where bucket_key in ('${sha(TAG + 'visitor')}', '${sha(TAG + 'busy')}', '${sha(TAG + 'other visitor')}', '${sha(TAG + 'pin')}');
          update public.forge_walkthrough_settings set enabled = true where organization_id = '${ORG}';`)
    if (!before) psql(`delete from public.forge_walkthrough_settings where organization_id = '${OTHER_ORG}';`)
    if (!beforeOrg) psql(`delete from public.forge_walkthrough_settings where organization_id = '${ORG}';`)
  }

  console.log('\nport-s33 walkthrough database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
