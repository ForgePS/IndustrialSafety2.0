/**
 * Field slice F7a (working without a connection), database checks. What makes a resent item safe:
 * - receipts: only the server can see or write them; two requests can't claim the same item; a claim can be taken over
 *   only from the holder it names; a receipt names no person; a finished one says when, and its result is bounded;
 * - the records themselves: a form submission, an observation and a photo keep the id the phone chose, so a second one
 *   with the same id is refused even if a receipt were lost.
 *
 * Plain node against PostgREST. Run from apps/web: node tests/field-f7-offline-db.cjs
 * On the Aurora-shaped stack, add MEMBER_JWT_SECRET=<FORGE2_JWT_SECRET> MEMBER_JWT_ROLE=forge2_authenticated.
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const assert = require('assert')

const envPath = path.join(__dirname, '../.env.local')

if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.ANON_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const RECEIPTS = '/rest/v1/forge_field_sync_receipts'

const call = async (pathname, { key, token, method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: key, Authorization: 'Bearer ' + (token || key), 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })

  const text = await response.text()

  return { status: response.status, ok: response.ok, json: text ? JSON.parse(text) : null }
}

const service = (pathname, options = {}) => call(pathname, { ...options, key: SERVICE_ROLE_KEY })

const must = async (pathname, options) => {
  const result = await service(pathname, options)

  if (!result.ok) throw new Error(`${options?.method || 'GET'} ${pathname} failed: ${JSON.stringify(result.json)}`)

  return result.json
}

const signedMemberToken = () => {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: USER, role: process.env.MEMBER_JWT_ROLE || 'authenticated', aud: 'authenticated', iat: now, exp: now + 600 })}`

  return `${body}.${crypto.createHmac('sha256', process.env.MEMBER_JWT_SECRET).update(body).digest('base64url')}`
}

const memberToken = async () => {
  if (process.env.MEMBER_JWT_SECRET) return signedMemberToken()

  const signedIn = await call('/auth/v1/token?grant_type=password', { method: 'POST', key: ANON_KEY, body: { email: 'user@forge2.local', password: 'ForgeDev2!' } })

  if (!signedIn.json?.access_token) throw new Error('Member sign-in failed: ' + JSON.stringify(signedIn.json))

  return signedIn.json.access_token
}

const refused = result => (!result.ok && [401, 403, 404].includes(result.status)) || (result.ok && Array.isArray(result.json) && result.json.length === 0)
const key = name => crypto.createHash('sha256').update(`PW-F7 ${RUN} ${name}`).digest('hex')
const claim = (name, extra = {}) => ({ item_key: key(name), organization_id: ORG, kind: 'form.submit', claim_id: crypto.randomUUID(), ...extra })

let passed = 0
const results = []

const check = async (name, fn) => {
  try {
    await fn()
    passed += 1
    results.push('  ok   ' + name)
  } catch (error) {
    results.push('  FAIL ' + name + '\n       ' + error.message)
  }
}

const main = async () => {
  const names = ['race', 'takeover', 'bounds', 'member', 'state']
  const ids = { observation: crypto.randomUUID(), evidence: crypto.randomUUID() }

  try {
    const member = await memberToken()

    await check('ten requests at once: one claims the item', async () => {
      const claims = await Promise.all(Array.from({ length: 10 }, () => service(RECEIPTS, { method: 'POST', body: claim('race') })))

      assert.strictEqual(claims.filter(result => result.ok).length, 1)
      assert.deepStrictEqual([...new Set(claims.filter(result => !result.ok).map(result => result.json.code))], ['23505'])
    })

    await check('a dead claim is taken over by one request, and its old holder can no longer finish or release it', async () => {
      const [first] = await must(RECEIPTS, { method: 'POST', body: claim('takeover') })
      const where = holder => `${RECEIPTS}?item_key=eq.${first.item_key}&claim_id=eq.${holder}&state=eq.working`
      const takers = await Promise.all(Array.from({ length: 5 }, () => must(where(first.claim_id), { method: 'PATCH', body: { claim_id: crypto.randomUUID() } })))

      assert.strictEqual(takers.filter(rows => rows.length === 1).length, 1)
      assert.deepStrictEqual(await must(where(first.claim_id), { method: 'PATCH', body: { state: 'done', finished_at: new Date().toISOString() } }), [])
      assert.deepStrictEqual(await must(where(first.claim_id), { method: 'DELETE' }), [])
    })

    await check('a receipt is complete, bounded and of a known kind', async () => {
      for (const [bad, why] of [
        [{ state: 'done' }, 'done without a time'],
        [{ finished_at: new Date().toISOString() }, 'a time without being done'],
        [{ kind: 'loto.release' }, 'an online-only kind'],
        [{ item_key: 'short' }, 'a key that is not a hash'],
        [{ result: { text: crypto.randomBytes(40000).toString('hex') } }, 'an unbounded result']
      ]) assert.ok(!(await service(RECEIPTS, { method: 'POST', body: claim('bounds', bad) })).ok, why)
    })

    await check('a receipt has no place for a person', async () => {
      const [row] = await must(`${RECEIPTS}?item_key=eq.${key('race')}`)

      assert.deepStrictEqual(Object.keys(row).sort(), ['claim_id', 'claimed_at', 'finished_at', 'item_key', 'kind', 'organization_id', 'result', 'state'])
    })

    await check('members and anonymous callers can neither read nor write receipts', async () => {
      for (const token of [member, undefined]) {
        const as = (pathname, options) => call(pathname, { ...options, key: ANON_KEY, token })

        assert.ok(refused(await as(`${RECEIPTS}?item_key=eq.${key('race')}`)))
        assert.ok(refused(await as(RECEIPTS, { method: 'POST', body: claim('member') })))
        assert.ok(refused(await as(`${RECEIPTS}?item_key=eq.${key('race')}`, { method: 'DELETE' })))
      }

      assert.strictEqual((await must(`${RECEIPTS}?item_key=in.(${key('race')},${key('member')})`)).length, 1)
    })

    await check('an observation keeps the phone’s id: the same one twice is refused', async () => {
      const row = number => ({ id: ids.observation, organization_id: ORG, observation_number: `PWF7-${RUN}-${number}`, title: `PW-F7 db ${RUN}`, description: 'Test', observation_type: 'UNSAFE', status: 'draft', location_id: LOCATION, created_by: USER })

      await must('/rest/v1/forge_observations', { method: 'POST', body: row(1) })
      assert.strictEqual((await service('/rest/v1/forge_observations', { method: 'POST', body: row(2) })).status, 409)
    })

    await check('a photo keeps the phone’s id: the same one twice is refused', async () => {
      const row = { id: ids.evidence, organization_id: ORG, resource_type: 'observation', resource_id: ids.observation, evidence_type: 'photo', file_name: 'a.png', storage_path: `${ORG}/observation/${ids.observation}/${ids.evidence}`, content_type: 'image/png', size_bytes: 10, uploaded_by: ADMIN }

      await must('/rest/v1/forge_record_evidence', { method: 'POST', body: row })
      assert.strictEqual((await service('/rest/v1/forge_record_evidence', { method: 'POST', body: { ...row, storage_path: row.storage_path + '-2' } })).status, 409)
    })
  } finally {
    await service(`${RECEIPTS}?item_key=in.(${names.map(key).join(',')})`, { method: 'DELETE' })
    await service(`/rest/v1/forge_record_evidence?id=eq.${ids.evidence}`, { method: 'DELETE' })
    await service(`/rest/v1/forge_observations?id=eq.${ids.observation}`, { method: 'DELETE' })
  }

  console.log(results.join('\n'))
  console.log(`\n${passed}/${results.length} passed`)
  if (passed !== results.length) process.exit(1)
}

main().catch(error => {
  console.log(results.join('\n'))
  console.error(error)
  process.exit(1)
})
