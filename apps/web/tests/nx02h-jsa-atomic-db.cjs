/**
 * NX-02H JSA atomic version lifecycle + execution crew/ack/stop-work
 *
 * Runs on the JSA Management workflow: submit goes to site validation, each review stage is a
 * signed decision (forge_jsa_record_review_decision), approval needs every stage, and a pre-job
 * briefing needs a field-authorized JSA plus briefing authorization before work starts.
 * Run: node apps/web/tests/nx02h-jsa-atomic-db.cjs
 */
const fs = require('fs')
const path = require('path')
const { createJsaFlow } = require('./nx02-jsa-flow.cjs')

const envPath = path.join(__dirname, '../.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG_A = '20000000-0000-4000-8000-000000000100'
const USER_A = '20000000-0000-4000-8000-000000000002'
const PERSON_A = '20000000-0000-4000-8000-000000000600'

if (!API_URL || !SERVICE_ROLE_KEY) {
  console.error('Missing Supabase URL or service role key.')
  process.exit(1)
}

async function request(pathname, options = {}) {
  const response = await fetch(API_URL + pathname, {
    ...options,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
      'Content-Type': 'application/json',
      Prefer: options.prefer || 'return=representation',
      ...(options.headers || {})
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
    const error = new Error(
      String((data && (data.message || data.error || data.hint)) || response.status + ' ' + text)
    )
    error.status = response.status
    error.data = data
    throw error
  }
  return data
}

async function rpc(fn, args) {
  return request('/rest/v1/rpc/' + fn, { method: 'POST', body: args })
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const flow = createJsaFlow({
  baseUrl: API_URL,
  serviceKey: SERVICE_ROLE_KEY,
  organizationId: ORG_A,
  actorUserId: USER_A,
  source: 'nx02h_test'
})

const loadJsa = flow.load

async function main() {
  console.log('NX-02H JSA atomic lifecycle checks...')

  const syncSrc = fs.readFileSync(
    path.join(__dirname, '../src/lib/forgeJsaWorkflowSync.ts'),
    'utf8'
  )
  assert(
    syncSrc.includes("rpc('forge_perform_jsa_version_transition'") ||
      syncSrc.includes('rpc("forge_perform_jsa_version_transition"'),
    'forgeJsaWorkflowSync must call forge_perform_jsa_version_transition'
  )
  assert(
    syncSrc.includes('forge_activate_jsa_revision'),
    'forgeJsaWorkflowSync must call forge_activate_jsa_revision'
  )
  assert(!syncSrc.includes('.from(') || syncSrc.includes("rpc('"), 'sync should prefer RPCs')
  assert(/submit:\s*'site_validation'/.test(syncSrc), 'submit must move a JSA to site_validation')
  assert(
    /rule_config[\s\S]{0,80}signature/.test(syncSrc),
    'forgeJsaWorkflowSync must refuse signature transitions (signed review panel only)'
  )

  const actionsSrc = fs.readFileSync(
    path.join(__dirname, '../src/app/(back)/jsas/actions.ts'),
    'utf8'
  )
  assert(
    !/status:\s*cleanText\(values\.status\)\s*\|\|\s*scoped\.existing\.status/.test(actionsSrc),
    'updateJsaAction must not write status from form values'
  )
  assert(actionsSrc.includes('createRiskFromJsa'), 'createRiskFromJsa action required')
  assert(actionsSrc.includes('createAssetLinkFromJsa'), 'createAssetLinkFromJsa action required')
  assert(actionsSrc.includes('createAcknowledgement'), 'ack must use createAcknowledgement')

  // --- Approve empty JSA fails ---
  console.log('  approve empty JSA fails')
  const empty = await flow.createDraft({ title: 'NX-02H empty approve' })
  const legacyApprove = await flow.transition(empty.id, 'approved', 'approve', { comment: 'attempt' })
  assert(legacyApprove?.ok === false, 'Direct approve from draft must fail')
  const submitEmpty = await flow.transition(empty.id, 'site_validation', 'submit')
  assert(submitEmpty?.ok === true, 'Empty JSA can still submit: ' + JSON.stringify(submitEmpty))
  const emptyAfterSubmit = await loadJsa(empty.id)
  assert(emptyAfterSubmit.status === 'site_validation', 'Submit must move the JSA to site_validation, not in_review')
  assert(emptyAfterSubmit.validation_status === 'in_progress', 'Site validation must be in progress after submit')

  const validateEmpty = await flow.decide(empty.id, 'site_validation', 'validated')
  assert(validateEmpty?.ok === false, 'Validating an empty JSA must fail')
  assert(
    String(validateEmpty?.error || '').toLowerCase().includes('step') ||
      String(validateEmpty?.error || '').toLowerCase().includes('hazard'),
    'Empty JSA refusal should mention the step/hazard gate: ' + JSON.stringify(validateEmpty)
  )
  const skipReview = await flow.transition(empty.id, 'supervisor_review', 'complete_validation')
  assert(skipReview?.ok === false, 'Unsigned complete_validation transition must be refused')
  const approveEmpty = await flow.transition(empty.id, 'approved', 'approve', { comment: 'attempt' })
  assert(approveEmpty?.ok === false, 'Approve from site validation must fail')
  const emptyAfter = await loadJsa(empty.id)
  assert(emptyAfter.status === 'site_validation', 'Refused decisions must leave the JSA in site validation')
  const emptyApprovals = await request('/rest/v1/forge_jsa_approvals?jsa_id=eq.' + empty.id + '&select=id')
  assert((emptyApprovals || []).length === 0, 'Refused decisions must not record approvals')

  // --- Review stages are sequential and signed ---
  console.log('  review stages are sequential and signed')
  const staged = await flow.createDraft({ title: 'NX-02H staged review' })
  await flow.seedContent(staged.id)
  await flow.submit(staged.id)
  const earlySupervisor = await flow.decide(staged.id, 'supervisor_review', 'approved')
  assert(earlySupervisor?.ok === false, 'Supervisor approval before site validation must fail')
  const unvalidated = await flow.decide(staged.id, 'site_validation', 'validated')
  assert(unvalidated?.ok === false, 'Validation without validated risk and checklist must fail')
  await flow.completeValidationInputs(staged.id)
  await flow.mustDecide(staged.id, 'site_validation', 'validated')
  let cur = await loadJsa(staged.id)
  assert(cur.status === 'supervisor_review' && cur.validation_status === 'validated', 'Validated JSA must await supervisor review')
  const earlyApprove = await flow.transition(staged.id, 'approved', 'approve', { comment: 'skip' })
  assert(earlyApprove?.ok === false, 'Approval before safety manager review must fail')
  await flow.mustDecide(staged.id, 'supervisor_review', 'approved')
  await flow.mustDecide(staged.id, 'safety_manager_review', 'approved')
  cur = await loadJsa(staged.id)
  assert(cur.status === 'approved', 'Signed safety manager approval must approve')
  assert(cur.authorized_for_field_use === false, 'Approved (not active) JSA is not authorized for field use')
  const signed = await request(
    '/rest/v1/forge_jsa_approvals?jsa_id=eq.' + staged.id + '&select=approval_stage,decision,signature_reference'
  )
  for (const stage of ['site_validation', 'supervisor_review', 'safety_manager_review']) {
    assert(
      (signed || []).some(row => row.approval_stage === stage && row.signature_reference),
      'Signed approval missing for ' + stage
    )
  }

  // --- Review stages move only through signed decisions; direct writes cannot reach field use ---
  console.log('  bare stage transitions and direct status/validation writes refused')
  const unsigned = await flow.createDraft({ title: 'NX-02H unsigned stage' })
  await flow.seedContent(unsigned.id)
  for (const patch of [{ validation_status: 'validated' }, { status: 'suspended' }, { status: 'in_review' }]) {
    let refused = false
    try {
      await request('/rest/v1/forge_jsas?id=eq.' + unsigned.id, { method: 'PATCH', body: patch })
    } catch {
      refused = true
    }
    assert(refused, 'Direct draft write must be refused: ' + JSON.stringify(patch))
  }
  cur = await loadJsa(unsigned.id)
  assert(cur.status === 'draft' && cur.validation_status === 'not_validated', 'Refused writes must leave the draft untouched')

  await flow.submit(unsigned.id)
  const submittedVersion = (await loadJsa(unsigned.id)).row_version
  const repeatSubmit = await flow.transition(unsigned.id, 'site_validation', 'submit')
  assert(repeatSubmit?.ok === false, 'Submitting a JSA already in site validation must be refused, not a no-op')
  assert((await loadJsa(unsigned.id)).row_version === submittedVersion, 'A refused repeat submit must not bump row_version')
  await flow.completeValidationInputs(unsigned.id)
  const bareValidation = await flow.transition(unsigned.id, 'supervisor_review', 'complete_validation')
  assert(bareValidation?.ok === false, 'Bare complete_validation must be refused')
  await flow.mustDecide(unsigned.id, 'site_validation', 'validated')
  const bareSupervisor = await flow.transition(unsigned.id, 'safety_manager_review', 'supervisor_approve')
  assert(bareSupervisor?.ok === false, 'Bare supervisor_approve must be refused: ' + JSON.stringify(bareSupervisor))
  assert(/signed review decision/i.test(String(bareSupervisor?.error || '')), 'Refusal must cite the signed decision')
  const earlyFinal = await flow.decide(unsigned.id, 'safety_manager_review', 'approved')
  assert(earlyFinal?.ok === false, 'Safety manager approval before supervisor review must fail')
  cur = await loadJsa(unsigned.id)
  assert(cur.status === 'supervisor_review', 'Refused stage moves must leave the JSA in supervisor review')
  const forged = await flow.raw('POST', '/rest/v1/forge_jsa_approvals', {
    organization_id: ORG_A,
    jsa_id: unsigned.id,
    review_cycle: cur.review_cycle,
    approval_stage: 'supervisor_review',
    approver_user_id: USER_A,
    decision: 'approved',
    signature_method: 'typed_name',
    signature_name: 'Forged',
    signature_reference: 'sha256:forged',
    signed_at: new Date().toISOString()
  })
  assert(!forged.ok, 'Approval rows outside the signed decision must be refused')

  // --- Happy path approve + activate atomic + only one active ---
  console.log('  activate atomic + only one active')
  const v1 = await flow.createDraft({ title: 'NX-02H activate v1' })
  await flow.seedContent(v1.id)
  cur = await flow.driveToApproved(v1.id)
  const act1 = await flow.activate(v1.id, { rowVersion: cur.row_version })
  assert(act1?.ok === true, 'First activate failed: ' + JSON.stringify(act1))
  cur = await loadJsa(v1.id)
  assert(cur.status === 'active', 'v1 must be active')
  assert(cur.authorized_for_field_use === true, 'Active, validated v1 must be authorized for field use')

  // Approved revisions are immutable.
  let immutable = false
  try {
    await request('/rest/v1/forge_jsas?id=eq.' + v1.id, { method: 'PATCH', body: { title: 'Edited after approval' } })
  } catch {
    immutable = true
  }
  assert(immutable, 'Active revision content must be immutable')

  // Create revision as approved candidate
  const v2 = await flow.createDraft({ title: 'NX-02H activate v2', parentId: v1.id, version: 2 })
  await flow.seedContent(v2.id)
  cur = await flow.driveToApproved(v2.id)
  const act2 = await flow.activate(v2.id, { rowVersion: cur.row_version })
  assert(act2?.ok === true, 'Second activate failed: ' + JSON.stringify(act2))

  const afterV1 = await loadJsa(v1.id)
  const afterV2 = await loadJsa(v2.id)
  assert(afterV1.status === 'superseded', 'Prior active must be superseded')
  assert(afterV1.authorized_for_field_use === false, 'Superseded revision must lose field authorization')
  assert(afterV2.status === 'active', 'New revision must be active')

  const actives = await request(
    '/rest/v1/forge_jsas?organization_id=eq.' +
      ORG_A +
      '&status=eq.active&or=(id.eq.' +
      v1.id +
      ',id.eq.' +
      v2.id +
      ',parent_jsa_id.eq.' +
      v1.id +
      ')&select=id,status'
  )
  assert((actives || []).length === 1 && actives[0].id === v2.id, 'Only one active in lineage')

  // --- fail_after_supersede rolls back ---
  console.log('  fail_after_supersede rolls back')
  const r1 = await flow.createDraft({ title: 'NX-02H rollback root' })
  await flow.seedContent(r1.id)
  await flow.driveToActive(r1.id)

  const r2 = await flow.createDraft({ title: 'NX-02H rollback candidate', parentId: r1.id, version: 2 })
  await flow.seedContent(r2.id)
  cur = await flow.driveToApproved(r2.id)

  const failed = await flow.activate(r2.id, { rowVersion: cur.row_version, failAfterSupersede: true })
  assert(failed?.raised === true, 'fail_after_supersede must raise: ' + JSON.stringify(failed))
  const r1After = await loadJsa(r1.id)
  const r2After = await loadJsa(r2.id)
  assert(r1After.status === 'active', 'Prior active must remain active after rollback')
  assert(r2After.status === 'approved', 'Candidate must remain approved after rollback')

  // --- non-draft content mutation rejected ---
  console.log('  non-draft content mutation rejected')
  let blocked = false
  try {
    await request('/rest/v1/forge_jsa_steps', {
      method: 'POST',
      body: {
        organization_id: ORG_A,
        jsa_id: r1.id,
        step_number: 99,
        title: 'Should fail',
        sort_order: 99,
        created_by: USER_A
      }
    })
  } catch {
    blocked = true
  }
  assert(blocked, 'Non-draft step insert must be rejected')

  // --- execution activate blocked without acks; allowed with acks; stop work ---
  console.log('  execution field-use gate, ack gate, briefing authorization + stop work')
  const r2Execution = await flow.raw('POST', '/rest/v1/forge_jsa_executions', {
    organization_id: ORG_A,
    jsa_id: r2.id,
    execution_number: await rpc('next_forge_jsa_execution_number', { p_organization_id: ORG_A }),
    status: 'planned',
    created_by: USER_A
  })
  assert(!r2Execution.ok, 'Execution against an approved but not active JSA must be refused')
  assert(
    /active, site-validated/i.test(JSON.stringify(r2Execution.data)),
    'Refusal must cite the field-use gate: ' + JSON.stringify(r2Execution.data)
  )

  const execNumber = await rpc('next_forge_jsa_execution_number', { p_organization_id: ORG_A })
  const execRows = await request('/rest/v1/forge_jsa_executions', {
    method: 'POST',
    body: {
      organization_id: ORG_A,
      jsa_id: r1.id,
      execution_number: execNumber,
      status: 'planned',
      created_by: USER_A
    }
  })
  const execution = execRows[0]

  // Resolve a personnel record for ORG_A
  let personnel = await request(
    '/rest/v1/forge_personnel?organization_id=eq.' + ORG_A + '&select=id,auth_user_id&limit=1'
  )
  if (!personnel?.[0]?.id) {
    personnel = [
      {
        id: PERSON_A,
        auth_user_id: USER_A
      }
    ]
    // best-effort; if PERSON_A missing the insert below will fail loudly
  }
  const personId = personnel[0].id
  const personUserId = personnel[0].auth_user_id || USER_A

  await request('/rest/v1/forge_jsa_execution_participants', {
    method: 'POST',
    body: {
      organization_id: ORG_A,
      execution_id: execution.id,
      personnel_id: personId,
      user_id: personUserId,
      role: 'crew',
      requires_acknowledgement: true
    }
  })

  const toBriefing = await rpc('forge_perform_jsa_execution_transition', {
    p_organization_id: ORG_A,
    p_execution_id: execution.id,
    p_expected_status: 'planned',
    p_to_status: 'briefing',
    p_actor_user_id: USER_A,
    p_comment: null,
    p_patch: {},
    p_metadata: {},
    p_idempotency_key: 'exec-brief-' + execution.id,
    p_expected_row_version: 1,
    p_fail_after_domain_update: false
  })
  assert(toBriefing?.ok === true, 'planned→briefing failed')

  const blockedActivate = await rpc('forge_perform_jsa_execution_transition', {
    p_organization_id: ORG_A,
    p_execution_id: execution.id,
    p_expected_status: 'briefing',
    p_to_status: 'active',
    p_actor_user_id: USER_A,
    p_comment: null,
    p_patch: {},
    p_metadata: {},
    p_idempotency_key: 'exec-act-block-' + execution.id,
    p_expected_row_version: toBriefing.row_version,
    p_fail_after_domain_update: false
  })
  assert(blockedActivate?.ok === false, 'Activate without acks must fail')
  assert(
    String(blockedActivate?.error || '')
      .toLowerCase()
      .includes('acknowledge'),
    'Missing ack error expected'
  )

  const acks = await request('/rest/v1/forge_record_acknowledgements', {
    method: 'POST',
    body: {
      organization_id: ORG_A,
      resource_type: 'jsa',
      resource_id: r1.id,
      resource_version: execution.id,
      acknowledgement_type: 'execution_briefing',
      user_id: personUserId,
      signature_method: 'click_confirm'
    }
  })
  await request(
    '/rest/v1/forge_jsa_execution_participants?execution_id=eq.' +
      execution.id +
      '&personnel_id=eq.' +
      personId,
    {
      method: 'PATCH',
      body: {
        acknowledged_at: new Date().toISOString(),
        acknowledgment_id: acks[0].id
      }
    }
  )

  // Acknowledged crew alone is not enough: the briefing must be authorized before work starts.
  let unauthorizedActivate = null
  try {
    unauthorizedActivate = await rpc('forge_perform_jsa_execution_transition', {
      p_organization_id: ORG_A,
      p_execution_id: execution.id,
      p_expected_status: 'briefing',
      p_to_status: 'active',
      p_actor_user_id: USER_A,
      p_comment: null,
      p_patch: {},
      p_metadata: {},
      p_idempotency_key: 'exec-act-unauth-' + execution.id,
      p_expected_row_version: null,
      p_fail_after_domain_update: false
    })
  } catch (error) {
    unauthorizedActivate = { ok: false, error: error.message }
  }
  assert(unauthorizedActivate?.ok === false, 'Activate without briefing authorization must fail')
  assert(
    /authoriz|verification/i.test(String(unauthorizedActivate?.error || '')),
    'Briefing authorization error expected: ' + JSON.stringify(unauthorizedActivate)
  )
  const stillBriefing = (await request('/rest/v1/forge_jsa_executions?id=eq.' + execution.id + '&select=status'))[0]
  assert(stillBriefing.status === 'briefing', 'Refused activation must leave the execution in briefing')

  await flow.authorizeBriefing(execution.id)
  const briefingRow = (
    await request('/rest/v1/forge_jsa_executions?id=eq.' + execution.id + '&select=row_version')
  )[0]

  const allowedActivate = await rpc('forge_perform_jsa_execution_transition', {
    p_organization_id: ORG_A,
    p_execution_id: execution.id,
    p_expected_status: 'briefing',
    p_to_status: 'active',
    p_actor_user_id: USER_A,
    p_comment: null,
    p_patch: {},
    p_metadata: {},
    p_idempotency_key: 'exec-act-ok-' + execution.id,
    p_expected_row_version: briefingRow.row_version,
    p_fail_after_domain_update: false
  })
  assert(allowedActivate?.ok === true, 'Activate with acks must succeed: ' + JSON.stringify(allowedActivate))

  const stopped = await rpc('forge_perform_jsa_execution_transition', {
    p_organization_id: ORG_A,
    p_execution_id: execution.id,
    p_expected_status: 'active',
    p_to_status: 'stopped',
    p_actor_user_id: USER_A,
    p_comment: 'Unsafe condition',
    p_patch: { stop_reason: 'Unsafe condition', stop_requires_revision: true },
    p_metadata: {},
    p_idempotency_key: 'exec-stop-' + execution.id,
    p_expected_row_version: allowedActivate.row_version,
    p_fail_after_domain_update: false
  })
  assert(stopped?.ok === true, 'Stop work failed: ' + JSON.stringify(stopped))

  const execAfter = (
    await request(
      '/rest/v1/forge_jsa_executions?id=eq.' +
        execution.id +
        '&select=status,stop_reason,stopped_at,stop_requires_revision'
    )
  )[0]
  assert(execAfter.status === 'stopped', 'Execution must be stopped')
  assert(execAfter.stop_reason === 'Unsafe condition', 'Stop reason must persist')
  assert(Boolean(execAfter.stopped_at), 'stopped_at must be set')
  assert(execAfter.stop_requires_revision === true, 'stop_requires_revision must be true')

  console.log('NX-02H JSA atomic lifecycle checks passed.')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
