import { createHash } from 'node:crypto'

import { createCapaForSource } from '@/lib/forgeCapaCreate'
import { notifyCapaAssigned } from '@/lib/forgeCapaNotify'
import { createExecution } from '@/lib/forgeJsa'
import {
  actorPersonnel,
  jsaScopeFilter,
  can,
  cleanText,
  db,
  fail,
  isUuid,
  loadJsaForActor,
  sameTenant,
  type JsaActor
} from '@/lib/forgeJsaAccess'
import { notifyJsaEvent } from '@/lib/forgeJsaNotify'
import { performJsaExecutionTransition } from '@/lib/forgeJsaWorkflowSync'
import { BRIEFING_VERIFICATION_ITEMS, briefingAuthorizationBlockers } from '@/lib/forgeJsaWorkflowRules'

/**
 * Pre-job briefings (forge_jsa_executions), field hazard reports, stop-work reports and JSA corrective actions.
 *
 * A briefing can only be started from the active, site-validated revision. Before work is authorized the crew
 * leader verifies PPE, permits, equipment, controls, site conditions, qualifications and emergency arrangements,
 * and every crew member acknowledges. An additional hazard reported in the field sets reassessment and blocks
 * authorization until the hazard is addressed (database trigger). A briefing acknowledgment never stands in for
 * required training or a permit: permits are verified against the permit requirement list, and training warnings
 * are shown from the training module.
 */

const MAX_SIGNATURE_DATA = 400_000

const loadBriefing = async (actor: JsaActor, executionId: string, permissionKey: string) => {
  if (!isUuid(executionId)) return fail('Briefing not found.', 404)
  const { data: execution } = await db().from('forge_jsa_executions').select('*').eq('organization_id', actor.organizationId).eq('id', executionId).maybeSingle()

  if (!execution) return fail('Briefing not found.', 404)
  const loaded = await loadJsaForActor(actor, execution.jsa_id, permissionKey)

  if (!loaded.ok) return fail('Briefing not found.', 404)
  
return { ok: true as const, execution, jsa: loaded.jsa }
}

export const createBriefing = async (
  actor: JsaActor,
  jsaId: string,
  input: {
    workLocation?: unknown
    scheduledAt?: unknown
    equipmentId?: unknown
    environmentalConditions?: unknown
    leadPersonnelId?: unknown
    participantPersonnelIds?: unknown
    notes?: unknown
  }
) => {
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.execute')

  if (!loaded.ok) return loaded

  if (!loaded.jsa.authorized_for_field_use) {
    return fail('Briefings can only use the active, site-validated revision. This revision is ' + loaded.jsa.status.replace(/_/g, ' ') + '.', 409)
  }

  const lead = cleanText(input.leadPersonnelId)
  const crew = Array.isArray(input.participantPersonnelIds) ? [...new Set(input.participantPersonnelIds.map(String))] : []
  const equipmentId = cleanText(input.equipmentId)

  if (!(await sameTenant(actor, 'forge_personnel', [lead, ...crew]))) return fail('One or more crew members are not in this organization.')
  if (equipmentId && !(await sameTenant(actor, 'forge_assets', [equipmentId]))) return fail('The selected equipment is not in this organization.')
  const scheduledText = cleanText(input.scheduledAt, 40)
  const scheduledAt = scheduledText ? new Date(scheduledText) : null

  if (scheduledAt && Number.isNaN(scheduledAt.getTime())) return fail('Invalid scheduled time.')

  const created = await createExecution({
    organizationId: actor.organizationId,
    userId: actor.userId,
    jsaId,
    leadPersonnelId: lead,
    notes: cleanText(input.notes),
    participantPersonnelIds: crew
  })

  if (!created.ok) return fail(created.error, 400)

  const { error } = await db()
    .from('forge_jsa_executions')
    .update({
      work_location: cleanText(input.workLocation, 300),
      scheduled_at: scheduledAt?.toISOString() ?? null,
      equipment_id: equipmentId,
      environmental_conditions: cleanText(input.environmentalConditions, 2000),
      updated_at: new Date().toISOString()
    })
    .eq('organization_id', actor.organizationId)
    .eq('id', created.execution.id)

  if (error) return fail(error.message, 400)
  
return { ok: true as const, executionId: created.execution.id as string }
}

export const loadBriefingWorkspace = async (actor: JsaActor, executionId: string) => {
  const loaded = await loadBriefing(actor, executionId, 'jsa_jha.view')

  if (!loaded.ok) return loaded
  const supabase = db()
  const org = actor.organizationId

  const [participants, permits, ppe, steps, hazards, controls, fieldReports, stopWork] = await Promise.all([
    supabase.from('forge_jsa_execution_participants').select('*, forge_personnel(id, first_name, last_name, employee_number)').eq('organization_id', org).eq('execution_id', executionId).order('created_at'),
    supabase.from('forge_jsa_permit_requirements').select('*').eq('organization_id', org).eq('jsa_id', loaded.jsa.id).order('sort_order'),
    supabase.from('forge_jsa_ppe_items').select('*').eq('organization_id', org).eq('jsa_id', loaded.jsa.id).order('sort_order'),
    supabase.from('forge_jsa_steps').select('*').eq('organization_id', org).eq('jsa_id', loaded.jsa.id).order('sort_order'),
    supabase.from('forge_jsa_hazards').select('*').eq('organization_id', org).eq('jsa_id', loaded.jsa.id).order('sort_order'),
    supabase.from('forge_jsa_controls').select('*').eq('organization_id', org).eq('jsa_id', loaded.jsa.id).order('sort_order'),
    supabase.from('forge_jsa_field_hazard_reports').select('*').eq('organization_id', org).eq('execution_id', executionId).order('created_at', { ascending: false }),
    supabase.from('forge_jsa_stop_work_reports').select('*').eq('organization_id', org).eq('execution_id', executionId).order('reported_at', { ascending: false })
  ])

  const state = briefingState(loaded.jsa, loaded.execution, participants.data || [], permits.data || [], fieldReports.data || [])

  
return {
    ok: true as const,
    execution: loaded.execution,
    jsa: loaded.jsa,
    participants: participants.data || [],
    permits: permits.data || [],
    ppe: ppe.data || [],
    steps: steps.data || [],
    hazards: hazards.data || [],
    controls: controls.data || [],
    fieldReports: fieldReports.data || [],
    stopWork: stopWork.data || [],
    blockers: briefingAuthorizationBlockers(state)
  }
}

const briefingState = (jsa: any, execution: any, participants: any[], permits: any[], fieldReports: any[]) => ({
  jsaAuthorizedForFieldUse: Boolean(jsa.authorized_for_field_use),
  verification: execution.verification_checklist || {},
  requiredPermitTypes: permits.filter((p: any) => p.required).map((p: any) => p.permit_type_key),
  permitVerification: Array.isArray(execution.permit_verification) ? execution.permit_verification : [],
  openHazardReports: fieldReports.filter((r: any) => r.status === 'open').length,
  reassessmentRequired: Boolean(execution.reassessment_required),
  participants
})

const assertOpen = (execution: any) =>
  ['completed', 'canceled'].includes(execution.status) ? fail('This briefing is closed.', 409) : null

export const updateBriefingVerification = async (
  actor: JsaActor,
  executionId: string,
  input: { verification?: unknown; permits?: unknown; additionalHazards?: unknown; additionalControls?: unknown; environmentalConditions?: unknown }
) => {
  const loaded = await loadBriefing(actor, executionId, 'jsa_jha.execute')

  if (!loaded.ok) return loaded
  const closed = assertOpen(loaded.execution)

  if (closed) return closed
  if (loaded.execution.status === 'active') return fail('Work is under way; stop work to change the briefing verification.', 409)

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }

  if (input.verification && typeof input.verification === 'object') {
    const next: Record<string, unknown> = { ...(loaded.execution.verification_checklist || {}) }

    for (const item of BRIEFING_VERIFICATION_ITEMS) {
      const value = (input.verification as Record<string, unknown>)[item.key]

      if (value !== undefined) next[item.key] = value === true || value === 'true' || value === 'on'
    }

    patch.verification_checklist = next
  }

  if (Array.isArray(input.permits)) {
    patch.permit_verification = input.permits
      .slice(0, 50)
      .map((p: any) => ({
        permit_type_key: String(p?.permit_type_key || '').slice(0, 80),
        verified: p?.verified === true || p?.verified === 'true',
        permit_reference: cleanText(p?.permit_reference, 120),
        verified_by: actor.userId,
        verified_at: new Date().toISOString()
      }))
      .filter((p: any) => /^[a-z0-9_]{2,80}$/.test(p.permit_type_key))

    // A permit marked verified needs the issued permit's number or reference.
    if ((patch.permit_verification as any[]).some(p => p.verified && !p.permit_reference)) return fail('Enter the permit number for each verified permit.')
  }

  if (input.additionalHazards !== undefined) patch.additional_hazards = cleanText(input.additionalHazards, 4000)
  if (input.additionalControls !== undefined) patch.additional_controls = cleanText(input.additionalControls, 4000)
  if (input.environmentalConditions !== undefined) patch.environmental_conditions = cleanText(input.environmentalConditions, 2000)

  // Any change to the verification re-opens authorization.
  patch.authorization_status = loaded.execution.authorization_status === 'blocked' ? 'blocked' : 'pending'
  patch.authorized_by = null
  patch.authorized_at = null

  const { error } = await db().from('forge_jsa_executions').update(patch).eq('organization_id', actor.organizationId).eq('id', executionId)

  if (error) return fail(error.message, 400)

  // Additional hazards entered in the briefing are recorded as a field hazard report, which forces reassessment.
  const hazards = cleanText(input.additionalHazards, 4000)

  if (hazards && hazards !== loaded.execution.additional_hazards) {
    const reported = await reportFieldHazard(actor, { executionId, description: hazards, suggestedControl: input.additionalControls, invalidatesJsa: false })

    if (!reported.ok) return reported
  }

  
return { ok: true as const }
}

export const reportFieldHazard = async (
  actor: JsaActor,
  input: { executionId?: unknown; jsaId?: unknown; description: unknown; suggestedControl?: unknown; invalidatesJsa?: unknown }
) => {
  if (!can(actor, 'jsa_jha.execute') && !can(actor, 'jsa_jha.stopwork_report')) return fail('You do not have permission to report field hazards.', 403)
  const description = cleanText(input.description, 4000)

  if (!description) return fail('Describe the hazard.')
  const permission = can(actor, 'jsa_jha.execute') ? 'jsa_jha.execute' : 'jsa_jha.view'

  let jsaId = cleanText(input.jsaId)
  const executionId = cleanText(input.executionId)

  if (executionId) {
    const loaded = await loadBriefing(actor, executionId, permission)

    if (!loaded.ok) return loaded
    jsaId = loaded.jsa.id
  } else {
    if (!jsaId) return fail('Choose the JSA.')
    const loaded = await loadJsaForActor(actor, jsaId, permission)

    if (!loaded.ok) return loaded
  }

  const { data, error } = await db()
    .from('forge_jsa_field_hazard_reports')
    .insert({
      organization_id: actor.organizationId,
      jsa_id: jsaId,
      execution_id: executionId,
      reported_by: actor.userId,
      description,
      suggested_control: cleanText(input.suggestedControl, 2000),
      invalidates_jsa: input.invalidatesJsa === true || input.invalidatesJsa === 'true' || input.invalidatesJsa === 'on'
    })
    .select('id')
    .single()

  if (error) return fail(error.message, 400)
  
return { ok: true as const, reportId: data.id as string }
}

/** A reviewer addresses (with the added controls), dismisses, or sends a field hazard to a JSA revision. */
export const reviewFieldHazard = async (actor: JsaActor, reportId: string, input: { status: unknown; notes?: unknown }) => {
  if (!isUuid(reportId)) return fail('Report not found.', 404)
  const { data: report } = await db().from('forge_jsa_field_hazard_reports').select('*').eq('organization_id', actor.organizationId).eq('id', reportId).maybeSingle()

  if (!report) return fail('Report not found.', 404)
  const permission = can(actor, 'jsa_jha.review') ? 'jsa_jha.review' : 'jsa_jha.briefing_manage'
  const loaded = await loadJsaForActor(actor, report.jsa_id, permission)

  if (!loaded.ok) return fail('Report not found.', 404)
  if (report.status !== 'open') return fail('This report was already reviewed.', 409)
  const status = String(input.status || '')

  if (!['addressed', 'requires_revision', 'dismissed'].includes(status)) return fail('Invalid review outcome.')
  const notes = cleanText(input.notes, 2000)

  if (!notes) return fail('Record how the hazard was assessed and controlled.')
  if (report.invalidates_jsa && status === 'addressed') return fail('This hazard invalidates the JSA: send it for revision instead.')

  const { error } = await db()
    .from('forge_jsa_field_hazard_reports')
    .update({ status, review_notes: notes, reviewed_by: actor.userId, reviewed_at: new Date().toISOString() })
    .eq('organization_id', actor.organizationId)
    .eq('id', reportId)

  if (error) return fail(error.message, 400)
  
return { ok: true as const }
}

export const acknowledgeBriefing = async (
  actor: JsaActor,
  executionId: string,
  input: { participantId: unknown; signatureName: unknown; signatureData?: unknown; inPerson?: unknown }
) => {
  const loaded = await loadBriefing(actor, executionId, 'jsa_jha.view')

  if (!loaded.ok) return loaded
  const closed = assertOpen(loaded.execution)

  if (closed) return closed
  if (!loaded.jsa.authorized_for_field_use) return fail('The JSA revision is no longer authorized for field use.', 409)
  const participantId = cleanText(input.participantId)

  if (!participantId || !isUuid(participantId)) return fail('Crew member not found.', 404)

  const { data: participant } = await db()
    .from('forge_jsa_execution_participants')
    .select('*')
    .eq('organization_id', actor.organizationId)
    .eq('execution_id', executionId)
    .eq('id', participantId)
    .maybeSingle()

  if (!participant) return fail('Crew member not found.', 404)
  if (participant.acknowledged_at) return fail('Already acknowledged.', 409)

  // A crew member signs for themselves; the briefing leader may record a crew member's in-person signature.
  const self = participant.user_id && participant.user_id === actor.userId
  const inPerson = (input.inPerson === true || input.inPerson === 'true') && (can(actor, 'jsa_jha.execute') || can(actor, 'jsa_jha.briefing_manage'))

  if (!self && !inPerson) return fail('Crew members acknowledge for themselves.', 403)

  const name = cleanText(input.signatureName, 200)

  if (!name || name.length < 2) return fail('Type the full name to sign.')
  const data = typeof input.signatureData === 'string' && input.signatureData ? input.signatureData : null

  if (data && (data.length > MAX_SIGNATURE_DATA || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data))) return fail('The signature image is invalid.')

  const signedAt = new Date().toISOString()

  const reference =
    'sha256:' +
    createHash('sha256')
      .update(['forge-jsa-briefing-ack-v1', actor.organizationId, executionId, participantId, loaded.jsa.id, name, actor.userId, self ? 'self' : 'in_person', signedAt].join('|'))
      .digest('hex')

  const { error } = await db()
    .from('forge_jsa_execution_participants')
    .update({ acknowledged_at: signedAt, signature_name: name, signature_reference: reference })
    .eq('organization_id', actor.organizationId)
    .eq('id', participantId)
    .is('acknowledged_at', null)

  if (error) return fail(error.message, 400)
  
return { ok: true as const, signatureReference: reference }
}

export const authorizeBriefing = async (actor: JsaActor, executionId: string) => {
  const loaded = await loadBriefing(actor, executionId, 'jsa_jha.execute')

  if (!loaded.ok) return loaded
  const closed = assertOpen(loaded.execution)

  if (closed) return closed
  const supabase = db()
  const org = actor.organizationId

  const [participants, permits, fieldReports] = await Promise.all([
    supabase.from('forge_jsa_execution_participants').select('requires_acknowledgement, acknowledged_at').eq('organization_id', org).eq('execution_id', executionId),
    supabase.from('forge_jsa_permit_requirements').select('permit_type_key, required').eq('organization_id', org).eq('jsa_id', loaded.jsa.id),
    supabase.from('forge_jsa_field_hazard_reports').select('status').eq('organization_id', org).eq('execution_id', executionId)
  ])

  const blockers = briefingAuthorizationBlockers(briefingState(loaded.jsa, loaded.execution, participants.data || [], permits.data || [], fieldReports.data || []))

  if (blockers.length) return { ok: false as const, error: blockers[0], status: 409, blockers }

  const { error } = await supabase
    .from('forge_jsa_executions')
    .update({ authorization_status: 'authorized', authorized_by: actor.userId, authorized_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('organization_id', org)
    .eq('id', executionId)

  if (error) return fail(error.message.replace(/^JSA_[A-Z_]+: /, ''), 409)
  
return { ok: true as const }
}

/** Starts the briefing (planned -> briefing) or work (briefing -> active; the database requires authorization). */
export const advanceBriefing = async (actor: JsaActor, executionId: string, toStatus: 'briefing' | 'active') => {
  const loaded = await loadBriefing(actor, executionId, 'jsa_jha.execute')

  if (!loaded.ok) return loaded
  const from = loaded.execution.status

  if (toStatus === 'briefing' && !['planned', 'stopped'].includes(from)) return fail('The briefing has already started.', 409)
  if (toStatus === 'active' && from !== 'briefing') return fail('Hold the briefing before starting work.', 409)

  const result = await performJsaExecutionTransition({
    organizationId: actor.organizationId,
    executionId,
    fromStatus: from,
    toStatus,
    actorUserId: actor.userId,
    expectedRowVersion: Number(loaded.execution.row_version),
    idempotencyKey: 'jsa-briefing-' + executionId + '-' + toStatus + '-' + loaded.execution.row_version
  })

  if (!('ok' in result) || !result.ok) return fail(((result as any).error || 'Unable to update the briefing.').replace(/^JSA_[A-Z_]+: /, ''), 409)
  
return { ok: true as const, status: result.status }
}

/** The lists show the newest rows up to these limits, and say so when they reach them. */
export const BRIEFING_LIST_LIMIT = 300
export const JSA_CORRECTIVE_ACTION_LIST_LIMIT = 500

export const listBriefings = async (actor: JsaActor, filters: { status?: string | null; mine?: boolean } = {}) => {
  if (!can(actor, 'jsa_jha.view')) return fail('You do not have permission to view briefings.', 403)
  const [inScope, person] = await Promise.all([jsaScopeFilter(actor, 'jsa_jha.view', { embedded: true }), filters.mine ? actorPersonnel(actor) : null])

  const columns =
    'id, execution_number, status, authorization_status, reassessment_required, scheduled_at, started_at, completed_at, work_location, jsa_id, created_by, forge_jsas!inner(jsa_number, title, revision_label)'

  let query = db()
    .from('forge_jsa_executions')
    .select(person ? columns + ', my_place:forge_jsa_execution_participants(id)' : columns)
    .eq('organization_id', actor.organizationId)

  query = inScope(query)

  // The caller's own: briefings they created or are on the crew of. Filtered here rather than after the limit, which
  // would drop their older ones.
  if (person) query = query.eq('my_place.personnel_id', person.id).or('created_by.eq.' + actor.userId + ',my_place.not.is.null')
  else if (filters.mine) query = query.eq('created_by', actor.userId)

  if (filters.status === 'open') query = query.in('status', ['planned', 'briefing', 'active', 'stopped'])
  else if (filters.status) query = query.eq('status', filters.status)
  const { data, error } = await query.order('created_at', { ascending: false }).limit(BRIEFING_LIST_LIMIT)

  if (error) return fail(error.message, 500)

  const rows: any[] = data || []

  // Only there for the filter above.
  for (const row of rows) delete row.my_place

  return { ok: true as const, rows }
}

// ------------------------------------------------------------------------------------------------ stop work

export const createStopWorkReport = async (
  actor: JsaActor,
  input: { jsaId?: unknown; executionId?: unknown; locationId?: unknown; description: unknown; immediateAction?: unknown; requiresJsaRevision?: unknown }
) => {
  if (!can(actor, 'jsa_jha.stopwork_report')) return fail('You do not have permission to report a stop-work.', 403)
  const description = cleanText(input.description, 4000)

  if (!description) return fail('Describe why work was stopped.')
  const supabase = db()
  const org = actor.organizationId

  let jsa: any = null
  let execution: any = null
  const executionId = cleanText(input.executionId)
  const jsaId = cleanText(input.jsaId)


  // Anyone may stop work: the JSA only needs to be in the organization, not in the reporter's edit scope.
  if (executionId) {
    if (!isUuid(executionId)) return fail('Briefing not found.', 404)
    const { data } = await supabase.from('forge_jsa_executions').select('*').eq('organization_id', org).eq('id', executionId).maybeSingle()

    if (!data) return fail('Briefing not found.', 404)
    execution = data
  }

  const jsaKey = execution?.jsa_id || jsaId

  if (jsaKey) {
    if (!isUuid(jsaKey)) return fail('JSA not found.', 404)
    const { data } = await supabase.from('forge_jsas').select('*').eq('organization_id', org).eq('id', jsaKey).maybeSingle()

    if (!data) return fail('JSA not found.', 404)
    jsa = data
  }

  const locationId = cleanText(input.locationId) || execution?.location_id || jsa?.location_id || null

  if (locationId && !(await sameTenant(actor, 'locations', [locationId]))) return fail('The selected location is not in this organization.')

  const { data: number, error: numberError } = await supabase.rpc('next_forge_jsa_stop_work_number', { p_organization_id: org })

  if (numberError || !number) return fail(numberError?.message || 'Unable to number the report.', 500)
  const person = await actorPersonnel(actor)

  const { data: report, error } = await supabase
    .from('forge_jsa_stop_work_reports')
    .insert({
      organization_id: org,
      report_number: number,
      jsa_id: jsa?.id ?? null,
      execution_id: execution?.id ?? null,
      location_id: locationId,
      reported_by: actor.userId,
      reporter_personnel_id: person?.id ?? null,
      description,
      immediate_action: cleanText(input.immediateAction, 2000),
      requires_jsa_revision: input.requiresJsaRevision === true || input.requiresJsaRevision === 'true' || input.requiresJsaRevision === 'on'
    })
    .select('*')
    .single()

  if (error) return fail(error.message, 400)

  if (execution && execution.status === 'active') {
    await performJsaExecutionTransition({
      organizationId: org,
      executionId: execution.id,
      fromStatus: 'active',
      toStatus: 'stopped',
      actorUserId: actor.userId,
      comment: description,
      patch: { stop_reason: description.slice(0, 1000), stop_requires_revision: report.requires_jsa_revision },
      idempotencyKey: 'jsa-stopwork-' + report.id
    })
  }

  if (jsa) await notifyJsaEvent(actor, { jsa, event: 'stop_work', stopWork: report }).catch(() => undefined)
  
return { ok: true as const, report }
}

export const resolveStopWorkReport = async (
  actor: JsaActor,
  reportId: string,
  input: { action: unknown; resolution?: unknown }
) => {
  if (!can(actor, 'jsa_jha.stopwork_resolve')) return fail('You do not have permission to resolve stop-work reports.', 403)
  if (!isUuid(reportId)) return fail('Report not found.', 404)
  const { data: report } = await db().from('forge_jsa_stop_work_reports').select('*').eq('organization_id', actor.organizationId).eq('id', reportId).maybeSingle()

  if (!report) return fail('Report not found.', 404)

  if (report.jsa_id) {
    const loaded = await loadJsaForActor(actor, report.jsa_id, 'jsa_jha.stopwork_resolve')

    if (!loaded.ok) return fail('Report not found.', 404)
  }

  const action = String(input.action || '')
  const now = new Date().toISOString()
  let patch: Record<string, unknown>

  if (action === 'resolve') {
    if (report.status !== 'open') return fail('This report is already resolved.', 409)
    const resolution = cleanText(input.resolution, 4000)

    if (!resolution) return fail('Describe how the condition was corrected.')
    patch = { status: 'resolved', resolution, resolved_by: actor.userId, resolved_at: now }
  } else if (action === 'authorize_restart') {
    if (report.status !== 'resolved') return fail('Resolve the report before authorizing restart.', 409)

    if (report.requires_jsa_revision && report.jsa_id) {
      const { data: jsa } = await db().from('forge_jsas').select('id, parent_jsa_id, active_version_id').eq('organization_id', actor.organizationId).eq('id', report.jsa_id).maybeSingle()
      const rootId = jsa?.parent_jsa_id || jsa?.id
      const { data: root } = await db().from('forge_jsas').select('active_version_id').eq('organization_id', actor.organizationId).eq('id', rootId).maybeSingle()

      if (!root?.active_version_id || root.active_version_id === report.jsa_id) {
        return fail('This stop-work requires a revised JSA. Publish the new revision before restart.', 409)
      }
    }

    patch = { status: 'restart_authorized', restart_authorized_by: actor.userId, restart_authorized_at: now }
  } else return fail('Unknown action.')

  const { error } = await db().from('forge_jsa_stop_work_reports').update({ ...patch, updated_at: now }).eq('organization_id', actor.organizationId).eq('id', reportId)

  if (error) return fail(error.message, 400)
  
return { ok: true as const }
}

export const listStopWorkReports = async (actor: JsaActor, filters: { status?: string | null } = {}) => {
  if (!can(actor, 'jsa_jha.stopwork_report') && !can(actor, 'jsa_jha.stopwork_resolve') && !can(actor, 'jsa_jha.analytics_view')) {
    return fail('You do not have permission to view stop-work reports.', 403)
  }

  let query = db()
    .from('forge_jsa_stop_work_reports')
    .select('*, forge_jsas(jsa_number, title, revision_label)')
    .eq('organization_id', actor.organizationId)

  if (filters.status) query = query.eq('status', filters.status)

  // Reporters without resolve or analytics rights see their own reports.
  if (!can(actor, 'jsa_jha.stopwork_resolve') && !can(actor, 'jsa_jha.analytics_view')) query = query.eq('reported_by', actor.userId)
  const { data, error } = await query.order('reported_at', { ascending: false }).limit(500)

  if (error) return fail(error.message, 500)
  
return { ok: true as const, rows: data || [] }
}

// ------------------------------------------------------------------------------------------------ corrective actions

export const createJsaCorrectiveAction = async (
  actor: JsaActor,
  input: { jsaId: unknown; hazardId?: unknown; stopWorkReportId?: unknown; title: unknown; description?: unknown; dueAt?: unknown; assignedPersonnelId?: unknown; severity?: unknown }
) => {
  if (!can(actor, 'corrective_actions.create')) return fail('You do not have permission to create corrective actions.', 403)
  const jsaId = cleanText(input.jsaId)

  if (!jsaId) return fail('Choose the JSA.')
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.view')

  if (!loaded.ok) return loaded
  const title = cleanText(input.title, 200)

  if (!title) return fail('Title is required.')
  const hazardId = cleanText(input.hazardId)
  const stopId = cleanText(input.stopWorkReportId)

  if (hazardId) {
    const { data } = await db().from('forge_jsa_hazards').select('id').eq('organization_id', actor.organizationId).eq('jsa_id', jsaId).eq('id', isUuid(hazardId) ? hazardId : '00000000-0000-0000-0000-000000000000').maybeSingle()

    if (!data) return fail('Hazard not found on this JSA.', 404)
  }

  if (stopId) {
    const { data } = await db().from('forge_jsa_stop_work_reports').select('id').eq('organization_id', actor.organizationId).eq('id', isUuid(stopId) ? stopId : '00000000-0000-0000-0000-000000000000').maybeSingle()

    if (!data) return fail('Stop-work report not found.', 404)
  }

  const assignee = cleanText(input.assignedPersonnelId)

  if (assignee && !(await sameTenant(actor, 'forge_personnel', [assignee]))) return fail('The assignee is not in this organization.')
  const severity = String(input.severity || 'moderate')

  if (!['low', 'moderate', 'high', 'critical'].includes(severity)) return fail('Invalid severity.')
  const dueText = cleanText(input.dueAt, 40)
  const due = dueText ? new Date(dueText) : null

  if (due && Number.isNaN(due.getTime())) return fail('Invalid due date.')

  const sourceId = stopId || hazardId || jsaId

  const created = await createCapaForSource({
    organizationId: actor.organizationId,
    actorUserId: actor.userId,
    source: { type: 'jsa', id: sourceId, reference: loaded.jsa.jsa_number, linkResourceType: 'jsa', linkResourceId: jsaId },
    values: {
      title,
      description: cleanText(input.description, 4000) || title,
      severity,
      location_id: loaded.jsa.location_id,
      division_id: loaded.jsa.division_id,
      due_at: due?.toISOString() ?? null,
      assigned_personnel_id: assignee
    },
    createdMessage: 'Created from JSA ' + loaded.jsa.jsa_number + '.'
  })

  if ('error' in created) return fail(created.error, 400)

  const { error } = await db().from('forge_jsa_corrective_action_links').insert({
    organization_id: actor.organizationId,
    jsa_id: jsaId,
    hazard_id: hazardId,
    stop_work_report_id: stopId,
    corrective_action_id: created.id,
    created_by: actor.userId
  })

  if (error && (error as any).code !== '23505') return fail(error.message, 400)
  if (assignee && !created.existing) await notifyCapaAssigned({ organizationId: actor.organizationId, correctiveActionId: created.id, actorUserId: actor.userId })
  
return { ok: true as const, correctiveActionId: created.id, actionNumber: created.actionNumber, existing: created.existing }
}

export const listJsaCorrectiveActions = async (actor: JsaActor, filters: { open?: boolean } = {}) => {
  if (!can(actor, 'jsa_jha.view')) return fail('You do not have permission to view JSA corrective actions.', 403)
  const inScope = await jsaScopeFilter(actor, 'jsa_jha.view', { embedded: true })

  let query = db()
    .from('forge_jsa_corrective_action_links')
    .select(
      'id, jsa_id, hazard_id, stop_work_report_id, created_at, forge_jsas!inner(jsa_number, title), forge_corrective_actions!inner(id, action_number, title, status, severity, due_at)'
    )
    .eq('organization_id', actor.organizationId)

  query = inScope(query)

  // Filtered here rather than after the limit, which would drop open actions older than the newest ones.
  if (filters.open) query = query.not('forge_corrective_actions.status', 'in', '(closed,canceled,verified)')
  const { data, error } = await query.order('created_at', { ascending: false }).limit(JSA_CORRECTIVE_ACTION_LIST_LIMIT)

  if (error) return fail(error.message, 500)

  return { ok: true as const, rows: data || [] }
}

export const completeBriefing = async (actor: JsaActor, executionId: string, input: { notes?: unknown } = {}) => {
  const loaded = await loadBriefing(actor, executionId, 'jsa_jha.execute')

  if (!loaded.ok) return loaded
  if (loaded.execution.status !== 'active') return fail('Only work in progress can be completed.', 409)
  const { completeExecution } = await import('@/lib/forgeJsa')

  const result = await completeExecution({
    organizationId: actor.organizationId,
    userId: actor.userId,
    jsaId: loaded.jsa.id,
    executionId,
    notes: cleanText(input.notes, 4000)
  })

  if (!result.ok) return fail((result as any).error || 'Unable to complete the briefing.', 409)
  
return { ok: true as const }
}
