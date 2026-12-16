/**
 * Forms assigned to individual people, database checks (plain node against PostgREST, so they run on the Supabase
 * stack and on the Aurora-shaped stack behind the /rest/v1 gateway alike):
 * - anonymous callers cannot read assignments; members cannot insert, update or delete them;
 * - a member reads only their own assignments (the person linked to their sign-in), never a colleague's;
 * - one open assignment per person and form: a second open one is refused, a new one after completion is allowed;
 * - a completed assignment needs completed_at, a cancelled one cancelled_at;
 * - deleting an assignment leaves its submission, with assignment_id cleared;
 * - employee number lookups over more ids than fit one request work when split into chunks (150 per request).
 *
 * Run from apps/web: node tests/forms-person-assignment-db.cjs
 * On the Aurora-shaped stack (node scripts/portability/aurora-stack.cjs up), with its env (API_URL, SERVICE_ROLE_KEY,
 * ANON_KEY) plus MEMBER_JWT_SECRET=<FORGE2_JWT_SECRET> MEMBER_JWT_ROLE=forge2_authenticated.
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
const RUN = Date.now().toString().slice(-6)
const CHUNK = 150

const call = async (pathname, { key, token, method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: key, Authorization: 'Bearer ' + (token || key), 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  let json = null

  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }

  return { status: response.status, ok: response.ok, json }
}

const service = (pathname, options = {}) => call(pathname, { ...options, key: SERVICE_ROLE_KEY })

const must = async (pathname, options) => {
  const result = await service(pathname, options)

  if (!result.ok) throw new Error(`${options?.method || 'GET'} ${pathname} failed: ${JSON.stringify(result.json)}`)

  return result.json
}

// On the Aurora-shaped stack sign-in is Cognito, with no /auth/v1: pass MEMBER_JWT_SECRET (the PostgREST JWT secret,
// FORGE2_JWT_SECRET there) and MEMBER_JWT_ROLE=forge2_authenticated to sign the member's token here instead.
const signedMemberToken = () => {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: USER, role: process.env.MEMBER_JWT_ROLE || 'authenticated', aud: 'authenticated', iat: now, exp: now + 600 })}`

  return `${body}.${crypto.createHmac('sha256', process.env.MEMBER_JWT_SECRET).update(body).digest('base64url')}`
}

const memberToken = async () => {
  if (process.env.MEMBER_JWT_SECRET) return signedMemberToken()

  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@forge2.local', password: 'ForgeDev2!' })
  })
  const json = await response.json()

  if (!json.access_token) throw new Error('Member sign-in failed: ' + JSON.stringify(json))

  return json.access_token
}

const denied = result => !result.ok && [401, 403].includes(result.status)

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
  const fixture = { people: [] }
  const schema = { fields: [{ id: 'finding', label: 'Finding', type: 'text' }] }

  try {
    const [template] = await must('/rest/v1/forge_form_templates', {
      method: 'POST',
      body: { organization_id: ORG, title: `Assignment db ${RUN}`, status: 'active', schema, current_version: 1, created_by: ADMIN }
    })
    fixture.templateId = template.id

    const [version] = await must('/rest/v1/forge_form_template_versions', {
      method: 'POST',
      body: { organization_id: ORG, template_id: template.id, version: 1, title: template.title, schema, published_by: ADMIN }
    })

    // The member's own person (seeded, linked to user@forge2.local) and a colleague.
    const [own] = await must(`/rest/v1/forge_personnel?organization_id=eq.${ORG}&auth_user_id=eq.${USER}&select=id&limit=1`)
    if (!own) throw new Error('The seeded demo employee linked to user@forge2.local is missing.')
    fixture.ownId = own.id

    const [colleague] = await must('/rest/v1/forge_personnel', {
      method: 'POST',
      body: { organization_id: ORG, first_name: 'Colleague', last_name: `Db${RUN}`, employee_number: `ADB${RUN}`, employment_status: 'active' }
    })
    fixture.people.push(colleague.id)

    const assignment = async personnelId =>
      (await must('/rest/v1/forge_form_assignments', { method: 'POST', body: { organization_id: ORG, template_id: template.id, personnel_id: personnelId, assigned_by: ADMIN } }))[0]

    const mine = await assignment(fixture.ownId)
    const theirs = await assignment(colleague.id)
    const member = await memberToken()
    const asMember = (pathname, options = {}) => call(pathname, { ...options, key: ANON_KEY, token: member })

    await check('anonymous callers cannot read assignments', async () => {
      const result = await call(`/rest/v1/forge_form_assignments?id=eq.${mine.id}&select=id`, { key: ANON_KEY })

      assert.ok(denied(result) || (result.ok && result.json.length === 0), `anon got ${result.status} ${JSON.stringify(result.json)}`)
    })

    await check('a member reads their own assignment but not a colleague\'s', async () => {
      const result = await asMember(`/rest/v1/forge_form_assignments?template_id=eq.${template.id}&select=id,personnel_id`)

      assert.ok(result.ok, `member read failed: ${result.status} ${JSON.stringify(result.json)}`)
      assert.deepStrictEqual(
        result.json.map(row => row.id),
        [mine.id]
      )
    })

    await check('members cannot insert, update or delete assignments', async () => {
      const insert = await asMember('/rest/v1/forge_form_assignments', {
        method: 'POST',
        body: { organization_id: ORG, template_id: template.id, personnel_id: colleague.id }
      })

      assert.ok(denied(insert), `insert answered ${insert.status}`)

      const update = await asMember(`/rest/v1/forge_form_assignments?id=eq.${mine.id}`, { method: 'PATCH', body: { status: 'cancelled', cancelled_at: new Date().toISOString() } })

      assert.ok(denied(update), `update answered ${update.status}`)

      const remove = await asMember(`/rest/v1/forge_form_assignments?id=eq.${theirs.id}`, { method: 'DELETE' })

      assert.ok(denied(remove), `delete answered ${remove.status}`)

      const [still] = await must(`/rest/v1/forge_form_assignments?id=eq.${mine.id}&select=status`)

      assert.strictEqual(still.status, 'open')
    })

    await check('a person owes a form once while it is open', async () => {
      const second = await service('/rest/v1/forge_form_assignments', { method: 'POST', body: { organization_id: ORG, template_id: template.id, personnel_id: fixture.ownId } })

      assert.strictEqual(second.status, 409, `second open assignment answered ${second.status}`)
    })

    await check('completed and cancelled need their timestamps', async () => {
      const completed = await service(`/rest/v1/forge_form_assignments?id=eq.${theirs.id}`, { method: 'PATCH', body: { status: 'completed' } })

      assert.ok(!completed.ok, 'completed without completed_at was accepted')

      const cancelled = await service(`/rest/v1/forge_form_assignments?id=eq.${theirs.id}`, { method: 'PATCH', body: { status: 'cancelled' } })

      assert.ok(!cancelled.ok, 'cancelled without cancelled_at was accepted')

      const status = await service(`/rest/v1/forge_form_assignments?id=eq.${theirs.id}`, { method: 'PATCH', body: { status: 'done' } })

      assert.ok(!status.ok, 'an unknown status was accepted')
    })

    await check('after completion the same form can be assigned again; the submission keeps the link', async () => {
      const [submission] = await must('/rest/v1/forge_form_submissions', {
        method: 'POST',
        body: {
          organization_id: ORG,
          submission_number: `FRM-ADB-${RUN}`,
          template_id: template.id,
          template_version_id: version.id,
          title: template.title,
          status: 'submitted',
          answers: { finding: 'ok' },
          subject_personnel_id: fixture.ownId,
          assignment_id: mine.id,
          created_by: USER,
          submitted_by: USER
        }
      })

      fixture.submissionId = submission.id

      await must(`/rest/v1/forge_form_assignments?id=eq.${mine.id}`, {
        method: 'PATCH',
        body: { status: 'completed', completed_at: new Date().toISOString(), completed_submission_id: submission.id }
      })

      const again = await assignment(fixture.ownId)

      assert.strictEqual(again.status, 'open')

      // Deleting the old assignment keeps the submission and clears its link.
      await must(`/rest/v1/forge_form_assignments?id=eq.${mine.id}`, { method: 'DELETE' })

      const [kept] = await must(`/rest/v1/forge_form_submissions?id=eq.${submission.id}&select=id,assignment_id`)

      assert.strictEqual(kept.assignment_id, null)
    })

    await check('employee number lookups for a company-sized list work in chunks of 150', async () => {
      // 320 people, as a large paste would bring: one request per 150 keys (3 requests).
      const rows = Array.from({ length: 320 }, (_, index) => ({
        organization_id: ORG,
        first_name: 'Bulk',
        last_name: `Db${RUN}-${index}`,
        employee_number: `B${RUN}${String(index).padStart(4, '0')}`,
        employment_status: 'active'
      }))
      const inserted = await must('/rest/v1/forge_personnel', { method: 'POST', body: rows })

      fixture.people.push(...inserted.map(row => row.id))

      const keys = rows.map(row => row.employee_number.toLowerCase())
      let found = 0

      for (let index = 0; index < keys.length; index += CHUNK) {
        const slice = keys.slice(index, index + CHUNK)
        const result = await must(`/rest/v1/forge_personnel?organization_id=eq.${ORG}&employee_number_key=in.(${slice.join(',')})&archived_at=is.null&select=id&order=id`)

        found += result.length
      }

      assert.strictEqual(found, 320)
    })
  } finally {
    if (fixture.templateId) {
      await service(`/rest/v1/forge_form_assignments?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await service(`/rest/v1/forge_form_submissions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await service(`/rest/v1/forge_form_template_versions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await service(`/rest/v1/forge_form_templates?id=eq.${fixture.templateId}`, { method: 'DELETE' })
    }

    for (let index = 0; index < fixture.people.length; index += CHUNK) {
      await service(`/rest/v1/forge_personnel?id=in.(${fixture.people.slice(index, index + CHUNK).join(',')})`, { method: 'DELETE' })
    }
  }

  console.log(results.join('\n'))
  console.log(`\n${passed} of ${results.length} checks passed.`)

  if (passed !== results.length) process.exit(1)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
