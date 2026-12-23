/**
 * Shared JSA lifecycle fixtures for the NX-02 REST-based DB suites (service role).
 *
 * Since the JSA Management module (migration 20270201100000_jsa_management_module.sql) a JSA can
 * only reach field use through the gated workflow:
 *   draft → site_validation (submit) → supervisor_review → safety_manager_review → approved → active
 * Each review stage is a signed decision via forge_jsa_record_review_decision, and executions
 * (pre-job briefings) can only be created against a JSA with authorized_for_field_use = true.
 *
 * These helpers drive a JSA through that workflow over REST, the same way
 * tests/jsa-management-db.cjs does in SQL (pg_temp.drive_to_active). They never set
 * forge.jsa_lifecycle_bypass and never PATCH status directly.
 */

const SIGNATURE = {
  p_signature_method: 'typed_name',
  p_signature_name: 'NX-02 Test Signer',
  p_signature_data: null,
  p_signature_reference: 'sha256:nx02-test'
}

const REVIEW_STAGES = ['site_validation', 'supervisor_review', 'safety_manager_review']

// Statuses where the revision is still open (a new revision is refused until it closes).
const OPEN_STATUSES = ['draft', 'site_validation', 'supervisor_review', 'safety_manager_review', 'changes_requested']

function createJsaFlow({ baseUrl, serviceKey, organizationId, actorUserId, source = 'nx02_test' }) {
  if (!baseUrl || !serviceKey) throw new Error('nx02-jsa-flow: baseUrl and serviceKey are required')

  const raw = async (method, pathname, body, prefer = 'return=representation') => {
    const res = await fetch(baseUrl + pathname, {
      method,
      headers: {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        'Content-Type': 'application/json',
        Prefer: prefer
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    return { ok: res.ok, status: res.status, data }
  }

  const call = async (method, pathname, body) => {
    const res = await raw(method, pathname, body)
    if (!res.ok) {
      throw new Error(method + ' ' + pathname + ' failed ' + res.status + ': ' + JSON.stringify(res.data))
    }
    return res.data
  }

  const first = data => (Array.isArray(data) ? data[0] : data)
  const rpc = (fn, args) => call('POST', '/rest/v1/rpc/' + fn, args)

  // An RPC whose refusal the caller asserts on: a gate may answer { ok: false } or raise (HTTP
  // error). Both are normalized to { ok: false, error }.
  const attemptRpc = async (fn, args) => {
    const res = await raw('POST', '/rest/v1/rpc/' + fn, args)
    if (!res.ok) {
      return { ok: false, raised: true, status: res.status, error: String(res.data?.message || JSON.stringify(res.data)) }
    }
    return res.data
  }

  const load = async id =>
    first(
      await call(
        'GET',
        '/rest/v1/forge_jsas?id=eq.' +
          id +
          '&select=id,status,validation_status,authorized_for_field_use,row_version,review_cycle,version,parent_jsa_id,active_version_id,risk_matrix_id,risk_matrix_version'
      )
    )

  const coreMatrix = async () =>
    first(
      await call(
        'GET',
        '/rest/v1/forge_risk_matrices?organization_id=is.null&matrix_key=eq.forge.core.5x5&is_active=eq.true&select=id,version&order=version.desc&limit=1'
      )
    )

  /** A draft with the header content the approval gate requires (risk matrix, emergency, stop-work). */
  async function createDraft({ title, locationId = null, parentId = null, version = 1, extra = {} } = {}) {
    const matrix = await coreMatrix()
    if (!matrix?.id) throw new Error('Core risk matrix forge.core.5x5 is required')
    const number = await rpc('next_forge_jsa_number', { p_organization_id: organizationId })
    const row = first(
      await call('POST', '/rest/v1/forge_jsas', {
        organization_id: organizationId,
        jsa_number: number,
        title: title || 'NX-02 JSA fixture',
        description: 'NX-02 JSA lifecycle fixture',
        status: 'draft',
        version,
        parent_jsa_id: parentId,
        location_id: locationId,
        risk_matrix_id: matrix.id,
        risk_matrix_version: matrix.version,
        emergency_procedures: '- Stop work and call the emergency coordinator',
        stop_work_criteria: '- Guarding missing or energy not isolated',
        created_by: actorUserId,
        updated_by: actorUserId,
        ...extra
      })
    )
    if (!row?.id) throw new Error('JSA draft create failed')
    return row
  }

  /** One step, one hazard with initial and residual ratings (residual Low), one control. */
  async function seedContent(jsaId, { stepTitle = 'Step 1', hazard = 'Slip hazard' } = {}) {
    const step = first(
      await call('POST', '/rest/v1/forge_jsa_steps', {
        organization_id: organizationId,
        jsa_id: jsaId,
        step_number: 1,
        title: stepTitle,
        sort_order: 10,
        created_by: actorUserId
      })
    )
    const hazardRow = first(
      await call('POST', '/rest/v1/forge_jsa_hazards', {
        organization_id: organizationId,
        jsa_id: jsaId,
        step_id: step.id,
        hazard_description: hazard,
        likelihood_key: 'likely',
        severity_key: 'major',
        residual_likelihood_key: 'unlikely',
        residual_severity_key: 'minor',
        sort_order: 10,
        created_by: actorUserId
      })
    )
    const control = first(
      await call('POST', '/rest/v1/forge_jsa_controls', {
        organization_id: organizationId,
        jsa_id: jsaId,
        hazard_id: hazardRow.id,
        control_type: 'administrative',
        title: 'Housekeeping',
        sort_order: 10,
        created_by: actorUserId
      })
    )
    return { step, hazard: hazardRow, control }
  }

  /**
   * Draft content the approval gate requires but the legacy detail-page forms do not capture:
   * emergency procedures, stop-work criteria and a provisional residual rating per hazard. Only
   * fills what is missing, and only while the revision is still editable (draft).
   */
  async function prepareDraftForReview(jsaId) {
    const jsa = first(
      await call('GET', '/rest/v1/forge_jsas?id=eq.' + jsaId + '&select=status,emergency_procedures,stop_work_criteria')
    )
    if (jsa?.status !== 'draft') throw new Error('prepareDraftForReview expects a draft, got ' + jsa?.status)
    const header = {}
    if (!String(jsa.emergency_procedures || '').trim()) header.emergency_procedures = '- Stop work and call the emergency coordinator'
    if (!String(jsa.stop_work_criteria || '').trim()) header.stop_work_criteria = '- Energy not isolated or guarding missing'
    if (Object.keys(header).length) {
      await call('PATCH', '/rest/v1/forge_jsas?id=eq.' + jsaId + '&organization_id=eq.' + organizationId, header)
    }
    const hazards = await call('GET', '/rest/v1/forge_jsa_hazards?jsa_id=eq.' + jsaId + '&select=id,residual_score')
    for (const hazard of hazards || []) {
      if (hazard.residual_score == null) {
        await call('PATCH', '/rest/v1/forge_jsa_hazards?id=eq.' + hazard.id, {
          residual_likelihood_key: 'unlikely',
          residual_severity_key: 'minor'
        })
      }
    }
  }

  /** forge_perform_jsa_version_transition from the JSA's current status (refusals normalized). */
  async function transition(jsaId, toStatus, transitionKey, { comment = null } = {}) {
    const current = await load(jsaId)
    return attemptRpc('forge_perform_jsa_version_transition', {
      p_organization_id: organizationId,
      p_jsa_id: jsaId,
      p_expected_status: current.status,
      p_to_status: toStatus,
      p_transition_key: transitionKey,
      p_actor_user_id: actorUserId,
      p_comment: comment,
      p_jsa_patch: {},
      p_metadata: { source },
      p_idempotency_key: 'nx02-' + transitionKey + '-' + jsaId + '-' + current.row_version,
      p_expected_row_version: current.row_version,
      p_fail_after_domain_update: false
    })
  }

  async function submit(jsaId) {
    const result = await transition(jsaId, 'site_validation', 'submit')
    if (result?.ok !== true) throw new Error('submit to site validation failed: ' + JSON.stringify(result))
    return result
  }

  /** Site validation inputs: every checklist item complete, validated risk = residual, controls verified. */
  async function completeValidationInputs(jsaId) {
    const keys = await rpc('forge_jsa_validation_checklist_keys', {})
    const checklist = Object.fromEntries((keys || []).map(key => [key, { status: 'complete', notes: 'Checked on site (NX-02 test)' }]))
    await call('PATCH', '/rest/v1/forge_jsas?id=eq.' + jsaId + '&organization_id=eq.' + organizationId, {
      site_validation_checklist: checklist
    })
    const hazards = await call(
      'GET',
      '/rest/v1/forge_jsa_hazards?jsa_id=eq.' + jsaId + '&select=id,residual_likelihood_key,residual_severity_key'
    )
    for (const hazard of hazards || []) {
      await call('PATCH', '/rest/v1/forge_jsa_hazards?id=eq.' + hazard.id, {
        validated_likelihood_key: hazard.residual_likelihood_key,
        validated_severity_key: hazard.residual_severity_key,
        validated_by: actorUserId,
        validated_at: new Date().toISOString()
      })
    }
    await call('PATCH', '/rest/v1/forge_jsa_controls?jsa_id=eq.' + jsaId, {
      control_status: 'verified',
      verified_by: actorUserId,
      verified_at: new Date().toISOString()
    })
  }

  /** Signed review decision for one stage (refusals normalized to { ok: false, error }). */
  function decide(jsaId, stage, decision, comment = null) {
    return attemptRpc('forge_jsa_record_review_decision', {
      p_organization_id: organizationId,
      p_jsa_id: jsaId,
      p_actor_user_id: actorUserId,
      p_stage: stage,
      p_decision: decision,
      p_comments: comment,
      ...SIGNATURE,
      p_expected_row_version: null
    })
  }

  async function mustDecide(jsaId, stage, decision, comment) {
    const result = await decide(jsaId, stage, decision, comment)
    if (result?.ok !== true) throw new Error(stage + ' ' + decision + ' failed: ' + JSON.stringify(result))
    return result
  }

  /** draft → approved: submit, validate on site, then the two signed approvals. */
  async function driveToApproved(jsaId) {
    await submit(jsaId)
    await completeValidationInputs(jsaId)
    await mustDecide(jsaId, 'site_validation', 'validated')
    await mustDecide(jsaId, 'supervisor_review', 'approved')
    await mustDecide(jsaId, 'safety_manager_review', 'approved')
    const row = await load(jsaId)
    if (row.status !== 'approved') throw new Error('expected approved, got ' + row.status)
    return row
  }

  function activate(jsaId, { rowVersion = null, failAfterSupersede = false, idem } = {}) {
    return attemptRpc('forge_activate_jsa_revision', {
      p_organization_id: organizationId,
      p_jsa_id: jsaId,
      p_actor_user_id: actorUserId,
      p_comment: null,
      p_metadata: { source },
      p_idempotency_key: idem || 'nx02-activate-' + jsaId + '-' + Date.now(),
      p_expected_row_version: rowVersion,
      p_fail_after_supersede: failAfterSupersede
    })
  }

  async function driveToActive(jsaId) {
    const approved = await driveToApproved(jsaId)
    const result = await activate(jsaId, { rowVersion: approved.row_version })
    if (result?.ok !== true) throw new Error('activate failed: ' + JSON.stringify(result))
    const row = await load(jsaId)
    if (row.status !== 'active' || row.authorized_for_field_use !== true) {
      throw new Error('expected an active, field-authorized JSA, got ' + JSON.stringify(row))
    }
    return row
  }

  /** A new draft with content, driven to active and authorized for field use. */
  async function createActiveJsa(options = {}) {
    const draft = await createDraft(options)
    await seedContent(draft.id, options.content)
    return driveToActive(draft.id)
  }

  /** Pre-job briefing authorization (what the briefing service records once verification is complete). */
  function authorizeBriefing(executionId) {
    return call('PATCH', '/rest/v1/forge_jsa_executions?id=eq.' + executionId + '&organization_id=eq.' + organizationId, {
      authorization_status: 'authorized',
      authorized_by: actorUserId,
      authorized_at: new Date().toISOString()
    })
  }

  return {
    raw,
    call,
    rpc,
    attemptRpc,
    load,
    coreMatrix,
    createDraft,
    seedContent,
    prepareDraftForReview,
    transition,
    submit,
    completeValidationInputs,
    decide,
    mustDecide,
    driveToApproved,
    activate,
    driveToActive,
    createActiveJsa,
    authorizeBriefing
  }
}

module.exports = { createJsaFlow, REVIEW_STAGES, OPEN_STATUSES }
