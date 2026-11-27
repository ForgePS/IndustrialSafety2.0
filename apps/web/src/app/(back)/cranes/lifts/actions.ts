'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { covers, craneRights, craneRpc, loadCrane, loadLiftPlan } from '@/lib/forgeCraneAccess'
import { liftPlanRights } from '@/lib/forgeCraneLifts'
import { notifyLiftPlan } from '@/lib/forgeCraneNotify'
import type { LiftAction } from '@/lib/forgeCraneRules'
import { isUuid, liftActions } from '@/lib/forgeCraneRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Port slice 20: lift plans. Saving (a draft only) and every step check the viewer's rights at the plan's location (its
 * crane's), then call the database workflow functions (forge_lift_plan_save / forge_lift_plan_transition), which work
 * out the load, capacity and category, check the crane, rigging and crew, and refuse a step while any problem remains.
 * For a refused step the database puts the full problem list in `detail`; both are shown as-is.
 */

type Result = { error?: string; detail?: string[]; message?: string; id?: string }

const KEYS = ['cranes.plan', 'cranes.approve', 'cranes.manage', 'cranes.qualify', 'cranes.inspect', 'cranes.view']

const signedIn = async () => {
  for (const key of KEYS) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, rights: await craneRights(organizationId, userId, context.access) }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

const audit = (who: Who, action: string, id: string, afterValue: Record<string, unknown>, beforeValue: Record<string, unknown> | null = null, reason: string | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action: `lift_plan.${action}`, entityType: 'forge_lift_plan', entityId: id, beforeValue, afterValue, reason }).catch(() => {})

const refresh = (id?: string) => {
  revalidatePath('/cranes', 'layout')
  if (id) revalidatePath(`/cranes/lifts/${id}`)
  revalidatePath('/dashboard')
}

const splitDetail = (detail?: string) => (detail ? detail.split('\n').map(line => line.trim()).filter(Boolean) : undefined)

export type LiftPlanValues = Record<string, string | boolean | null | undefined>

export type LiftRiggingValue = { rigging_item_id: string; hitch?: string; sling_angle_deg?: string | number | null; share?: string }

const TEXT_FIELDS = [
  'title',
  'lift_date',
  'load_description',
  'load_weight_lb',
  'weight_source',
  'rigging_weight_lb',
  'deductions_lb',
  'radius_ft',
  'boom_length_ft',
  'capacity_at_radius_lb',
  'crane_configuration',
  'ground_conditions',
  'wind_limit_mph',
  'exclusion_zone',
  'communication',
  'steps',
  'hazards',
  'power_line_distance_ft',
  'power_line_measures',
  'other_critical_reason',
  'crane_id',
  'operator_personnel_id',
  'rigger_personnel_id',
  'signal_personnel_id',
  'director_personnel_id',
  'load_chart_id',
  'personnel_justification',
  'platform_description',
  'platform_rated_capacity_lb',
  'platform_weight_lb',
  'platform_max_occupants',
  'platform_occupants',
  'occupant_weight_lb',
  'platform_gear_weight_lb',
  'proof_test_on',
  'proof_test_load_lb'
]

/** The second crane's side of a tandem lift: sent only when the plan is a tandem lift, otherwise cleared. */
const SECONDARY_FIELDS = [
  'secondary_crane_id',
  'secondary_load_chart_id',
  'secondary_radius_ft',
  'secondary_boom_length_ft',
  'secondary_capacity_at_radius_lb',
  'secondary_deductions_lb',
  'primary_share_percent',
  'secondary_operator_personnel_id'
]

const FLAGS = ['multi_crane', 'personnel_lift', 'over_occupied', 'blind_lift']

/** Create (planId null) or change a draft lift plan with its rigging. Drafts save with details missing. */
export const saveLiftPlan = async (planId: string | null, values: LiftPlanValues, rigging: LiftRiggingValue[]): Promise<Result> => {
  const who = await signedIn()

  if (!who || !who.rights.plan) return { error: 'You do not have permission to plan lifts.' }

  if (planId) {
    const plan = await loadLiftPlan(who.organizationId, who.rights, planId)

    if (!plan) return { error: 'Lift plan not found.' }
    if (!liftPlanRights(who.rights, plan).canPlan) return { error: 'You do not have permission to plan lifts at this location.' }
    if (plan.status !== 'draft') return { error: 'Only a draft lift plan can be changed. Send it back to draft first.' }
  }

  const craneId = typeof values.crane_id === 'string' && values.crane_id ? values.crane_id : null

  if (craneId) {
    if (!isUuid(craneId)) return { error: 'Choose the crane.' }
    const crane = await loadCrane(who.organizationId, who.rights, craneId)

    if (!crane) return { error: 'That crane is not in this company.' }
    if (!covers(who.rights.plan, crane.asset.location_id)) return { error: 'You do not have permission to plan lifts for that crane.' }
  }

  const tandem = values.tandem === true
  const secondaryId = tandem && typeof values.secondary_crane_id === 'string' && values.secondary_crane_id ? values.secondary_crane_id : null

  if (secondaryId) {
    if (!isUuid(secondaryId)) return { error: 'Choose the second crane.' }
    if (secondaryId === craneId) return { error: 'The second crane must be a different crane.' }
    if (!(await loadCrane(who.organizationId, who.rights, secondaryId))) return { error: 'That crane is not in this company.' }
  }

  const data: Record<string, unknown> = {}

  for (const key of [...TEXT_FIELDS, ...SECONDARY_FIELDS]) {
    const value = values[key]

    data[key] = typeof value === 'string' ? value.trim() : ''
  }

  // Not a tandem lift: clear the second crane's side so nothing stale is saved.
  if (!secondaryId) for (const key of SECONDARY_FIELDS) data[key] = ''

  for (const key of FLAGS) data[key] = values[key] === true

  // A tandem lift is always a multi-crane lift (the database also forces it once the second crane is named).
  if (tandem) data.multi_crane = true

  if (!String(data.title || '')) return { error: 'Give the lift a title.' }

  const lines = (Array.isArray(rigging) ? rigging : [])
    .filter(line => line && isUuid(line.rigging_item_id))
    .map(line => ({
      rigging_item_id: line.rigging_item_id,
      hitch: typeof line.hitch === 'string' ? line.hitch : '',
      sling_angle_deg: line.sling_angle_deg === null || line.sling_angle_deg === undefined || line.sling_angle_deg === '' ? '' : String(line.sling_angle_deg),
      share: line.share === 'full' ? 'full' : 'leg'
    }))

  const { data: id, error, detail } = await craneRpc<string>('forge_lift_plan_save', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_lift_plan_id: planId,
    p_data: data,
    p_rigging: lines
  })

  if (error || !id) return { error: error || 'Something went wrong.', detail: splitDetail(detail) }

  await audit(who, planId ? 'updated' : 'created', id, {
    title: data.title,
    crane_id: craneId,
    load_chart_id: data.load_chart_id || null,
    secondary_crane_id: secondaryId,
    secondary_load_chart_id: data.secondary_load_chart_id || null,
    primary_share_percent: secondaryId ? data.primary_share_percent || '50' : null,
    rigging: lines.length
  })
  refresh(id)

  return { id, message: planId ? 'Lift plan saved.' : 'Lift plan started.' }
}

const MESSAGES: Record<string, string> = {
  submit: 'Submitted for approval.',
  approve: 'Lift plan approved.',
  return: 'Sent back to draft.',
  complete: 'Lift completed.',
  cancel: 'Lift plan canceled.'
}

/** submit / approve / return (with a reason) / complete (with notes) / cancel (with a reason). */
export const transitionLiftPlan = async (planId: string, action: string, note?: string): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to work on lift plans.' }

  const plan = await loadLiftPlan(who.organizationId, who.rights, planId)

  if (!plan) return { error: 'Lift plan not found.' }
  if (!['submit', 'approve', 'return', 'complete', 'cancel'].includes(action)) return { error: 'Unknown action.' }
  if (!liftActions(plan, liftPlanRights(who.rights, plan)).includes(action as LiftAction)) return { error: "You can't do that to this lift plan now. Reload the page." }

  const text = typeof note === 'string' && note.trim() ? note.trim().slice(0, 4000) : null

  if ((action === 'return' || action === 'cancel') && !text) return { error: action === 'return' ? 'Say why the plan is sent back.' : 'Say why the lift is canceled.' }

  const { data, error, detail } = await craneRpc<{ status: string }>('forge_lift_plan_transition', {
    p_organization_id: who.organizationId,
    p_lift_plan_id: plan.id,
    p_actor_user_id: who.userId,
    p_action: action,
    p_note: text
  })

  if (error) return { error, detail: splitDetail(detail) }

  await audit(who, action, plan.id, { status: data?.status }, { status: plan.status }, text)
  await notifyLiftPlan({ organizationId: who.organizationId, planId: plan.id, actorUserId: who.userId, action })
  refresh(plan.id)

  return { message: MESSAGES[action] }
}

const STEP_MESSAGES: Record<string, string> = { meeting: 'Pre-lift meeting recorded.', trial_lift: 'Trial lift recorded.' }

/**
 * A personnel lift's day: record the pre-lift meeting (with who took part and what was covered) or the trial lift with
 * the unoccupied platform, on an approved plan (forge_lift_plan_record_personnel_step). Both are needed to complete it.
 */
export const recordPersonnelStep = async (planId: string, step: string, on: string | null, note: string | null): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to work on lift plans.' }
  if (step !== 'meeting' && step !== 'trial_lift') return { error: 'Unknown step.' }

  const plan = await loadLiftPlan(who.organizationId, who.rights, planId)

  if (!plan) return { error: 'Lift plan not found.' }
  const rights = liftPlanRights(who.rights, plan)

  if (!rights.canPlan && !rights.canApprove) return { error: 'You do not have permission to work on this lift plan.' }

  const date = typeof on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(on) ? on : null
  const text = typeof note === 'string' && note.trim() ? note.trim().slice(0, 2000) : null

  if (step === 'meeting' && !text) return { error: 'Say who took part in the pre-lift meeting and what was covered.' }

  const { error } = await craneRpc('forge_lift_plan_record_personnel_step', {
    p_organization_id: who.organizationId,
    p_lift_plan_id: plan.id,
    p_actor_user_id: who.userId,
    p_step: step,
    p_on: date,
    p_note: text
  })

  if (error) return { error }

  await audit(who, `personnel_${step}`, plan.id, { on: date, note: text })
  refresh(plan.id)

  return { message: STEP_MESSAGES[step] }
}
