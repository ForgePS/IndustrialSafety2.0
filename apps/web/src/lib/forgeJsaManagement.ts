import { createHash } from 'node:crypto'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import {
  actorPersonnel,
  jsaScopeFilter,
  can,
  cleanList,
  cleanText,
  db,
  fail,
  isUuid,
  loadJsaForActor,
  sameTenant,
  type JsaActor,
  type JsaFailure
} from '@/lib/forgeJsaAccess'
import { performJsaTransition } from '@/lib/forgeJsaWorkflowSync'
import {
  JSA_REVIEW_STATUSES,
  REVIEW_STAGE_PERMISSION,
  VALIDATION_CHECKLIST_ITEMS,
  VALIDATION_ITEM_STATUSES,
  acknowledgmentStatus,
  isContentEditable,
  isValidationEditable,
  reviewState,
  signaturePayload,
  validateDecisionInput,
  type ReviewStage
} from '@/lib/forgeJsaWorkflowRules'
import {
  JSA_LIKELIHOOD_LEVELS,
  JSA_SEVERITY_LEVELS,
  RISK_BAND_ORDER,
  type RiskBandKey
} from '@/lib/forgeJsaRiskRules'
import { notifyJsaEvent } from '@/lib/forgeJsaNotify'

/**
 * JSA management services: builder edits, site validation, signed review decisions, publication, assignments,
 * acknowledgments, settings, the approval queue and dashboard analytics. Every function authorizes the actor
 * (permission + record scope) itself; callers only pass the actor from getJsaActor().
 *
 * Content immutability, risk scoring and approval gates are enforced again in the database
 * (20270201100000_jsa_management_module.sql), so a bug here cannot approve an incomplete JSA or change an
 * approved revision.
 */

type Ok<T = Record<string, never>> = { ok: true } & T
type Result<T = Record<string, never>> = Ok<T> | JsaFailure

const LIKELIHOOD_KEYS = JSA_LIKELIHOOD_LEVELS.map(l => l.key)
const SEVERITY_KEYS = JSA_SEVERITY_LEVELS.map(l => l.key)

export const CONTROL_TYPE_OPTIONS = ['elimination', 'substitution', 'engineering', 'administrative', 'ppe', 'other'] as const
const MAX_SIGNATURE_DATA = 400_000

const activity = async (actor: JsaActor, jsaId: string, type: string, message: string, metadata: Record<string, unknown> = {}) => {
  await db().from('forge_jsa_activity').insert({
    organization_id: actor.organizationId,
    jsa_id: jsaId,
    activity_type: type,
    message: message.slice(0, 500),
    actor_user_id: actor.userId,
    metadata
  })
}

const bump = async (actor: JsaActor, jsa: { id: string; row_version: number | string }) => {
  await db()
    .from('forge_jsas')
    .update({ row_version: Number(jsa.row_version) + 1, updated_by: actor.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', actor.organizationId)
    .eq('id', jsa.id)
}

/** Loads a JSA for editing content: edit permission, scope, and a draft / changes-requested revision. */
const loadEditable = async (actor: JsaActor, jsaId: string) => {
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.edit')

  if (!loaded.ok) return loaded
  if (loaded.jsa.archived_at) return fail('Archived JSAs cannot be changed.', 409)

  if (!isContentEditable(loaded.jsa.status)) {
    return fail('This revision is ' + loaded.jsa.status.replace(/_/g, ' ') + ' and cannot be edited. Create a new revision to make changes.', 409)
  }

  
return loaded
}

/** Loads a JSA in site validation for the validator. */
const loadValidating = async (actor: JsaActor, jsaId: string) => {
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.validate')

  if (!loaded.ok) return loaded
  if (!isValidationEditable(loaded.jsa.status)) return fail('Site validation is only recorded while the JSA is in site validation.', 409)
  
return loaded
}

const childOf = async (actor: JsaActor, table: string, id: string) => {
  if (!isUuid(id)) return null
  const { data } = await db().from(table).select('*').eq('organization_id', actor.organizationId).eq('id', id).maybeSingle()

  
return data as any
}

const pgError = (error: { message: string } | null) => (error ? fail(error.message.replace(/^JSA_[A-Z_]+: /, ''), 400) : null)

// ------------------------------------------------------------------------------------------------ settings

export type JsaSettings = {
  block_high_residual: boolean
  block_critical_residual: boolean
  additional_approval_stages: string[]
  default_review_frequency_days: number
  review_due_soon_days: number
  acknowledgment_statement: string
}

export const DEFAULT_JSA_SETTINGS: JsaSettings = {
  block_high_residual: true,
  block_critical_residual: true,
  additional_approval_stages: [],
  default_review_frequency_days: 365,
  review_due_soon_days: 30,
  acknowledgment_statement:
    'I have reviewed this Job Safety Analysis, understand the hazards and required controls, and will stop work if conditions change or controls are not in place. This acknowledgment does not replace required training, qualification or permits.'
}

export const getJsaSettings = async (organizationId: string): Promise<JsaSettings> => {
  const { data } = await db().from('forge_jsa_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  if (!data) return DEFAULT_JSA_SETTINGS
  
return {
    block_high_residual: Boolean(data.block_high_residual),
    block_critical_residual: Boolean(data.block_critical_residual),
    additional_approval_stages: Array.isArray(data.additional_approval_stages) ? data.additional_approval_stages.map(String) : [],
    default_review_frequency_days: Number(data.default_review_frequency_days) || 365,
    review_due_soon_days: Number(data.review_due_soon_days) || 30,
    acknowledgment_statement: data.acknowledgment_statement || DEFAULT_JSA_SETTINGS.acknowledgment_statement
  }
}

export const updateJsaSettings = async (actor: JsaActor, input: Partial<JsaSettings>): Promise<Result<{ settings: JsaSettings }>> => {
  if (!can(actor, 'jsa_jha.settings_manage')) return fail('You do not have permission to manage JSA settings.', 403)
  const before = await getJsaSettings(actor.organizationId)

  const stages = Array.isArray(input.additional_approval_stages)
    ? [...new Set(input.additional_approval_stages.map(s => String(s).trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_')).filter(Boolean))]
    : before.additional_approval_stages

  if (stages.some(s => !/^[a-z0-9][a-z0-9_]{1,59}$/.test(s) || ['site_validation', 'supervisor_review', 'safety_manager_review'].includes(s))) {
    return fail('Approval stage keys must be 2-60 lowercase letters, digits or underscores and not a built-in stage.')
  }

  const frequency = input.default_review_frequency_days ?? before.default_review_frequency_days
  const dueSoon = input.review_due_soon_days ?? before.review_due_soon_days

  if (!Number.isInteger(frequency) || frequency < 30 || frequency > 1825) return fail('Review frequency must be 30-1825 days.')
  if (!Number.isInteger(dueSoon) || dueSoon < 1 || dueSoon > 180) return fail('Due-soon window must be 1-180 days.')
  const statement = cleanText(input.acknowledgment_statement ?? before.acknowledgment_statement, 2000)

  if (!statement || statement.length < 20) return fail('The acknowledgment statement is required.')

  const settings: JsaSettings = {
    block_high_residual: input.block_high_residual ?? before.block_high_residual,
    block_critical_residual: input.block_critical_residual ?? before.block_critical_residual,
    additional_approval_stages: stages,
    default_review_frequency_days: frequency,
    review_due_soon_days: dueSoon,
    acknowledgment_statement: statement
  }


  // Critical residual risk is never acceptable when high is blocked; keep the policy monotonic.
  if (settings.block_high_residual && !settings.block_critical_residual) return fail('Blocking high residual risk requires blocking critical residual risk.')

  const { error } = await db()
    .from('forge_jsa_settings')
    .upsert({ organization_id: actor.organizationId, ...settings, updated_by: actor.userId, updated_at: new Date().toISOString() }, { onConflict: 'organization_id' })

  if (error) return fail(error.message, 500)

  await writeForgeAudit({
    actorUserId: actor.userId,
    organizationId: actor.organizationId,
    action: 'jsa.settings.updated',
    entityType: 'forge_jsa_settings',
    entityId: actor.organizationId,
    beforeValue: before as any,
    afterValue: settings as any
  })
  
return { ok: true, settings }
}

// ------------------------------------------------------------------------------------------------ workspace

export const loadJsaWorkspace = async (actor: JsaActor, jsaId: string) => {
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.view')

  if (!loaded.ok) return loaded
  const jsa = loaded.jsa
  const supabase = db()
  const org = actor.organizationId
  const rootId = jsa.parent_jsa_id || jsa.id

  const [steps, hazards, controls, ppe, permits, references, approvals, revisions, fieldReports, stopWork, caLinks, ppeTypes, library, settings] =
    await Promise.all([
      supabase.from('forge_jsa_steps').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('sort_order').order('step_number'),
      supabase.from('forge_jsa_hazards').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('sort_order'),
      supabase.from('forge_jsa_controls').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('sort_order'),
      supabase.from('forge_jsa_ppe_items').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('sort_order'),
      supabase.from('forge_jsa_permit_requirements').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('sort_order'),
      supabase.from('forge_jsa_regulatory_references').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('sort_order'),
      supabase
        .from('forge_jsa_approvals')
        .select('id, review_cycle, approval_stage, approver_user_id, decision, comments, from_status, to_status, signature_method, signature_name, signature_reference, signed_at, created_at')
        .eq('organization_id', org)
        .eq('jsa_id', jsa.id)
        .order('created_at'),
      supabase
        .from('forge_jsas')
        .select('id, version, revision_label, status, validation_status, effective_at, approved_at, superseded_at, created_at')
        .eq('organization_id', org)
        .or('id.eq.' + rootId + ',parent_jsa_id.eq.' + rootId)
        .order('version'),
      supabase.from('forge_jsa_field_hazard_reports').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('created_at', { ascending: false }),
      supabase.from('forge_jsa_stop_work_reports').select('*').eq('organization_id', org).eq('jsa_id', jsa.id).order('reported_at', { ascending: false }),
      supabase.from('forge_jsa_corrective_action_links').select('*, forge_corrective_actions(id, action_number, title, status, due_at)').eq('organization_id', org).eq('jsa_id', jsa.id),
      supabase.from('forge_jsa_ppe_types').select('ppe_key, label, category').or('organization_id.is.null,organization_id.eq.' + org).eq('is_active', true).order('sort_order'),
      supabase
        .from('forge_jsa_regulatory_library')
        .select('id, regulatory_authority, standard_number, section_number, title, edition, applicability, facility_scope, source_url, verification_status, verified_date')
        .or('organization_id.is.null,organization_id.eq.' + org)
        .eq('is_active', true)
        .order('standard_number'),
      getJsaSettings(org)
    ])

  const blockerTarget = jsa.status === 'site_validation' ? 'validation_complete' : 'approved'

  const { data: blockers } = await supabase.rpc('forge_jsa_approval_blockers', {
    p_organization_id: org,
    p_jsa_id: jsa.id,
    p_target: blockerTarget
  })

  return {
    ok: true as const,
    jsa,
    rootId,
    steps: steps.data || [],
    hazards: hazards.data || [],
    controls: controls.data || [],
    ppe: ppe.data || [],
    permits: permits.data || [],
    references: references.data || [],
    approvals: approvals.data || [],
    revisions: revisions.data || [],
    fieldReports: fieldReports.data || [],
    stopWork: stopWork.data || [],
    correctiveActions: caLinks.data || [],
    ppeTypes: ppeTypes.data || [],
    library: library.data || [],
    settings,
    blockers: (Array.isArray(blockers) ? blockers : []) as { code: string; message: string }[],
    blockerTarget
  }
}

// ------------------------------------------------------------------------------------------------ general / sections

const SECTION_FIELDS = {
  title: 300,
  description: 4000,
  scope: 4000,
  job_classification: 200,
  job_title: 200,
  task_name: 200,
  work_area: 200,
  authorized_personnel_requirements: 4000,
  training_requirements_text: 4000,
  emergency_procedures: 8000,
  stop_work_criteria: 8000,
  site_validation_requirements: 8000
} as const

const SECTION_REFS = {
  location_id: 'locations',
  division_id: 'divisions',
  department_id: 'forge_departments',
  work_area_id: 'forge_areas',
  equipment_id: 'forge_assets',
  supervisor_personnel_id: 'forge_personnel',
  prepared_by_personnel_id: 'forge_personnel'
} as const

export const updateJsaSections = async (
  actor: JsaActor,
  jsaId: string,
  input: Record<string, unknown>,
  expectedRowVersion: number
): Promise<Result<{ jsa: any }>> => {
  const loaded = await loadEditable(actor, jsaId)

  if (!loaded.ok) return loaded
  const jsa = loaded.jsa

  if (Number(jsa.row_version) !== Number(expectedRowVersion)) return fail('This JSA changed after you opened it. Refresh before saving.', 409, true)

  const patch: Record<string, unknown> = {}

  for (const [field, max] of Object.entries(SECTION_FIELDS)) {
    if (input[field] !== undefined) patch[field] = cleanList(input[field], max)
  }

  if (patch.title === null) return fail('Title is required.')

  for (const [field, table] of Object.entries(SECTION_REFS)) {
    if (input[field] === undefined) continue
    const value = cleanText(input[field])

    if (value && !(await sameTenant(actor, table, [value]))) return fail('The selected ' + field.replace(/_id$/, '').replace(/_/g, ' ') + ' is not in this organization.')
    patch[field] = value
  }

  if (input.review_frequency_days !== undefined) {
    const days = input.review_frequency_days === null || input.review_frequency_days === '' ? null : Number(input.review_frequency_days)

    if (days !== null && (!Number.isInteger(days) || days < 30 || days > 1825)) return fail('Review frequency must be 30-1825 days.')
    patch.review_frequency_days = days
  }

  if (!Object.keys(patch).length) return { ok: true, jsa }

  const { data, error } = await db()
    .from('forge_jsas')
    .update({ ...patch, row_version: Number(jsa.row_version) + 1, updated_by: actor.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', actor.organizationId)
    .eq('id', jsa.id)
    .eq('row_version', expectedRowVersion)
    .select('*')
    .maybeSingle()

  if (error) return pgError(error)!
  if (!data) return fail('This JSA changed after you opened it. Refresh before saving.', 409, true)

  await activity(actor, jsa.id, 'updated', 'JSA details updated.', { fields: Object.keys(patch) })
  
return { ok: true, jsa: data }
}

// ------------------------------------------------------------------------------------------------ steps

export const addJsaStep = async (actor: JsaActor, jsaId: string, input: { title: unknown; description?: unknown }) => {
  const loaded = await loadEditable(actor, jsaId)

  if (!loaded.ok) return loaded
  const title = cleanText(input.title, 300)

  if (!title) return fail('Step title is required.')

  const { data: last } = await db()
    .from('forge_jsa_steps')
    .select('step_number, sort_order')
    .eq('organization_id', actor.organizationId)
    .eq('jsa_id', jsaId)
    .order('step_number', { ascending: false })
    .limit(1)

  const next = (last?.[0]?.step_number || 0) + 1

  const { data, error } = await db()
    .from('forge_jsa_steps')
    .insert({
      organization_id: actor.organizationId,
      jsa_id: jsaId,
      step_number: next,
      sort_order: next * 10,
      title,
      description: cleanText(input.description),
      created_by: actor.userId
    })
    .select('*')
    .single()

  if (error) return pgError(error)!
  await bump(actor, loaded.jsa)
  
return { ok: true as const, step: data }
}

const stepParent = async (actor: JsaActor, stepId: string) => {
  const step = await childOf(actor, 'forge_jsa_steps', stepId)

  if (!step) return fail('Step not found.', 404)
  const loaded = await loadEditable(actor, step.jsa_id)

  if (!loaded.ok) return loaded
  
return { ok: true as const, step, jsa: loaded.jsa }
}

export const updateJsaStep = async (actor: JsaActor, stepId: string, input: { title?: unknown; description?: unknown }) => {
  const parent = await stepParent(actor, stepId)

  if (!parent.ok) return parent
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }

  if (input.title !== undefined) {
    const title = cleanText(input.title, 300)

    if (!title) return fail('Step title is required.')
    patch.title = title
  }

  if (input.description !== undefined) patch.description = cleanText(input.description)
  const { error } = await db().from('forge_jsa_steps').update(patch).eq('organization_id', actor.organizationId).eq('id', stepId)

  if (error) return pgError(error)!
  await bump(actor, parent.jsa)
  
return { ok: true as const }
}

export const deleteJsaStep = async (actor: JsaActor, stepId: string) => {
  const parent = await stepParent(actor, stepId)

  if (!parent.ok) return parent
  const supabase = db()
  const org = actor.organizationId
  const { data: hazardRows } = await supabase.from('forge_jsa_hazards').select('id').eq('organization_id', org).eq('step_id', stepId)
  const hazardIds = (hazardRows || []).map((h: any) => h.id)

  if (hazardIds.length) {
    const { error: cErr } = await supabase.from('forge_jsa_controls').delete().eq('organization_id', org).in('hazard_id', hazardIds)

    if (cErr) return pgError(cErr)!
    const { error: hErr } = await supabase.from('forge_jsa_hazards').delete().eq('organization_id', org).in('id', hazardIds)

    if (hErr) return pgError(hErr)!
  }

  const { error } = await supabase.from('forge_jsa_steps').delete().eq('organization_id', org).eq('id', stepId)

  if (error) return pgError(error)!

  // Renumber the remaining steps in their current order.
  const { data: remaining } = await supabase.from('forge_jsa_steps').select('id').eq('organization_id', org).eq('jsa_id', parent.jsa.id).order('sort_order').order('step_number')

  if (remaining?.length) {
    await supabase.rpc('forge_jsa_reorder_steps', { p_organization_id: org, p_jsa_id: parent.jsa.id, p_step_ids: remaining.map((s: any) => s.id) })
  }

  await bump(actor, parent.jsa)
  await activity(actor, parent.jsa.id, 'updated', 'Step "' + parent.step.title + '" deleted.')
  
return { ok: true as const }
}

export const duplicateJsaStep = async (actor: JsaActor, stepId: string) => {
  const parent = await stepParent(actor, stepId)

  if (!parent.ok) return parent
  const supabase = db()
  const org = actor.organizationId

  const added = await addJsaStep(actor, parent.jsa.id, { title: parent.step.title + ' (copy)', description: parent.step.description })

  if (!added.ok) return added

  const { data: hazards } = await supabase.from('forge_jsa_hazards').select('*').eq('organization_id', org).eq('step_id', stepId).order('sort_order')

  const { data: controls } = hazards?.length
    ? await supabase.from('forge_jsa_controls').select('*').eq('organization_id', org).in('hazard_id', hazards.map((h: any) => h.id))
    : { data: [] }

  for (const hazard of hazards || []) {
    const { data: copy, error } = await supabase
      .from('forge_jsa_hazards')
      .insert({
        organization_id: org,
        jsa_id: parent.jsa.id,
        step_id: added.step.id,
        hazard_description: hazard.hazard_description,
        category_key: hazard.category_key,
        potential_consequence: hazard.potential_consequence,
        likelihood_key: hazard.likelihood_key,
        severity_key: hazard.severity_key,
        residual_likelihood_key: hazard.residual_likelihood_key,
        residual_severity_key: hazard.residual_severity_key,
        sort_order: hazard.sort_order,
        assessed_by: actor.userId,
        created_by: actor.userId
      })
      .select('id')
      .single()

    if (error) return pgError(error)!

    const rows = (controls || [])
      .filter((c: any) => c.hazard_id === hazard.id)
      .map((c: any) => ({
        organization_id: org,
        jsa_id: parent.jsa.id,
        hazard_id: copy.id,
        control_type: c.control_type,
        title: c.title,
        description: c.description,
        responsible_role: c.responsible_role,
        mandatory: c.mandatory,
        verification_required: c.verification_required,
        verification_method: c.verification_method,
        sort_order: c.sort_order,
        created_by: actor.userId
      }))

    if (rows.length) {
      const { error: cErr } = await supabase.from('forge_jsa_controls').insert(rows)

      if (cErr) return pgError(cErr)!
    }
  }

  // Place the copy directly after the original.
  const { data: order } = await supabase.from('forge_jsa_steps').select('id').eq('organization_id', org).eq('jsa_id', parent.jsa.id).order('sort_order').order('step_number')
  const ids: string[] = (order || []).map((s: any) => s.id).filter((id: string) => id !== added.step.id)

  ids.splice(ids.indexOf(stepId) + 1, 0, added.step.id)
  await supabase.rpc('forge_jsa_reorder_steps', { p_organization_id: org, p_jsa_id: parent.jsa.id, p_step_ids: ids })

  return { ok: true as const, step: added.step }
}

export const reorderJsaSteps = async (actor: JsaActor, jsaId: string, stepIds: unknown) => {
  const loaded = await loadEditable(actor, jsaId)

  if (!loaded.ok) return loaded
  if (!Array.isArray(stepIds) || !stepIds.every(isUuid)) return fail('Provide every step id in the new order.')
  const { data, error } = await db().rpc('forge_jsa_reorder_steps', { p_organization_id: actor.organizationId, p_jsa_id: jsaId, p_step_ids: stepIds })

  if (error) return pgError(error)!
  if (!data?.ok) return fail(data?.error || 'Unable to reorder steps.')
  await bump(actor, loaded.jsa)
  
return { ok: true as const }
}

// ------------------------------------------------------------------------------------------------ hazards and controls

const ratingKey = (value: unknown, keys: readonly string[], label: string) => {
  if (value === undefined) return { skip: true as const }
  if (value === null || value === '') return { value: null }
  const text = String(value)

  if (keys.includes(text)) return { value: text }
  const n = Number(text)

  if (Number.isInteger(n) && n >= 1 && n <= 5) return { value: keys[n - 1] }
  
return { error: 'Invalid ' + label + '.' }
}

const hazardPatch = (input: Record<string, unknown>) => {
  const patch: Record<string, unknown> = {}

  if (input.hazard_description !== undefined) {
    const text = cleanText(input.hazard_description, 2000)

    if (!text) return { error: 'Hazard description is required.' }
    patch.hazard_description = text
  }

  if (input.potential_consequence !== undefined) patch.potential_consequence = cleanText(input.potential_consequence, 2000)
  if (input.category_key !== undefined) patch.category_key = cleanText(input.category_key, 80)

  const ratings: [string, readonly string[], string][] = [
    ['likelihood_key', LIKELIHOOD_KEYS, 'initial likelihood'],
    ['severity_key', SEVERITY_KEYS, 'initial severity'],
    ['residual_likelihood_key', LIKELIHOOD_KEYS, 'residual likelihood'],
    ['residual_severity_key', SEVERITY_KEYS, 'residual severity']
  ]

  for (const [field, keys, label] of ratings) {
    const r = ratingKey(input[field], keys, label)

    if ('error' in r) return { error: r.error }
    if (!('skip' in r)) patch[field] = r.value
  }


  // Scores are never accepted from the client: the database computes them from the rating keys.
  return { patch }
}

export const addJsaHazard = async (actor: JsaActor, stepId: string, input: Record<string, unknown>) => {
  const parent = await stepParent(actor, stepId)

  if (!parent.ok) return parent
  const built = hazardPatch(input)

  if ('error' in built) return fail(built.error!)
  if (!built.patch.hazard_description) return fail('Hazard description is required.')
  const { count } = await db().from('forge_jsa_hazards').select('id', { count: 'exact', head: true }).eq('organization_id', actor.organizationId).eq('step_id', stepId)

  const { data, error } = await db()
    .from('forge_jsa_hazards')
    .insert({
      organization_id: actor.organizationId,
      jsa_id: parent.jsa.id,
      step_id: stepId,
      ...built.patch,
      sort_order: ((count || 0) + 1) * 10,
      assessed_by: actor.userId,
      created_by: actor.userId
    })
    .select('*')
    .single()

  if (error) return pgError(error)!
  await bump(actor, parent.jsa)
  
return { ok: true as const, hazard: data }
}

const hazardParent = async (actor: JsaActor, hazardId: string) => {
  const hazard = await childOf(actor, 'forge_jsa_hazards', hazardId)

  if (!hazard) return fail('Hazard not found.', 404)
  const loaded = await loadEditable(actor, hazard.jsa_id)

  if (!loaded.ok) return loaded
  
return { ok: true as const, hazard, jsa: loaded.jsa }
}

export const updateJsaHazard = async (actor: JsaActor, hazardId: string, input: Record<string, unknown>) => {
  const parent = await hazardParent(actor, hazardId)

  if (!parent.ok) return parent
  const built = hazardPatch(input)

  if ('error' in built) return fail(built.error!)

  const { data, error } = await db()
    .from('forge_jsa_hazards')
    .update({ ...built.patch, assessed_by: actor.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', actor.organizationId)
    .eq('id', hazardId)
    .select('*')
    .single()

  if (error) return pgError(error)!
  await bump(actor, parent.jsa)
  
return { ok: true as const, hazard: data }
}

export const deleteJsaHazard = async (actor: JsaActor, hazardId: string) => {
  const parent = await hazardParent(actor, hazardId)

  if (!parent.ok) return parent
  const supabase = db()
  const { error: cErr } = await supabase.from('forge_jsa_controls').delete().eq('organization_id', actor.organizationId).eq('hazard_id', hazardId)

  if (cErr) return pgError(cErr)!
  const { error } = await supabase.from('forge_jsa_hazards').delete().eq('organization_id', actor.organizationId).eq('id', hazardId)

  if (error) return pgError(error)!
  await bump(actor, parent.jsa)
  
return { ok: true as const }
}

const controlPatch = (input: Record<string, unknown>) => {
  const patch: Record<string, unknown> = {}

  if (input.control_type !== undefined) {
    const type = String(input.control_type || '')

    if (!(CONTROL_TYPE_OPTIONS as readonly string[]).includes(type)) return { error: 'Choose a control type.' }
    patch.control_type = type
  }

  if (input.title !== undefined) {
    const title = cleanText(input.title, 300)

    if (!title) return { error: 'Control description is required.' }
    patch.title = title
  }

  if (input.description !== undefined) patch.description = cleanText(input.description)
  if (input.responsible_role !== undefined) patch.responsible_role = cleanText(input.responsible_role, 200)
  if (input.mandatory !== undefined) patch.mandatory = Boolean(input.mandatory)
  if (input.verification_required !== undefined) patch.verification_required = Boolean(input.verification_required)
  if (input.verification_method !== undefined) patch.verification_method = cleanText(input.verification_method, 1000)
  
return { patch }
}

export const addJsaControl = async (actor: JsaActor, hazardId: string, input: Record<string, unknown>) => {
  const parent = await hazardParent(actor, hazardId)

  if (!parent.ok) return parent
  const built = controlPatch({ control_type: 'administrative', ...input })

  if ('error' in built) return fail(built.error!)
  if (!built.patch.title) return fail('Control description is required.')
  if (built.patch.verification_required && !built.patch.verification_method) return fail('Describe how the control is verified.')
  const { count } = await db().from('forge_jsa_controls').select('id', { count: 'exact', head: true }).eq('organization_id', actor.organizationId).eq('hazard_id', hazardId)

  const { data, error } = await db()
    .from('forge_jsa_controls')
    .insert({
      organization_id: actor.organizationId,
      jsa_id: parent.jsa.id,
      hazard_id: hazardId,
      ...built.patch,
      sort_order: ((count || 0) + 1) * 10,
      created_by: actor.userId
    })
    .select('*')
    .single()

  if (error) return pgError(error)!
  await bump(actor, parent.jsa)
  
return { ok: true as const, control: data }
}

const controlParentForEdit = async (actor: JsaActor, controlId: string) => {
  const control = await childOf(actor, 'forge_jsa_controls', controlId)

  if (!control) return fail('Control not found.', 404)
  const loaded = await loadEditable(actor, control.jsa_id)

  if (!loaded.ok) return loaded
  
return { ok: true as const, control, jsa: loaded.jsa }
}

export const updateJsaControl = async (actor: JsaActor, controlId: string, input: Record<string, unknown>) => {
  const parent = await controlParentForEdit(actor, controlId)

  if (!parent.ok) return parent
  const built = controlPatch(input)

  if ('error' in built) return fail(built.error!)
  const { error } = await db().from('forge_jsa_controls').update({ ...built.patch, updated_at: new Date().toISOString() }).eq('organization_id', actor.organizationId).eq('id', controlId)

  if (error) return pgError(error)!
  await bump(actor, parent.jsa)
  
return { ok: true as const }
}

export const deleteJsaControl = async (actor: JsaActor, controlId: string) => {
  const parent = await controlParentForEdit(actor, controlId)

  if (!parent.ok) return parent
  const { error } = await db().from('forge_jsa_controls').delete().eq('organization_id', actor.organizationId).eq('id', controlId)

  if (error) return pgError(error)!
  await bump(actor, parent.jsa)
  
return { ok: true as const }
}

// ------------------------------------------------------------------------------------------------ PPE, permits, references

export const addJsaPpe = async (actor: JsaActor, jsaId: string, input: Record<string, unknown>) => {
  const loaded = await loadEditable(actor, jsaId)

  if (!loaded.ok) return loaded
  const typeKey = cleanText(input.ppe_type_key, 80)
  let label = cleanText(input.label, 200)

  if (typeKey) {
    const { data: type } = await db()
      .from('forge_jsa_ppe_types')
      .select('ppe_key, label')
      .eq('ppe_key', typeKey)
      .or('organization_id.is.null,organization_id.eq.' + actor.organizationId)
      .limit(1)
      .maybeSingle()

    if (!type) return fail('Unknown PPE type.')
    label = label || type.label
  }

  if (!label) return fail('Choose a PPE type or describe the PPE.')
  const required = input.required === undefined ? true : Boolean(input.required)
  const conditional = cleanText(input.conditional_requirement, 1000)

  if (!required && !conditional) return fail('Conditional PPE needs the condition that requires it.')
  const { count } = await db().from('forge_jsa_ppe_items').select('id', { count: 'exact', head: true }).eq('organization_id', actor.organizationId).eq('jsa_id', jsaId)

  const { data, error } = await db()
    .from('forge_jsa_ppe_items')
    .insert({
      organization_id: actor.organizationId,
      jsa_id: jsaId,
      ppe_type_key: typeKey,
      label,
      required,
      conditional_requirement: conditional,
      inspection_requirements: cleanText(input.inspection_requirements, 1000),
      sort_order: ((count || 0) + 1) * 10,
      created_by: actor.userId
    })
    .select('*')
    .single()

  if (error) return pgError(error)!
  await bump(actor, loaded.jsa)
  
return { ok: true as const, ppe: data }
}

const deleteChild = async (actor: JsaActor, table: string, id: string, label: string) => {
  const row = await childOf(actor, table, id)

  if (!row) return fail(label + ' not found.', 404)
  const loaded = await loadEditable(actor, row.jsa_id)

  if (!loaded.ok) return loaded
  const { error } = await db().from(table).delete().eq('organization_id', actor.organizationId).eq('id', id)

  if (error) return pgError(error)!
  await bump(actor, loaded.jsa)
  
return { ok: true as const }
}

export const deleteJsaPpe = (actor: JsaActor, id: string) => deleteChild(actor, 'forge_jsa_ppe_items', id, 'PPE item')
export const deleteJsaPermit = (actor: JsaActor, id: string) => deleteChild(actor, 'forge_jsa_permit_requirements', id, 'Permit requirement')
export const deleteJsaReference = (actor: JsaActor, id: string) => deleteChild(actor, 'forge_jsa_regulatory_references', id, 'Reference')

export const JSA_PERMIT_TYPES = [
  { key: 'confined_space', label: 'Permit-required confined space entry' },
  { key: 'hot_work', label: 'Hot work' },
  { key: 'lockout_tagout', label: 'Lockout/tagout (energy control)' },
  { key: 'working_at_heights', label: 'Working at heights' },
  { key: 'electrical', label: 'Energized electrical work' },
  { key: 'excavation', label: 'Excavation' },
  { key: 'line_break', label: 'Line break' },
  { key: 'bin_entry', label: 'Bin / silo entry' },
  { key: 'fumigation', label: 'Fumigation permit / plan' },
  { key: 'critical_lift', label: 'Lift plan' },
  { key: 'other', label: 'Other site permit' }
] as const

export const addJsaPermit = async (actor: JsaActor, jsaId: string, input: Record<string, unknown>) => {
  const loaded = await loadEditable(actor, jsaId)

  if (!loaded.ok) return loaded
  const type = String(input.permit_type_key || '')

  if (!JSA_PERMIT_TYPES.some(p => p.key === type)) return fail('Choose a permit type.')
  const required = input.required === undefined ? true : Boolean(input.required)
  const conditional = cleanText(input.conditional_requirement, 1000)

  if (!required && !conditional) return fail('A conditional permit needs the condition that requires it.')
  const verification = cleanText(input.verification_requirements, 2000)

  if (required && !verification) return fail('Describe how the permit is verified before work starts.')
  const { count } = await db().from('forge_jsa_permit_requirements').select('id', { count: 'exact', head: true }).eq('organization_id', actor.organizationId).eq('jsa_id', jsaId)

  const { data, error } = await db()
    .from('forge_jsa_permit_requirements')
    .insert({
      organization_id: actor.organizationId,
      jsa_id: jsaId,
      permit_type_key: type,
      required,
      conditional_requirement: conditional,
      verification_requirements: verification,
      sort_order: ((count || 0) + 1) * 10,
      created_by: actor.userId
    })
    .select('*')
    .single()

  if (error) return pgError(error)!
  await bump(actor, loaded.jsa)
  
return { ok: true as const, permit: data }
}

export const addJsaReference = async (actor: JsaActor, jsaId: string, input: Record<string, unknown>) => {
  const loaded = await loadEditable(actor, jsaId)

  if (!loaded.ok) return loaded
  let row: Record<string, unknown>
  const libraryId = cleanText(input.library_id)

  if (libraryId) {
    if (!isUuid(libraryId)) return fail('Reference not found.', 404)

    const { data: lib } = await db()
      .from('forge_jsa_regulatory_library')
      .select('*')
      .eq('id', libraryId)
      .or('organization_id.is.null,organization_id.eq.' + actor.organizationId)
      .maybeSingle()

    if (!lib) return fail('Reference not found.', 404)
    row = {
      library_id: lib.id,
      regulatory_authority: lib.regulatory_authority,
      standard_number: lib.standard_number,
      section_number: cleanText(input.section_number, 100) ?? lib.section_number,
      edition: lib.edition,
      applicability: cleanText(input.applicability, 2000) ?? lib.applicability,
      facility_scope: lib.facility_scope,
      description: lib.title,
      source_url: lib.source_url,
      verified_date: lib.verified_date
    }
  } else {
    const authority = cleanText(input.regulatory_authority, 100)
    const standard = cleanText(input.standard_number, 100)

    if (!authority || !standard) return fail('Authority and standard number are required.')
    const url = cleanText(input.source_url, 500)

    if (url && !/^https:\/\//.test(url)) return fail('Source URL must start with https://.')
    row = {
      library_id: null,
      regulatory_authority: authority,
      standard_number: standard,
      section_number: cleanText(input.section_number, 100),
      edition: cleanText(input.edition, 100),
      applicability: cleanText(input.applicability, 2000),
      facility_scope: 'verify',
      description: cleanText(input.description, 2000),
      source_url: url,

      // A custom reference is unverified until a person records the verification date in the library.
      verified_date: null
    }
  }

  const { count } = await db().from('forge_jsa_regulatory_references').select('id', { count: 'exact', head: true }).eq('organization_id', actor.organizationId).eq('jsa_id', jsaId)

  const { data, error } = await db()
    .from('forge_jsa_regulatory_references')
    .insert({ organization_id: actor.organizationId, jsa_id: jsaId, ...row, sort_order: ((count || 0) + 1) * 10, created_by: actor.userId })
    .select('*')
    .single()

  if (error) return pgError(error)!
  await bump(actor, loaded.jsa)
  
return { ok: true as const, reference: data }
}

// ------------------------------------------------------------------------------------------------ site validation

export const updateValidationItem = async (
  actor: JsaActor,
  jsaId: string,
  input: { key: unknown; status: unknown; notes?: unknown }
) => {
  const loaded = await loadValidating(actor, jsaId)

  if (!loaded.ok) return loaded
  const key = String(input.key || '')

  if (!VALIDATION_CHECKLIST_ITEMS.some(i => i.key === key)) return fail('Unknown validation item.')
  const status = String(input.status || '')

  if (!(VALIDATION_ITEM_STATUSES as readonly string[]).includes(status)) return fail('Invalid validation status.')
  const notes = cleanText(input.notes, 2000)

  if (status === 'not_applicable' && !notes) return fail('Explain why this item does not apply.')

  const checklist = { ...(loaded.jsa.site_validation_checklist || {}) }

  checklist[key] = { status, notes, completed_by: status === 'pending' ? null : actor.userId, completed_at: status === 'pending' ? null : new Date().toISOString() }

  const { error } = await db()
    .from('forge_jsas')
    .update({ site_validation_checklist: checklist, row_version: Number(loaded.jsa.row_version) + 1, updated_by: actor.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', actor.organizationId)
    .eq('id', jsaId)
    .eq('row_version', loaded.jsa.row_version)

  if (error) return pgError(error)!
  await activity(actor, jsaId, 'validation', 'Site validation: ' + key.replace(/_/g, ' ') + ' marked ' + status.replace(/_/g, ' ') + '.')
  
return { ok: true as const }
}

export const updateValidationEvidence = async (actor: JsaActor, jsaId: string, evidence: unknown) => {
  const loaded = await loadValidating(actor, jsaId)

  if (!loaded.ok) return loaded

  const { error } = await db()
    .from('forge_jsas')
    .update({ validation_evidence: cleanText(evidence, 8000), row_version: Number(loaded.jsa.row_version) + 1, updated_by: actor.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', actor.organizationId)
    .eq('id', jsaId)
    .eq('row_version', loaded.jsa.row_version)

  if (error) return pgError(error)!
  
return { ok: true as const }
}

/** Records the site-validated residual risk of a hazard (the score itself is computed by the database). */
export const setValidatedRisk = async (actor: JsaActor, hazardId: string, input: Record<string, unknown>) => {
  const hazard = await childOf(actor, 'forge_jsa_hazards', hazardId)

  if (!hazard) return fail('Hazard not found.', 404)
  const loaded = await loadValidating(actor, hazard.jsa_id)

  if (!loaded.ok) return loaded
  const l = ratingKey(input.validated_likelihood_key, LIKELIHOOD_KEYS, 'validated likelihood')
  const s = ratingKey(input.validated_severity_key, SEVERITY_KEYS, 'validated severity')

  if ('error' in l) return fail(l.error!)
  if ('error' in s) return fail(s.error!)

  const patch: Record<string, unknown> = {
    validation_notes: cleanText(input.validation_notes, 2000),
    validated_by: actor.userId,
    validated_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  }

  if (!('skip' in l)) patch.validated_likelihood_key = l.value
  if (!('skip' in s)) patch.validated_severity_key = s.value
  const { data, error } = await db().from('forge_jsa_hazards').update(patch).eq('organization_id', actor.organizationId).eq('id', hazardId).select('*').single()

  if (error) return pgError(error)!
  
return { ok: true as const, hazard: data }
}

export const verifyJsaControl = async (actor: JsaActor, controlId: string, input: { control_status: unknown; verification_notes?: unknown }) => {
  const control = await childOf(actor, 'forge_jsa_controls', controlId)

  if (!control) return fail('Control not found.', 404)
  const loaded = await loadValidating(actor, control.jsa_id)

  if (!loaded.ok) return loaded
  const status = String(input.control_status || '')

  if (!['proposed', 'verified', 'not_verified', 'not_applicable'].includes(status)) return fail('Invalid control status.')
  const notes = cleanText(input.verification_notes, 2000)

  if ((status === 'not_applicable' || status === 'not_verified') && !notes) return fail('Add a note explaining the result.')
  if (status === 'not_applicable' && control.mandatory) return fail('A mandatory safeguard cannot be marked not applicable; return the JSA for changes instead.')

  const { error } = await db()
    .from('forge_jsa_controls')
    .update({
      control_status: status,
      verification_notes: notes,
      verified_by: status === 'proposed' ? null : actor.userId,
      verified_at: status === 'proposed' ? null : new Date().toISOString(),
      updated_at: new Date().toISOString()
    })
    .eq('organization_id', actor.organizationId)
    .eq('id', controlId)

  if (error) return pgError(error)!
  
return { ok: true as const }
}

// ------------------------------------------------------------------------------------------------ lifecycle

export const signatureReference = (parts: Parameters<typeof signaturePayload>[0]) =>
  'sha256:' + createHash('sha256').update(signaturePayload(parts)).digest('hex')

/** Records a signed (or commented) review decision for a stage and moves the JSA atomically. */
export const recordJsaReviewDecision = async (
  actor: JsaActor,
  jsaId: string,
  input: {
    stage: unknown
    decision: unknown
    comments?: unknown
    signatureName?: unknown
    signatureMethod?: unknown
    signatureData?: unknown
    expectedRowVersion: unknown
  }
) => {
  const settings = await getJsaSettings(actor.organizationId)
  const stage = String(input.stage || '')
  const builtIn = stage in REVIEW_STAGE_PERMISSION
  const permission = builtIn ? REVIEW_STAGE_PERMISSION[stage as ReviewStage] : 'jsa_jha.approve'
  const loaded = await loadJsaForActor(actor, jsaId, permission)

  if (!loaded.ok) return loaded
  const jsa = loaded.jsa

  const decision = {
    stage,
    decision: String(input.decision || ''),
    comments: cleanText(input.comments, 4000),
    signatureName: cleanText(input.signatureName, 200),
    signatureMethod: cleanText(input.signatureMethod, 40),
    signatureData: typeof input.signatureData === 'string' && input.signatureData ? input.signatureData : null
  }

  const invalid = validateDecisionInput(decision, settings.additional_approval_stages)

  if (invalid) return fail(invalid)

  if (decision.signatureData && (decision.signatureData.length > MAX_SIGNATURE_DATA || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(decision.signatureData))) {
    return fail('The signature image is invalid.')
  }

  const rowVersion = Number(input.expectedRowVersion)

  if (!Number.isFinite(rowVersion) || rowVersion !== Number(jsa.row_version)) return fail('This JSA changed after you opened it. Refresh before continuing.', 409, true)

  // Segregation of duties: the author of a revision does not approve it.
  if (decision.decision === 'approved' && jsa.created_by === actor.userId && stage === 'safety_manager_review') {
    return fail('The author of a JSA revision cannot give the final approval.', 403)
  }

  const signed = decision.decision === 'approved' || decision.decision === 'validated'
  const signedAt = new Date().toISOString()

  const reference = signed
    ? signatureReference({
        organizationId: actor.organizationId,
        jsaId,
        rowVersion,
        stage,
        decision: decision.decision,
        signerUserId: actor.userId,
        signatureName: decision.signatureName || '',
        signedAt
      })
    : null

  const { data, error } = await db().rpc('forge_jsa_record_review_decision', {
    p_organization_id: actor.organizationId,
    p_jsa_id: jsaId,
    p_actor_user_id: actor.userId,
    p_stage: stage,
    p_decision: decision.decision,
    p_comments: decision.comments,
    p_signature_method: signed ? decision.signatureMethod : null,
    p_signature_name: signed ? decision.signatureName : null,
    p_signature_data: signed ? decision.signatureData : null,
    p_signature_reference: reference,
    p_expected_row_version: rowVersion
  })

  if (error) return pgError(error)!
  if (!data?.ok) return fail(data?.error || 'Unable to record the decision.', data?.conflict ? 409 : 400, Boolean(data?.conflict))

  await notifyJsaEvent(actor, { jsa, event: 'review_decision', stage, decision: decision.decision, toStatus: data.status, comments: decision.comments }).catch(() => undefined)
  
return { ok: true as const, status: data.status as string, approvalId: data.approval_id as string, signatureReference: reference }
}

const LIFECYCLE_PERMISSIONS: Record<string, string> = {
  submit: 'jsa_jha.submit',
  resubmit: 'jsa_jha.submit',
  activate: 'jsa_jha.publish',
  suspend: 'jsa_jha.publish',
  reinstate: 'jsa_jha.publish',
  retire_from_active: 'jsa_jha.archive',
  retire_from_approved: 'jsa_jha.archive',
  retire_from_superseded: 'jsa_jha.archive',
  archive_rejected: 'jsa_jha.archive',
  archive_retired: 'jsa_jha.archive',
  archive_superseded: 'jsa_jha.archive'
}

/** Submit, publish (activate), suspend, reinstate, retire or archive through the atomic workflow RPCs. */
export const transitionJsaLifecycle = async (
  actor: JsaActor,
  jsaId: string,
  transitionKey: string,
  input: { comment?: unknown; expectedRowVersion?: unknown } = {}
) => {
  const permission = LIFECYCLE_PERMISSIONS[transitionKey]

  if (!permission) return fail('Unknown action.', 400)
  const loaded = await loadJsaForActor(actor, jsaId, permission)

  if (!loaded.ok) return loaded
  const comment = cleanText(input.comment, 2000)

  if (transitionKey === 'suspend' && !comment) return fail('Give the reason for suspending this JSA.')

  const result = await performJsaTransition({
    organizationId: actor.organizationId,
    jsaId,
    transitionKey,
    actorUserId: actor.userId,
    comment,
    expectedRowVersion: input.expectedRowVersion == null ? null : Number(input.expectedRowVersion),
    userPermissionKeys: [...actor.permissions.keys()]
  })

  if (!('ok' in result) || !result.ok) {
    const failure = result as { error: string; conflict?: boolean }

    
return fail(failure.error.replace(/^JSA_[A-Z_]+: /, ''), failure.conflict ? 409 : 400, Boolean(failure.conflict))
  }

  if (transitionKey === 'suspend' && comment) {
    // The reason lives on the revision for field users; status timestamps are set by the lifecycle guard.
    await db().from('forge_jsa_activity').insert({
      organization_id: actor.organizationId,
      jsa_id: jsaId,
      activity_type: 'suspended',
      message: 'Suspended: ' + comment.slice(0, 400),
      actor_user_id: actor.userId,
      metadata: { reason: comment }
    })
  }

  await notifyJsaEvent(actor, { jsa: loaded.jsa, event: transitionKey, toStatus: result.status, comments: comment }).catch(() => undefined)
  
return { ok: true as const, status: result.status, rowVersion: result.rowVersion }
}

// ------------------------------------------------------------------------------------------------ assignments and acknowledgments

export const assignJsa = async (
  actor: JsaActor,
  jsaId: string,
  input: { personnelIds: unknown; dueDate?: unknown; notes?: unknown }
) => {
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.assign')

  if (!loaded.ok) return loaded
  const rootId = loaded.jsa.parent_jsa_id || loaded.jsa.id
  const ids = Array.isArray(input.personnelIds) ? [...new Set(input.personnelIds.map(String))] : []

  if (!ids.length) return fail('Choose at least one employee.')
  if (ids.length > 500) return fail('Assign at most 500 employees at a time.')
  if (!(await sameTenant(actor, 'forge_personnel', ids))) return fail('One or more employees are not in this organization.')
  const dueDate = cleanText(input.dueDate, 10)

  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return fail('Invalid due date.')

  const { data: open } = await db()
    .from('forge_jsa_assignments')
    .select('personnel_id')
    .eq('organization_id', actor.organizationId)
    .eq('root_jsa_id', rootId)
    .eq('completion_status', 'assigned')

  const already = new Set((open || []).map((a: any) => a.personnel_id))

  const rows = ids
    .filter(id => !already.has(id))
    .map(personnel_id => ({
      organization_id: actor.organizationId,
      root_jsa_id: rootId,
      personnel_id,
      assigned_by: actor.userId,
      due_date: dueDate,
      notes: cleanText(input.notes, 1000)
    }))

  if (rows.length) {
    const { error } = await db().from('forge_jsa_assignments').insert(rows)

    if (error) return pgError(error)!
  }

  await activity(actor, rootId, 'assigned', rows.length + ' employee(s) assigned.', { personnel_ids: rows.map(r => r.personnel_id) })
  await notifyJsaEvent(actor, { jsa: loaded.jsa, event: 'assigned', personnelIds: rows.map(r => r.personnel_id), dueDate }).catch(() => undefined)
  
return { ok: true as const, assigned: rows.length, skipped: ids.length - rows.length }
}

export const cancelJsaAssignment = async (actor: JsaActor, assignmentId: string) => {
  if (!can(actor, 'jsa_jha.assign')) return fail('You do not have permission to manage assignments.', 403)
  const assignment = await childOf(actor, 'forge_jsa_assignments', assignmentId)

  if (!assignment || assignment.completion_status !== 'assigned') return fail('Assignment not found.', 404)
  const loaded = await loadJsaForActor(actor, assignment.root_jsa_id, 'jsa_jha.assign')

  if (!loaded.ok) return loaded

  const { error } = await db()
    .from('forge_jsa_assignments')
    .update({ completion_status: 'canceled', canceled_at: new Date().toISOString(), canceled_by: actor.userId })
    .eq('organization_id', actor.organizationId)
    .eq('id', assignmentId)

  if (error) return pgError(error)!
  
return { ok: true as const }
}

/** The signed-in employee acknowledges the current active revision. */
export const acknowledgeJsa = async (
  actor: JsaActor,
  jsaId: string,
  input: { signatureName: unknown; signatureMethod?: unknown; signatureData?: unknown; accepted: unknown }
) => {
  if (!can(actor, 'jsa_jha.acknowledge')) return fail('You do not have permission to acknowledge JSAs.', 403)
  if (!isUuid(jsaId)) return fail('JSA not found.', 404)
  const { data: jsa } = await db().from('forge_jsas').select('*').eq('organization_id', actor.organizationId).eq('id', jsaId).maybeSingle()

  if (!jsa) return fail('JSA not found.', 404)
  if (!jsa.authorized_for_field_use) return fail('Only the active, site-validated revision can be acknowledged.', 409)

  const person = await actorPersonnel(actor)

  if (!person) return fail('Your user is not linked to an employee record in this organization.', 409)
  const rootId = jsa.parent_jsa_id || jsa.id

  // An employee acknowledges JSAs assigned to them; anyone with organization-wide acknowledge rights may also
  // acknowledge an active JSA they were not assigned.
  const { data: assignment } = await db()
    .from('forge_jsa_assignments')
    .select('id')
    .eq('organization_id', actor.organizationId)
    .eq('root_jsa_id', rootId)
    .eq('personnel_id', person.id)
    .eq('completion_status', 'assigned')
    .maybeSingle()

  if (!assignment && actor.permissions.get('jsa_jha.acknowledge') !== 'organization') {
    return fail('This JSA is not assigned to you.', 403)
  }

  if (input.accepted !== true && input.accepted !== 'true' && input.accepted !== 'on') return fail('Confirm the acknowledgment statement.')
  const name = cleanText(input.signatureName, 200)

  if (!name || name.length < 2) return fail('Type your full name to sign.')
  const method = String(input.signatureMethod || 'typed_name')

  if (!['typed_name', 'drawn', 'click_confirm'].includes(method)) return fail('Invalid signature method.')
  const data = typeof input.signatureData === 'string' && input.signatureData ? input.signatureData : null

  if (method === 'drawn' && !data) return fail('Draw your signature to sign.')
  if (data && (data.length > MAX_SIGNATURE_DATA || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data))) return fail('The signature image is invalid.')

  const settings = await getJsaSettings(actor.organizationId)
  const signedAt = new Date().toISOString()

  const reference = signatureReference({
    organizationId: actor.organizationId,
    jsaId,
    rowVersion: jsa.row_version,
    stage: 'acknowledgment',
    decision: 'acknowledged',
    signerUserId: actor.userId,
    signatureName: name,
    signedAt
  })

  const { data: ack, error } = await db()
    .from('forge_jsa_acknowledgments')
    .insert({
      organization_id: actor.organizationId,
      jsa_id: jsaId,
      root_jsa_id: rootId,
      personnel_id: person.id,
      user_id: actor.userId,
      acknowledgment_statement: settings.acknowledgment_statement,
      acknowledged_at: signedAt,
      signature_method: method,
      signature_name: name,
      signature_data: data,
      signature_reference: reference,
      completion_status: 'completed'
    })
    .select('id')
    .single()

  if (error) {
    if ((error as any).code === '23505') return fail('You have already acknowledged this revision.', 409)
    
return pgError(error)!
  }

  await activity(actor, jsaId, 'acknowledged', name + ' acknowledged revision ' + jsa.revision_label + '.')
  
return { ok: true as const, acknowledgmentId: ack.id as string, signatureReference: reference }
}

/** Assignment x current revision acknowledgment matrix for the JSAs the actor may assign. */
export const listAcknowledgmentStatus = async (actor: JsaActor, filters: { rootJsaId?: string | null; status?: string | null } = {}) => {
  if (!can(actor, 'jsa_jha.assign') && !can(actor, 'jsa_jha.analytics_view')) return fail('You do not have permission to view acknowledgments.', 403)
  const permission = can(actor, 'jsa_jha.assign') ? 'jsa_jha.assign' : 'jsa_jha.analytics_view'
  const supabase = db()
  const org = actor.organizationId

  let roots = supabase.from('forge_jsas').select('id, jsa_number, title, active_version_id, location_id, division_id, created_by').eq('organization_id', org).is('parent_jsa_id', null).is('archived_at', null)

  if (filters.rootJsaId && isUuid(filters.rootJsaId)) roots = roots.eq('id', filters.rootJsaId)
  roots = (await jsaScopeFilter(actor, permission))(roots)
  const { data: rootRows, error } = await selectAllPages<any>((from, to) => roots.order('jsa_number').range(from, to))

  if (error) return fail(error.message, 500)
  const rootById = new Map<string, any>((rootRows || []).map((r: any) => [r.id, r]))
  const rootIds = [...rootById.keys()]

  const { data: assignments } = await selectInChunks<any>(rootIds, chunk =>
    supabase.from('forge_jsa_assignments').select('id, root_jsa_id, personnel_id, due_date, completion_status, assigned_at').eq('organization_id', org).eq('completion_status', 'assigned').in('root_jsa_id', chunk)
  )

  const { data: acks } = await selectInChunks<any>(rootIds, chunk =>
    supabase.from('forge_jsa_acknowledgments').select('id, root_jsa_id, jsa_id, personnel_id, acknowledged_at, signature_name').eq('organization_id', org).in('root_jsa_id', chunk)
  )

  const personnelIds = [...new Set((assignments || []).map((a: any) => a.personnel_id))]

  const { data: people } = await selectInChunks<any>(personnelIds, chunk =>
    supabase.from('forge_personnel').select('id, first_name, last_name, employee_number').eq('organization_id', org).in('id', chunk)
  )

  const personById = new Map<string, any>((people || []).map((p: any) => [p.id, p]))
  const today = new Date().toISOString().slice(0, 10)

  const rows = (assignments || []).map((a: any) => {
    const root = rootById.get(a.root_jsa_id)
    const mine = (acks || []).filter((k: any) => k.root_jsa_id === a.root_jsa_id)
    const status = acknowledgmentStatus(a, mine, root?.active_version_id ?? null, today)
    const latest = mine.filter((k: any) => k.personnel_id === a.personnel_id).sort((x: any, y: any) => (x.acknowledged_at < y.acknowledged_at ? 1 : -1))[0]
    const person = personById.get(a.personnel_id)

    
return {
      assignmentId: a.id,
      rootJsaId: a.root_jsa_id,
      jsaNumber: root?.jsa_number,
      jsaTitle: root?.title,
      currentRevisionId: root?.active_version_id ?? null,
      personnelId: a.personnel_id,
      employee: person ? [person.first_name, person.last_name].filter(Boolean).join(' ') : 'Unknown employee',
      dueDate: a.due_date,
      status,
      lastAcknowledgedAt: latest?.acknowledged_at ?? null
    }
  })

  return { ok: true as const, rows: filters.status ? rows.filter((r: any) => r.status === filters.status) : rows }
}

/** JSAs assigned to the signed-in employee, with whether the current revision is acknowledged. */
export const listMyAssignedJsas = async (actor: JsaActor) => {
  const person = await actorPersonnel(actor)

  if (!person) return { ok: true as const, linked: false, rows: [] as any[] }
  const supabase = db()
  const org = actor.organizationId

  const { data: assignments } = await supabase
    .from('forge_jsa_assignments')
    .select('id, root_jsa_id, due_date, completion_status, assigned_at')
    .eq('organization_id', org)
    .eq('personnel_id', person.id)
    .eq('completion_status', 'assigned')

  const rootIds = [...new Set<string>((assignments || []).map((a: any) => a.root_jsa_id))]

  const { data: roots } = await selectInChunks<any>(rootIds, chunk =>
    supabase.from('forge_jsas').select('id, jsa_number, title, active_version_id').eq('organization_id', org).in('id', chunk)
  )

  const activeIds = (roots || []).map((r: any) => r.active_version_id).filter(Boolean)

  const { data: active } = await selectInChunks<any>(activeIds, chunk =>
    supabase.from('forge_jsas').select('id, revision_label, status, authorized_for_field_use, work_area, location_id, suspended_at').eq('organization_id', org).in('id', chunk)
  )

  const { data: acks } = await supabase.from('forge_jsa_acknowledgments').select('jsa_id, root_jsa_id, personnel_id, acknowledged_at').eq('organization_id', org).eq('personnel_id', person.id)
  const activeById = new Map<string, any>((active || []).map((r: any) => [r.id, r]))
  const today = new Date().toISOString().slice(0, 10)

  const rows = (assignments || []).map((a: any) => {
    const root = (roots || []).find((r: any) => r.id === a.root_jsa_id)
    const current = root?.active_version_id ? activeById.get(root.active_version_id) : null
    const mine = (acks || []).filter((k: any) => k.root_jsa_id === a.root_jsa_id)

    
return {
      assignmentId: a.id,
      rootJsaId: a.root_jsa_id,
      jsaNumber: root?.jsa_number,
      title: root?.title,
      currentRevisionId: current?.id ?? null,
      revisionLabel: current?.revision_label ?? null,
      fieldUse: Boolean(current?.authorized_for_field_use),
      dueDate: a.due_date,
      status: acknowledgmentStatus({ personnel_id: person.id, due_date: a.due_date, completion_status: a.completion_status }, mine, current?.id ?? null, today)
    }
  })

  
return { ok: true as const, linked: true, personnelId: person.id, rows }
}

// ------------------------------------------------------------------------------------------------ approval queue

export const listApprovalQueue = async (actor: JsaActor) => {
  const stages = (JSA_REVIEW_STATUSES as readonly ReviewStage[]).filter(stage => can(actor, REVIEW_STAGE_PERMISSION[stage]))

  if (!stages.length && !can(actor, 'jsa_jha.view')) return fail('You do not have permission to view the approval queue.', 403)
  const supabase = db()
  const rows: any[] = []

  for (const stage of JSA_REVIEW_STATUSES as readonly ReviewStage[]) {
    const permission = can(actor, REVIEW_STAGE_PERMISSION[stage]) ? REVIEW_STAGE_PERMISSION[stage] : 'jsa_jha.view'

    if (!can(actor, permission)) continue
    let query = supabase
      .from('forge_jsas')
      .select('id, jsa_number, title, status, revision_label, location_id, division_id, created_by, submitted_at, row_version, validation_status, review_cycle')
      .eq('organization_id', actor.organizationId)
      .eq('status', stage)
      .is('archived_at', null)

    query = (await jsaScopeFilter(actor, permission))(query)
    const { data, error } = await query.order('submitted_at', { ascending: true }).limit(500)

    if (error) return fail(error.message, 500)
    for (const row of data || []) rows.push({ ...row, stage, canDecide: can(actor, REVIEW_STAGE_PERMISSION[stage]) })
  }

  
return { ok: true as const, rows }
}

// ------------------------------------------------------------------------------------------------ dashboard analytics

export type JsaDashboardFilters = {
  locationId?: string | null
  departmentId?: string | null
  workAreaId?: string | null
  equipmentId?: string | null
  category?: string | null
  riskLevel?: string | null
  status?: string | null
  personnelId?: string | null
  from?: string | null
  to?: string | null
}

const STATUS_GROUPS = {
  approved: ['approved', 'active'],
  draft: ['draft', 'changes_requested'],
  pending: ['site_validation', 'supervisor_review', 'safety_manager_review', 'in_review']
}

const bandOf = (h: any): RiskBandKey | null => (h.validated_band_key || h.residual_band_key || null) as RiskBandKey | null

const worse = (a: RiskBandKey | null, b: RiskBandKey | null) => {
  if (!a) return b
  if (!b) return a
  
return RISK_BAND_ORDER.indexOf(b) > RISK_BAND_ORDER.indexOf(a) ? b : a
}

/** All dashboard counts from live, tenant- and scope-filtered data. */
export const getJsaDashboard = async (actor: JsaActor, filters: JsaDashboardFilters = {}) => {
  if (!can(actor, 'jsa_jha.analytics_view')) return fail('You do not have permission to view JSA analytics.', 403)
  const permission = 'jsa_jha.analytics_view'
  const supabase = db()
  const org = actor.organizationId
  const settings = await getJsaSettings(org)

  const ids = [filters.locationId, filters.departmentId, filters.workAreaId, filters.equipmentId, filters.personnelId]

  if (ids.some(id => id && !isUuid(id))) return fail('Invalid filter.')

  let query = supabase
    .from('forge_jsas')
    .select('id, parent_jsa_id, status, location_id, division_id, department_id, work_area_id, equipment_id, template_id, created_by, review_due_at, effective_at, review_frequency_days, updated_at, created_at, authorized_for_field_use')
    .eq('organization_id', org)
    .is('archived_at', null)
    .eq('is_template', false)
    .not('status', 'in', '(superseded,retired,archived)')

  if (filters.locationId) query = query.eq('location_id', filters.locationId)
  if (filters.departmentId) query = query.eq('department_id', filters.departmentId)
  if (filters.workAreaId) query = query.eq('work_area_id', filters.workAreaId)
  if (filters.equipmentId) query = query.eq('equipment_id', filters.equipmentId)
  if (filters.status) query = query.eq('status', filters.status)
  if (filters.from && /^\d{4}-\d{2}-\d{2}$/.test(filters.from)) query = query.gte('updated_at', filters.from)
  if (filters.to && /^\d{4}-\d{2}-\d{2}$/.test(filters.to)) query = query.lte('updated_at', filters.to + 'T23:59:59.999Z')
  query = (await jsaScopeFilter(actor, permission))(query)
  const { data: jsaRows, error } = await selectAllPages<any>((from, to) => query.order('id').range(from, to))

  if (error) return fail(error.message, 500)
  let jsas = jsaRows || []

  if (filters.category) {
    const templateIds = [...new Set(jsas.map((j: any) => j.template_id).filter(Boolean))]
    const { data: templates } = await selectInChunks<any>(templateIds, chunk => supabase.from('forge_jsa_templates').select('id, category_key').in('id', chunk))
    const inCategory = new Set((templates || []).filter((t: any) => t.category_key === filters.category).map((t: any) => t.id))

    jsas = jsas.filter((j: any) => j.template_id && inCategory.has(j.template_id))
  }

  if (filters.personnelId) {
    const { data: assigned } = await supabase.from('forge_jsa_assignments').select('root_jsa_id').eq('organization_id', org).eq('personnel_id', filters.personnelId).eq('completion_status', 'assigned')
    const roots = new Set((assigned || []).map((a: any) => a.root_jsa_id))

    jsas = jsas.filter((j: any) => roots.has(j.parent_jsa_id || j.id))
  }

  const jsaIds = jsas.map((j: any) => j.id)

  const { data: hazards } = await selectInChunks<any>(jsaIds, chunk =>
    supabase.from('forge_jsa_hazards').select('jsa_id, residual_band_key, validated_band_key').eq('organization_id', org).in('jsa_id', chunk)
  )

  const bandByJsa = new Map<string, RiskBandKey | null>()

  for (const h of hazards || []) bandByJsa.set(h.jsa_id, worse(bandByJsa.get(h.jsa_id) ?? null, bandOf(h)))

  if (filters.riskLevel) jsas = jsas.filter((j: any) => bandByJsa.get(j.id) === filters.riskLevel)
  const visibleIds = new Set(jsas.map((j: any) => j.id))
  const now = new Date()
  const reviewOf = (j: any) => reviewState(j.review_due_at, now, settings.review_due_soon_days)

  const rootIds = [...new Set(jsas.map((j: any) => j.parent_jsa_id || j.id))]

  const [assignmentsRes, acksRes, rootsRes, executionsRes, stopRes, linksRes] = await Promise.all([
    selectInChunks<any>(rootIds, chunk => supabase.from('forge_jsa_assignments').select('root_jsa_id, personnel_id, due_date, completion_status').eq('organization_id', org).eq('completion_status', 'assigned').in('root_jsa_id', chunk)),
    selectInChunks<any>(rootIds, chunk => supabase.from('forge_jsa_acknowledgments').select('root_jsa_id, jsa_id, personnel_id').eq('organization_id', org).in('root_jsa_id', chunk)),
    selectInChunks<any>(rootIds, chunk => supabase.from('forge_jsas').select('id, active_version_id').eq('organization_id', org).in('id', chunk)),
    selectInChunks<any>([...visibleIds], chunk => supabase.from('forge_jsa_executions').select('id, jsa_id, status').eq('organization_id', org).in('status', ['planned', 'briefing', 'active']).in('jsa_id', chunk)),
    selectInChunks<any>([...visibleIds], chunk => supabase.from('forge_jsa_stop_work_reports').select('id, jsa_id, status, reported_at').eq('organization_id', org).in('jsa_id', chunk)),
    selectInChunks<any>([...visibleIds], chunk => supabase.from('forge_jsa_corrective_action_links').select('corrective_action_id, jsa_id').eq('organization_id', org).in('jsa_id', chunk))
  ])

  const activeByRoot = new Map<string, string | null>((rootsRes.data || []).map((r: any) => [r.id, r.active_version_id]))
  const today = now.toISOString().slice(0, 10)
  let outstandingAcks = 0

  for (const a of assignmentsRes.data || []) {
    const status = acknowledgmentStatus(a, (acksRes.data || []).filter((k: any) => k.root_jsa_id === a.root_jsa_id), activeByRoot.get(a.root_jsa_id) ?? null, today)

    if (status !== 'acknowledged') outstandingAcks++
  }

  const caIds = [...new Set((linksRes.data || []).map((l: any) => l.corrective_action_id))]

  const { data: cas } = await selectInChunks<any>(caIds, chunk =>
    supabase.from('forge_corrective_actions').select('id, status').eq('organization_id', org).is('archived_at', null).in('id', chunk)
  )

  const inRange = (iso: string | null) =>
    (!filters.from || (iso && iso >= filters.from)) && (!filters.to || (iso && iso.slice(0, 10) <= filters.to))

  const stopReports = (stopRes.data || []).filter((s: any) => inRange(s.reported_at))
  const count = (statuses: string[]) => jsas.filter((j: any) => statuses.includes(j.status)).length
  const bandCount = (band: RiskBandKey) => jsas.filter((j: any) => bandByJsa.get(j.id) === band).length
  const effective = jsas.filter((j: any) => j.status === 'active')

  return {
    ok: true as const,
    generatedAt: now.toISOString(),
    counts: {
      total: jsas.length,
      approved: count(STATUS_GROUPS.approved),
      draft: count(STATUS_GROUPS.draft),
      pendingApproval: count(STATUS_GROUPS.pending),
      expiredReviews: effective.filter((j: any) => reviewOf(j) === 'overdue').length,
      upcomingReviews: effective.filter((j: any) => reviewOf(j) === 'due_soon').length,
      highRisk: bandCount('high'),
      criticalRisk: bandCount('critical'),
      riskNotAssessed: jsas.filter((j: any) => !bandByJsa.get(j.id)).length,
      outstandingAcknowledgments: outstandingAcks,
      activeBriefings: (executionsRes.data || []).length,
      outstandingCorrectiveActions: (cas || []).filter((c: any) => !['closed', 'canceled', 'verified'].includes(c.status)).length,
      stopWorkReports: stopReports.length,
      openStopWorkReports: stopReports.filter((s: any) => s.status === 'open').length
    },
    byStatus: Object.entries(
      jsas.reduce((acc: Record<string, number>, j: any) => ((acc[j.status] = (acc[j.status] || 0) + 1), acc), {})
    ).map(([status, n]) => ({ status, count: n as number })),
    byRisk: [...RISK_BAND_ORDER.map(band => ({ band, count: bandCount(band) })), { band: 'not_assessed', count: jsas.filter((j: any) => !bandByJsa.get(j.id)).length }]
  }
}

// ------------------------------------------------------------------------------------------------ list / create / revise

export const JSA_LIST_COLUMNS =
  'id, jsa_number, title, status, version, revision_label, validation_status, authorized_for_field_use, location_id, department_id, work_area_id, equipment_id, template_code, parent_jsa_id, effective_at, review_due_at, updated_at, row_version'

export const listJsasForActor = async (
  actor: JsaActor,
  filters: { status?: string | null; search?: string | null; locationId?: string | null; departmentId?: string | null; fieldUseOnly?: boolean; from: number; to: number }
) => {
  if (!can(actor, 'jsa_jha.view')) return fail('You do not have permission to view JSAs.', 403)
  let query = db().from('forge_jsas').select(JSA_LIST_COLUMNS, { count: 'exact' }).eq('organization_id', actor.organizationId).is('archived_at', null).eq('is_template', false)

  if (filters.status) query = query.eq('status', filters.status)
  if (filters.fieldUseOnly) query = query.eq('authorized_for_field_use', true)
  if (filters.locationId && isUuid(filters.locationId)) query = query.eq('location_id', filters.locationId)
  if (filters.departmentId && isUuid(filters.departmentId)) query = query.eq('department_id', filters.departmentId)
  const search = cleanText(filters.search, 100)?.replace(/[%,()*]/g, ' ')

  if (search) query = query.or('jsa_number.ilike.%' + search + '%,title.ilike.%' + search + '%,task_name.ilike.%' + search + '%')
  query = (await jsaScopeFilter(actor, 'jsa_jha.view'))(query)
  const { data, error, count } = await query.order('updated_at', { ascending: false }).range(filters.from, filters.to)

  if (error) return fail(error.message, 500)
  
return { ok: true as const, rows: data || [], total: count ?? 0 }
}

export const createBlankJsa = async (actor: JsaActor, input: Record<string, unknown>) => {
  if (!can(actor, 'jsa_jha.create')) return fail('You do not have permission to create JSAs.', 403)
  const title = cleanText(input.title, 300)

  if (!title) return fail('Title is required.')
  const locationId = cleanText(input.location_id)

  if (locationId && !(await sameTenant(actor, 'locations', [locationId]))) return fail('The selected facility is not in this organization.')
  const { createJsa } = await import('@/lib/forgeJsa')

  const created = await createJsa({
    organizationId: actor.organizationId,
    userId: actor.userId,
    input: { title, description: cleanText(input.description), taskName: cleanText(input.task_name, 200), workArea: cleanText(input.work_area, 200), locationId }
  })

  if (!created.ok) return fail(created.error, 400)
  const sections = { ...input }

  delete sections.title
  delete sections.description
  delete sections.task_name
  delete sections.work_area
  delete sections.location_id

  if (Object.keys(sections).length) {
    const updated = await updateJsaSections(actor, created.jsa.id, sections, Number(created.jsa.row_version))

    if (!updated.ok) return { ...updated, jsaId: created.jsa.id }
  }

  
return { ok: true as const, jsaId: created.jsa.id as string, jsaNumber: created.jsa.jsa_number as string }
}

/** Starts a new draft revision of an approved/active/suspended revision; the approved one stays unchanged. */
export const reviseJsa = async (actor: JsaActor, jsaId: string, input: { changeSummary?: unknown }) => {
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.edit')

  if (!loaded.ok) return loaded
  if (!['approved', 'active', 'suspended'].includes(loaded.jsa.status)) return fail('Only an approved, active or suspended revision can be revised.', 409)
  const summary = cleanText(input.changeSummary, 2000)

  if (!summary) return fail('Describe what changes in this revision.')
  const { createRevision } = await import('@/lib/forgeJsa')
  const result = await createRevision({ organizationId: actor.organizationId, userId: actor.userId, jsaId, changeSummary: summary })

  if (!result.ok) return fail(result.error, 409)
  
return { ok: true as const, jsaId: (result as any).jsa?.id as string }
}

export const listJsaRevisions = async (actor: JsaActor, jsaId: string) => {
  const loaded = await loadJsaForActor(actor, jsaId, 'jsa_jha.view')

  if (!loaded.ok) return loaded
  const rootId = loaded.jsa.parent_jsa_id || loaded.jsa.id

  const { data, error } = await db()
    .from('forge_jsas')
    .select('id, version, revision_label, status, validation_status, authorized_for_field_use, effective_at, approved_at, superseded_at, created_at, created_by')
    .eq('organization_id', actor.organizationId)
    .or('id.eq.' + rootId + ',parent_jsa_id.eq.' + rootId)
    .order('version')

  if (error) return fail(error.message, 500)
  
return { ok: true as const, rootId, revisions: data || [] }
}

/** The builder's content operations, one dispatcher shared by the API and the server action. */
export const applyJsaContentOperation = async (actor: JsaActor, jsaId: string, body: any) => {
  const op = String(body.op || '')

  switch (op) {
    case 'update_sections':
      return updateJsaSections(actor, jsaId, body.values || {}, Number(body.expectedRowVersion))
    case 'add_step':
      return addJsaStep(actor, jsaId, body)
    case 'update_step':
      return withinJsa(actor, jsaId, 'forge_jsa_steps', body.stepId, () => updateJsaStep(actor, body.stepId, body))
    case 'delete_step':
      return withinJsa(actor, jsaId, 'forge_jsa_steps', body.stepId, () => deleteJsaStep(actor, body.stepId))
    case 'duplicate_step':
      return withinJsa(actor, jsaId, 'forge_jsa_steps', body.stepId, () => duplicateJsaStep(actor, body.stepId))
    case 'reorder_steps':
      return reorderJsaSteps(actor, jsaId, body.stepIds)
    case 'add_hazard':
      return withinJsa(actor, jsaId, 'forge_jsa_steps', body.stepId, () => addJsaHazard(actor, body.stepId, body.values || {}))
    case 'update_hazard':
      return withinJsa(actor, jsaId, 'forge_jsa_hazards', body.hazardId, () => updateJsaHazard(actor, body.hazardId, body.values || {}))
    case 'delete_hazard':
      return withinJsa(actor, jsaId, 'forge_jsa_hazards', body.hazardId, () => deleteJsaHazard(actor, body.hazardId))
    case 'add_control':
      return withinJsa(actor, jsaId, 'forge_jsa_hazards', body.hazardId, () => addJsaControl(actor, body.hazardId, body.values || {}))
    case 'update_control':
      return withinJsa(actor, jsaId, 'forge_jsa_controls', body.controlId, () => updateJsaControl(actor, body.controlId, body.values || {}))
    case 'delete_control':
      return withinJsa(actor, jsaId, 'forge_jsa_controls', body.controlId, () => deleteJsaControl(actor, body.controlId))
    case 'add_ppe':
      return addJsaPpe(actor, jsaId, body.values || {})
    case 'delete_ppe':
      return withinJsa(actor, jsaId, 'forge_jsa_ppe_items', body.id, () => deleteJsaPpe(actor, body.id))
    case 'add_permit':
      return addJsaPermit(actor, jsaId, body.values || {})
    case 'delete_permit':
      return withinJsa(actor, jsaId, 'forge_jsa_permit_requirements', body.id, () => deleteJsaPermit(actor, body.id))
    case 'add_reference':
      return addJsaReference(actor, jsaId, body.values || {})
    case 'delete_reference':
      return withinJsa(actor, jsaId, 'forge_jsa_regulatory_references', body.id, () => deleteJsaReference(actor, body.id))
    default:
      return fail('Unknown operation.')
  }
}

/** Child ids must belong to the JSA named in the URL. */
const withinJsa = async <T>(actor: JsaActor, jsaId: string, table: string, childId: unknown, run: () => Promise<T>) => {
  const row = typeof childId === 'string' ? await childOf(actor, table, childId) : null

  if (!row || row.jsa_id !== jsaId) return fail('Not found.', 404)
  
return run()
}

export const applyJsaValidationOperation = async (actor: JsaActor, jsaId: string, body: any) => {
  switch (String(body.op || '')) {
    case 'item':
      return updateValidationItem(actor, jsaId, body)
    case 'evidence':
      return updateValidationEvidence(actor, jsaId, body.evidence)
    case 'risk':
      return withinJsa(actor, jsaId, 'forge_jsa_hazards', body.hazardId, () => setValidatedRisk(actor, body.hazardId, body.values || {}))
    case 'control':
      return withinJsa(actor, jsaId, 'forge_jsa_controls', body.controlId, () => verifyJsaControl(actor, body.controlId, body))
    default:
      return fail('Unknown validation operation.')
  }
}
