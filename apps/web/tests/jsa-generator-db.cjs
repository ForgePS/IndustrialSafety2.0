/**
 * JSA Generator: database contract checks for forge_generate_jsa_draft and forge_jsa_generations.
 * Run: node apps/web/tests/jsa-generator-db.cjs
 */
const fs = require('fs')
const path = require('path')

const envPath = path.join(__dirname, '../.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const OTHER_ADMIN = '40000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-7)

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
  if (!response.ok) {
    const error = new Error(String((data && data.message) || response.status))
    error.code = data && data.code
    throw error
  }
  return data
}

const rpc = (fn, args, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body: args })
const get = pathname => request('/rest/v1/' + pathname)
const remove = (table, filter) => request(`/rest/v1/${table}?${filter}`, { method: 'DELETE' })

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message)
  console.log('  ok - ' + message)
}

async function expectFailure(promise, message, { code, pattern } = {}) {
  try {
    await promise
  } catch (error) {
    if (code && error.code !== code) throw new Error(`FAIL: ${message} (expected ${code}, got ${error.code}: ${error.message})`)
    if (pattern && !pattern.test(error.message)) throw new Error(`FAIL: ${message} (unexpected message: ${error.message})`)
    console.log('  ok - ' + message)
    return error
  }
  throw new Error('FAIL: ' + message + ' (unexpectedly succeeded)')
}

async function signIn(email) {
  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!' })
  })
  const body = await response.json()
  if (!body.access_token) throw new Error('Could not sign in as ' + email)
  return body.access_token
}

const hazard = (description, likelihood, severity, controls, extra = {}) => ({
  description,
  category_key: 'physical',
  likelihood_key: likelihood,
  severity_key: severity,
  controls,
  ...extra
})

const payload = (matrixId, overrides = {}) => ({
  title: 'Generator contract ' + RUN,
  task_name: 'Confined space entry',
  job_title: 'Entrant',
  risk_matrix_id: matrixId,
  source: { kind: 'library', template_key: 'confined-space-entry', template_version: 1, ai_suggestions_accepted: 2 },
  steps: [
    {
      title: 'Test the atmosphere',
      hazards: [
        hazard('Oxygen deficiency', 'likely', 'catastrophic', [
          { control_type: 'engineering', title: 'Forced-air ventilation' },
          { control_type: 'administrative', title: 'Test O2, LEL, toxics' }
        ], { residual_likelihood_key: 'unlikely', residual_severity_key: 'major', risk_score: 1, risk_band_key: 'low' })
      ]
    },
    {
      title: 'Enter the space',
      hazards: [hazard('Engulfment', 'possible', 'catastrophic', [{ control_type: 'elimination', title: 'Do not enter while material is bridged' }])]
    }
  ],
  ppe: [{ label: 'Full-body harness', required: true }, { label: 'Hard hat' }],
  ...overrides
})

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Supabase env is missing (.env.local).')
  const createdJsas = []
  const createdMatrices = []

  try {
    console.log('Setup')
    const [matrix] = await get(`forge_risk_matrices?organization_id=is.null&matrix_key=eq.forge.core.5x5&is_active=eq.true&select=id,version`)
    assert(matrix && matrix.id, 'the core 5x5 matrix exists')
    const [cell] = await get(
      `forge_risk_matrix_cells?risk_matrix_id=eq.${matrix.id}&select=score,forge_risk_likelihood_levels!inner(level_key),forge_risk_severity_levels!inner(level_key),forge_risk_bands(band_key)` +
        `&forge_risk_likelihood_levels.level_key=eq.likely&forge_risk_severity_levels.level_key=eq.catastrophic`
    )
    assert(cell && cell.score > 0, 'matrix cell for likely x catastrophic is readable')

    console.log('Happy path')
    const first = await rpc('forge_generate_jsa_draft', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_payload: payload(matrix.id), p_idempotency_key: 'gen-' + RUN })
    assert(first.ok === true && first.jsa_id, 'generates a draft JSA')
    createdJsas.push(first.jsa_id)
    assert(first.step_count === 2 && first.hazard_count === 2 && first.control_count === 3 && first.ppe_count === 2, 'returns counts')

    const [jsa] = await get(`forge_jsas?id=eq.${first.jsa_id}&select=*`)
    assert(jsa.status === 'draft' && jsa.version === 1 && jsa.is_template === false, 'JSA is a version 1 operational draft')
    assert(jsa.organization_id === ORG && jsa.risk_matrix_id === matrix.id, 'JSA is bound to the tenant and matrix')
    assert(jsa.jsa_number === first.jsa_number, 'JSA number allocated from the tenant sequence')

    const steps = await get(`forge_jsa_steps?jsa_id=eq.${first.jsa_id}&select=*&order=step_number`)
    assert(steps.map(step => step.step_number).join() === '1,2', 'steps are numbered in order')
    const hazards = await get(`forge_jsa_hazards?jsa_id=eq.${first.jsa_id}&select=*&order=sort_order`)
    const oxygen = hazards.find(row => row.hazard_description === 'Oxygen deficiency')
    assert(oxygen.risk_score === cell.score && oxygen.risk_band_key === cell.forge_risk_bands.band_key, 'risk score comes from the matrix, not the client')
    assert(oxygen.residual_score > 0 && oxygen.residual_band_key, 'residual risk is scored')
    const engulf = hazards.find(row => row.hazard_description === 'Engulfment')
    assert(engulf.residual_score === null && engulf.residual_band_key === null, 'residual stays empty when not rated')
    const controls = await get(`forge_jsa_controls?jsa_id=eq.${first.jsa_id}&select=*`)
    assert(controls.length === 3 && controls.every(row => row.organization_id === ORG), 'controls saved under the tenant')
    const ppe = await get(`forge_jsa_ppe_items?jsa_id=eq.${first.jsa_id}&select=*&order=sort_order`)
    assert(ppe.map(row => row.label).join('|') === 'Full-body harness|Hard hat' && ppe.every(row => row.required), 'PPE saved in order, required by default')

    const [generation] = await get(`forge_jsa_generations?jsa_id=eq.${first.jsa_id}&select=*`)
    assert(generation.source_kind === 'library' && generation.library_template_key === 'confined-space-entry' && generation.library_template_version === 1, 'provenance records the library template and version')
    assert(generation.ai_suggestions_accepted === 2 && generation.created_by === ADMIN, 'provenance records accepted AI items and the actor')
    const activity = await get(`forge_jsa_activity?jsa_id=eq.${first.jsa_id}&activity_type=eq.generated&select=id`)
    assert(activity.length === 1, 'a generated activity row is written')
    const audit = await get(`forge_creator_audit_log?entity_id=eq.${first.jsa_id}&action=eq.jsa_jha.generated&select=id`)
    assert(audit.length === 1, 'an audit row is written')

    console.log('Idempotency')
    const replay = await rpc('forge_generate_jsa_draft', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_payload: payload(matrix.id), p_idempotency_key: 'gen-' + RUN })
    assert(replay.ok && replay.replayed && replay.jsa_id === first.jsa_id, 'the same key returns the same draft')
    const sameTitle = await get(`forge_jsas?organization_id=eq.${ORG}&title=eq.${encodeURIComponent('Generator contract ' + RUN)}&select=id`)
    assert(sameTitle.length === 1, 'no duplicate JSA on replay')

    console.log('Validation and atomicity')
    const badTitle = 'Generator rollback ' + RUN
    await expectFailure(
      rpc('forge_generate_jsa_draft', {
        p_organization_id: ORG,
        p_actor_user_id: ADMIN,
        p_payload: payload(matrix.id, {
          title: badTitle,
          steps: [payload(matrix.id).steps[0], { title: 'Bad', hazards: [hazard('x', 'likely', 'major', [{ control_type: 'prayer', title: 'nope' }])] }]
        })
      }),
      'an unknown control type fails the whole request',
      { pattern: /unknown control type/ }
    )
    assert((await get(`forge_jsas?organization_id=eq.${ORG}&title=eq.${encodeURIComponent(badTitle)}&select=id`)).length === 0, 'nothing is left behind after a failure')

    await expectFailure(
      rpc('forge_generate_jsa_draft', {
        p_organization_id: ORG,
        p_actor_user_id: ADMIN,
        p_payload: payload(matrix.id, { steps: [{ title: 'S', hazards: [hazard('x', 'often', 'major', [{ control_type: 'other', title: 'c' }])] }] })
      }),
      'a likelihood that is not on the matrix is refused',
      { pattern: /likelihood and severity/ }
    )
    await expectFailure(
      rpc('forge_generate_jsa_draft', {
        p_organization_id: ORG,
        p_actor_user_id: ADMIN,
        p_payload: payload(matrix.id, { steps: [{ title: 'S', hazards: [hazard('x', 'likely', 'major', [], { residual_likelihood_key: 'rare' })] }] })
      }),
      'a half-rated residual risk is refused',
      { pattern: /residual risk/ }
    )

    const refused = async (overrides, message, pattern, args = {}) => {
      const result = await rpc('forge_generate_jsa_draft', {
        p_organization_id: ORG,
        p_actor_user_id: ADMIN,
        p_payload: payload(matrix.id, overrides),
        ...args
      })
      if (result.ok !== false || !pattern.test(result.error)) throw new Error('FAIL: ' + message + ' (' + JSON.stringify(result) + ')')
      console.log('  ok - ' + message)
    }
    await refused({ steps: [] }, 'zero steps are refused', /1 to 40 steps/)
    await refused({ steps: Array.from({ length: 41 }, (_, i) => ({ title: 'S' + i, hazards: [] })) }, 'more than 40 steps are refused', /1 to 40 steps/)
    await refused({ title: '   ' }, 'a blank title is refused', /title/)
    await refused({ source: { kind: 'library' } }, 'a library source needs its key and version', /template key/)
    await refused({ source: { kind: 'magic' } }, 'unknown sources are refused', /Unknown generator source/)

    console.log('Tenant isolation')
    const [otherLocation] = await get(`locations?organization_id=eq.${OTHER_ORG}&select=id&limit=1`)
    if (otherLocation) await refused({ location_id: otherLocation.id }, "another tenant's location is refused", /location is invalid/)
    const [otherMatrixRow] = await request('/rest/v1/forge_risk_matrices', {
      method: 'POST',
      body: { organization_id: OTHER_ORG, matrix_key: 'test.generator.' + RUN, name: 'Other tenant matrix', version: 1, is_core: false, is_default: false, is_active: true }
    })
    createdMatrices.push(otherMatrixRow.id)
    await refused({ risk_matrix_id: otherMatrixRow.id }, "another tenant's risk matrix is refused", /risk matrix/)
    const [otherTemplate] = await get(`forge_jsas?organization_id=eq.${OTHER_ORG}&is_template=eq.true&select=id&limit=1`)
    await refused(
      { source: { kind: 'tenant_template', source_jsa_id: otherTemplate ? otherTemplate.id : first.jsa_id } },
      "another tenant's (or a non-template) JSA cannot be the source template",
      /template not found/
    )
    const notMember = await rpc('forge_generate_jsa_draft', { p_organization_id: ORG, p_actor_user_id: OTHER_ADMIN, p_payload: payload(matrix.id) })
    assert(notMember.ok === false && /not an active member/.test(notMember.error), 'an actor from another tenant is refused')

    console.log('Grants and RLS')
    const memberToken = await signIn('user@forge2.local')
    await expectFailure(
      rpc('forge_generate_jsa_draft', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_payload: payload(matrix.id) }, { token: memberToken }),
      'signed-in members cannot call the generator function directly'
    )
    const anonResponse = await fetch(API_URL + '/rest/v1/rpc/forge_generate_jsa_draft', {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_organization_id: ORG, p_actor_user_id: ADMIN, p_payload: payload(matrix.id) })
    })
    assert(!anonResponse.ok, 'anonymous callers cannot call the generator function')

    const visible = await request(`/rest/v1/forge_jsa_generations?jsa_id=eq.${first.jsa_id}&select=id`, { token: memberToken })
    assert(visible.length === 1, 'members can read their own tenant generation provenance')
    await expectFailure(
      request('/rest/v1/forge_jsa_generations', {
        token: memberToken,
        method: 'POST',
        body: { organization_id: ORG, jsa_id: first.jsa_id, source_kind: 'blank' }
      }),
      'members cannot write provenance rows'
    )
    const otherToken = await signIn('northstar.user@forge2.local')
    const hidden = await request(`/rest/v1/forge_jsa_generations?jsa_id=eq.${first.jsa_id}&select=id`, { token: otherToken })
    assert(hidden.length === 0, "another tenant's member cannot see this tenant's provenance")

    console.log('AI capability')
    const [capability] = await get(`forge_ai_capabilities?capability_key=eq.suggest_jsa_hazards&select=*`)
    assert(capability && capability.required_permission_key === 'jsa_jha.create', 'suggest_jsa_hazards requires JSA create permission')
    assert(capability.capability_type === 'draft' && capability.requires_approval === false && capability.sensitive === false, 'suggestions are draft-only and not sensitive')

    console.log('All JSA Generator DB checks passed.')
  } finally {
    for (const id of createdJsas) await remove('forge_jsas', `id=eq.${id}`).catch(() => {})
    for (const id of createdMatrices) await remove('forge_risk_matrices', `id=eq.${id}`).catch(() => {})
  }
}

main().catch(error => {
  console.error(error.message)
  process.exit(1)
})
