/**
 * Field slice F5 (forms and training in the Field app), database checks. F5 adds no tables: its screens read and write
 * through the full site's server code. These checks pin the contract that code relies on, so the Field app stays as
 * safe as the full site and its saves can later be queued (F7):
 * - anonymous callers and members get nothing from form submissions directly, and can't write them;
 * - a submission's id is its primary key, so a resent new submission (same id, chosen on the phone) can't be stored twice;
 * - members can't record training progress, attempts or completions, or change their own assignments, directly;
 * - the employee role and the standard-user template can use the Field app, fill forms and take their training.
 *
 * Plain node against PostgREST. Run from apps/web: node tests/field-f5-forms-training-db.cjs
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
const RUN = Date.now().toString().slice(-6)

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

/** A read that returns nothing: refused outright, or allowed with no rows. */
const nothingRead = result => (!result.ok && [401, 403].includes(result.status)) || (result.ok && Array.isArray(result.json) && result.json.length === 0)

/** A write that changed nothing: refused, or an update that matched no row. */
const nothingWritten = result => (!result.ok && [401, 403, 404].includes(result.status)) || (result.ok && Array.isArray(result.json) && result.json.length === 0)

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
  const fixture = {}
  const schema = { fields: [{ id: 'finding', label: 'Finding', type: 'text', required: true }] }

  try {
    const [template] = await must('/rest/v1/forge_form_templates', {
      method: 'POST',
      body: { organization_id: ORG, title: `PW-F5 db ${RUN}`, status: 'active', schema, current_version: 1, created_by: ADMIN }
    })
    fixture.templateId = template.id

    const [version] = await must('/rest/v1/forge_form_template_versions', {
      method: 'POST',
      body: { organization_id: ORG, template_id: template.id, version: 1, title: template.title, schema, published_by: ADMIN }
    })

    const submissionId = crypto.randomUUID()
    const submissionRow = number => ({
      id: submissionId,
      organization_id: ORG,
      submission_number: number,
      template_id: template.id,
      template_version_id: version.id,
      title: template.title,
      status: 'draft',
      answers: { finding: 'Guard missing' },
      created_by: USER,
      updated_by: USER
    })

    const [submission] = await must('/rest/v1/forge_form_submissions', { method: 'POST', body: submissionRow(`PW-F5-${RUN}-1`) })

    const [own] = await must(`/rest/v1/forge_personnel?organization_id=eq.${ORG}&auth_user_id=eq.${USER}&select=id&limit=1`)
    if (!own) throw new Error('The seeded demo employee linked to user@forge2.local is missing.')

    const [course] = await must('/rest/v1/forge_training_courses', {
      method: 'POST',
      body: { organization_id: ORG, title: `PW-F5 db course ${RUN}`, created_by: ADMIN, updated_by: ADMIN }
    })
    fixture.courseId = course.id

    const [assignment] = await must('/rest/v1/forge_training_assignments', {
      method: 'POST',
      body: { organization_id: ORG, course_id: course.id, personnel_id: own.id, status: 'assigned', assigned_by: ADMIN }
    })

    const member = await memberToken()
    const asMember = (pathname, options = {}) => call(pathname, { ...options, key: ANON_KEY, token: member })
    const asAnon = (pathname, options = {}) => call(pathname, { ...options, key: ANON_KEY })

    await check('anonymous callers read no form submissions', async () => {
      const result = await asAnon(`/rest/v1/forge_form_submissions?id=eq.${submission.id}&select=id`)

      assert.ok(nothingRead(result), `got ${result.status} ${JSON.stringify(result.json)}`)
    })

    await check('a member reads no form submissions directly, not even their own draft', async () => {
      const result = await asMember(`/rest/v1/forge_form_submissions?id=eq.${submission.id}&select=id,answers`)

      assert.ok(nothingRead(result), `got ${result.status} ${JSON.stringify(result.json)}`)
    })

    await check('a member cannot create a submission directly', async () => {
      const result = await asMember('/rest/v1/forge_form_submissions', { method: 'POST', body: { ...submissionRow(`PW-F5-${RUN}-m`), id: crypto.randomUUID() } })

      assert.ok([401, 403].includes(result.status), `expected 401/403, got ${result.status} ${JSON.stringify(result.json)}`)
    })

    await check('a member cannot change their own draft directly', async () => {
      const result = await asMember(`/rest/v1/forge_form_submissions?id=eq.${submission.id}`, { method: 'PATCH', body: { status: 'submitted' } })
      const [stored] = await must(`/rest/v1/forge_form_submissions?id=eq.${submission.id}&select=status`)

      assert.ok(nothingWritten(result), `got ${result.status} ${JSON.stringify(result.json)}`)
      assert.strictEqual(stored.status, 'draft')
    })

    await check('a resent new submission (same id) cannot be stored twice', async () => {
      const result = await service('/rest/v1/forge_form_submissions', { method: 'POST', body: submissionRow(`PW-F5-${RUN}-2`) })
      const rows = await must(`/rest/v1/forge_form_submissions?id=eq.${submissionId}&select=submission_number`)

      assert.strictEqual(result.status, 409, `expected a conflict, got ${result.status}`)
      assert.deepStrictEqual(rows, [{ submission_number: `PW-F5-${RUN}-1` }])
    })

    await check('anonymous callers read no form templates', async () => {
      const result = await asAnon(`/rest/v1/forge_form_templates?id=eq.${template.id}&select=id`)

      assert.ok(nothingRead(result), `got ${result.status} ${JSON.stringify(result.json)}`)
    })

    await check('a published form version cannot be changed', async () => {
      const result = await service(`/rest/v1/forge_form_template_versions?id=eq.${version.id}`, { method: 'PATCH', body: { title: 'Changed' } })

      assert.ok(!result.ok, 'the version was changed')
    })

    await check('a member cannot mark their own training complete directly', async () => {
      const result = await asMember(`/rest/v1/forge_training_assignments?id=eq.${assignment.id}`, { method: 'PATCH', body: { status: 'completed' } })
      const [stored] = await must(`/rest/v1/forge_training_assignments?id=eq.${assignment.id}&select=status`)

      assert.ok(nothingWritten(result), `got ${result.status} ${JSON.stringify(result.json)}`)
      assert.strictEqual(stored.status, 'assigned')
    })

    await check('a member cannot record training progress, quiz attempts or completions directly', async () => {
      const writes = [
        ['forge_training_progress', { organization_id: ORG, assignment_id: assignment.id, version_id: crypto.randomUUID() }],
        ['forge_training_attempts', { organization_id: ORG, assignment_id: assignment.id, personnel_id: own.id, course_id: course.id, attempt_number: 1, channel: 'online' }],
        ['forge_training_completions', { organization_id: ORG, personnel_id: own.id, course_id: course.id, completed_at: new Date().toISOString(), result: 'passed' }]
      ]

      for (const [table, body] of writes) {
        const result = await asMember(`/rest/v1/${table}`, { method: 'POST', body })

        // Refused for who is asking (no grant, or row security), not for a bad row.
        assert.ok([401, 403].includes(result.status), `${table}: expected 401/403, got ${result.status} ${JSON.stringify(result.json)}`)
      }

      const completions = await must(`/rest/v1/forge_training_completions?course_id=eq.${course.id}&select=id`)

      assert.deepStrictEqual(completions, [])
    })

    await check('the employee role and the standard-user template can use the Field app, fill forms and take training', async () => {
      const keys = ['field.access', 'forms.submit', 'forms.view', 'my_training.view']
      const [role] = await must(`/rest/v1/forge_tenant_roles?organization_id=eq.${ORG}&role_key=eq.employee&select=id`)
      const [standard] = await must('/rest/v1/forge_role_templates?template_key=eq.standard-user&select=id')
      const permissions = await must(`/rest/v1/forge_permission_registry?permission_key=in.(${keys.join(',')})&select=id,permission_key`)
      const keyOf = Object.fromEntries(permissions.map(row => [row.id, row.permission_key]))
      const granted = async (table, column, id) =>
        new Set((await must(`/rest/v1/${table}?${column}=eq.${id}&allowed=is.true&permission_id=in.(${permissions.map(row => row.id).join(',')})&select=permission_id`)).map(row => keyOf[row.permission_id]))

      assert.strictEqual(permissions.length, keys.length, 'a permission is missing from the registry')

      const roleKeys = await granted('forge_tenant_role_permissions', 'role_id', role.id)
      const templateKeys = await granted('forge_role_template_permissions', 'template_id', standard.id)

      for (const key of keys) {
        assert.ok(roleKeys.has(key), `employee role lacks ${key}`)
        assert.ok(templateKeys.has(key), `standard-user template lacks ${key}`)
      }
    })
  } finally {
    if (fixture.templateId) {
      await service(`/rest/v1/forge_form_submissions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await service(`/rest/v1/forge_form_template_versions?template_id=eq.${fixture.templateId}`, { method: 'DELETE' })
      await service(`/rest/v1/forge_form_templates?id=eq.${fixture.templateId}`, { method: 'DELETE' })
    }

    if (fixture.courseId) {
      for (const table of ['forge_training_attempts', 'forge_training_progress', 'forge_training_completions', 'forge_training_assignments']) {
        await service(`/rest/v1/${table}?course_id=eq.${fixture.courseId}`, { method: 'DELETE' }).catch(() => {})
      }

      await service(`/rest/v1/forge_training_courses?id=eq.${fixture.courseId}`, { method: 'DELETE' })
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
