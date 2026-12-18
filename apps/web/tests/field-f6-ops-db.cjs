/**
 * Field slice F6 (operations, emergency, messages): database contract checks for the plant emergency numbers.
 * Phone and label checks, one main number per place (company-wide and per location), numbers stay in their company,
 * at most 20 per place, values are trimmed, and signed-in users have no direct access (service role only).
 * Run: node apps/web/tests/field-f6-ops-db.cjs
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')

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
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-7)

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'return=representation' },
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

async function ok(promise, label) {
  const result = await promise

  if (result.status >= 300) throw new Error(label + ' failed: ' + result.status + ' ' + JSON.stringify(result.data))

  return result.data
}

async function fails(promise, pattern, label) {
  const result = await promise

  assert.ok(result.status >= 400, label + ' should fail but returned ' + result.status)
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

const number = (patch = {}) => ({ organization_id: ORG, label: `F6 DB ${RUN}`, phone: '555-0100', created_by: ADMIN, ...patch })

async function main() {
  assert.ok(API_URL && SERVICE_ROLE_KEY && ANON_KEY, 'Supabase URL and keys are needed (apps/web/.env.local).')

  const user = await signIn('user@forge2.local')
  const [otherLocation] = await ok(rest('locations', `organization_id=eq.${OTHER_ORG}&select=id&limit=1`), 'other company location')

  // Start from a clean slate for this company's test rows, and keep any real main numbers out of the way.
  const before = await ok(rest('forge_emergency_numbers', `organization_id=eq.${ORG}&select=id,location_id,is_primary`), 'existing numbers')
  const existingPrimary = before.filter(row => row.is_primary)

  for (const row of existingPrimary) await ok(rest('forge_emergency_numbers', 'id=eq.' + row.id, { method: 'PATCH', body: { is_primary: false } }), 'park main number')

  try {
    for (const [phone, label] of [
      ['call me', 'letters'],
      ['12', 'too few digits'],
      ['+1 (555) 0100 ext 1234567', 'extension too long'],
      ['555-0100 x', 'empty extension'],
      ['1'.repeat(21), 'too many digits']
    ]) {
      await fails(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ phone }) }), /phone_check|check constraint/, 'phone: ' + label)
    }

    await fails(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: '   ' }) }), /label_check|check constraint/, 'blank label')
    await fails(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ sort_order: 5000 }) }), /sort_order_check|check constraint/, 'order out of range')
    console.log('ok - phone, label and order are checked')

    const [company] = await ok(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `  F6 DB ${RUN} plant line  `, phone: ' +1 (555) 010-0100 x12 ', is_primary: true }) }), 'company-wide main number')

    assert.equal(company.label, `F6 DB ${RUN} plant line`, 'label trimmed')
    assert.equal(company.phone, '+1 (555) 010-0100 x12', 'phone trimmed')
    await ok(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `F6 DB ${RUN} ext`, phone: '555.0100 ext. 7' }) }), 'extension with "ext."')
    await fails(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `F6 DB ${RUN} second main`, is_primary: true }) }), /one_primary|duplicate key/, 'second company-wide main number')

    const [here] = await ok(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `F6 DB ${RUN} location main`, location_id: LOCATION, is_primary: true }) }), 'location main number beside the company one')

    await fails(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `F6 DB ${RUN} location second`, location_id: LOCATION, is_primary: true }) }), /one_primary|duplicate key/, 'second main number at a location')
    console.log('ok - one main number per place')

    if (otherLocation) {
      await fails(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ location_id: otherLocation.id }) }), /one company/, "another company's location")
    }

    await fails(rest('forge_emergency_numbers', 'id=eq.' + here.id, { method: 'PATCH', body: { organization_id: OTHER_ORG } }), /one company|another company/, 'moving a number to another company')
    console.log('ok - numbers stay in their company')

    const already = (await ok(rest('forge_emergency_numbers', `organization_id=eq.${ORG}&location_id=eq.${LOCATION}&select=id`), 'count')).length

    for (let i = already; i < 20; i++) await ok(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `F6 DB ${RUN} fill ${i}`, location_id: LOCATION, sort_order: i }) }), 'fill ' + i)
    await fails(rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `F6 DB ${RUN} one too many`, location_id: LOCATION }) }), /at most 20/, 'a 21st number at one place')
    console.log('ok - at most 20 numbers per place')

    const read = await rest('forge_emergency_numbers', `organization_id=eq.${ORG}&select=id`, { token: user.access_token })

    assert.ok(read.status >= 400 || (Array.isArray(read.data) && read.data.length === 0), 'readable by a signed-in user')
    const write = await rest('forge_emergency_numbers', '', { method: 'POST', body: number({ label: `F6 DB ${RUN} user` }), token: user.access_token })

    assert.ok(write.status >= 400, 'writable by a signed-in user')
    console.log('ok - signed-in users have no direct access')
  } finally {
    await rest('forge_emergency_numbers', `organization_id=eq.${ORG}&label=like.F6 DB ${RUN}*`, { method: 'DELETE' })
    for (const row of existingPrimary) await rest('forge_emergency_numbers', 'id=eq.' + row.id, { method: 'PATCH', body: { is_primary: true } })
  }

  console.log('\nfield-f6 ops database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
