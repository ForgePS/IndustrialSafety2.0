import type { CraneRights } from '@/lib/forgeCraneAccess'
import { covers } from '@/lib/forgeCraneAccess'
import type { CraneSettings } from '@/lib/forgeCraneRules'
import { liftMath } from '@/lib/forgeCraneRules'

/**
 * Port slice 20: who may do what with a lift plan. A plan's location is its crane's. A plan with no crane yet has no
 * location: its planner (with any planning grant) and company-wide planners may work on it. Approving, sending back and
 * managing a plan with no location need a company-wide grant. The database decides self-approval.
 */
export const liftPlanRights = (rights: CraneRights, plan: { location_id: string | null; planned_by: string | null }) => {
  const canPlan = plan.location_id
    ? covers(rights.plan, plan.location_id)
    : Boolean(rights.plan) && (rights.plan!.locations === null || plan.planned_by === rights.userId)

  return { canPlan, canApprove: covers(rights.approve, plan.location_id), canManage: covers(rights.manage, plan.location_id) }
}

/**
 * The % of capacity and category to show for a plan. Drafts are worked out from their fields (the database stores
 * them when the plan is submitted); later plans show what was stored.
 */
export const liftSummary = (plan: any, settings: CraneSettings) => {
  if (plan.status !== 'draft' && plan.category) {
    return {
      percent: plan.percent_capacity === null || plan.percent_capacity === undefined ? null : Number(plan.percent_capacity),
      category: plan.category as 'standard' | 'critical',
      reasons: (plan.critical_reasons || []) as string[],
      gross: plan.gross_load_lb === null || plan.gross_load_lb === undefined ? null : Number(plan.gross_load_lb)
    }
  }

  const math = liftMath(plan, [], settings)

  return { percent: math.percent, category: math.category, reasons: math.criticalReasons, gross: math.gross }
}

/** Whether the viewer may approve this submitted plan (their own critical plans, or any own plan when self-approval is off, are left out). */
export const approvableBy = (plan: any, userId: string, settings: CraneSettings) => {
  const own = plan.planned_by === userId || plan.submitted_by === userId

  if (!own) return true

  return plan.category !== 'critical' && settings.allow_self_approve_standard
}

const numOrNull = (value: unknown) => (value === null || value === undefined || value === '' ? null : Number(value))

type TandemEvaluation = {
  capacity_lb?: number | null
  percent_capacity?: number | null
  primary_gross_lb?: number | null
  secondary_gross_lb?: number | null
  secondary_capacity_lb?: number | null
  secondary_percent_capacity?: number | null
  tandem_max_percent?: number | null
}

/**
 * The capacity a plan's crane has at its radius: the database's reading (from the chart when one is named) while the
 * plan is a draft, the stored value once submitted.
 */
export const liftCapacity = (plan: any, evaluation: TandemEvaluation | null) =>
  plan.status === 'draft' && evaluation ? numOrNull(evaluation.capacity_lb) : numOrNull(plan.capacity_at_radius_lb)

/**
 * Port slice 20 follow-up: each crane's share, load and % of capacity in a tandem lift (null for a one-crane lift).
 * Drafts use the database's evaluation; submitted and later plans use what was stored when submitted.
 */
export const tandemNumbers = (plan: any, evaluation: TandemEvaluation | null, settings: CraneSettings) => {
  if (!plan.secondary_crane_id) return null
  const share = numOrNull(plan.primary_share_percent) ?? 50
  const live = plan.status === 'draft' && evaluation

  const sides = live
    ? {
        primary: { load: numOrNull(evaluation.primary_gross_lb), capacity: numOrNull(evaluation.capacity_lb), percent: numOrNull(evaluation.percent_capacity) },
        secondary: { load: numOrNull(evaluation.secondary_gross_lb), capacity: numOrNull(evaluation.secondary_capacity_lb), percent: numOrNull(evaluation.secondary_percent_capacity) }
      }
    : {
        primary: { load: numOrNull(plan.primary_gross_lb), capacity: numOrNull(plan.capacity_at_radius_lb), percent: numOrNull(plan.percent_capacity) },
        secondary: { load: numOrNull(plan.secondary_gross_lb), capacity: numOrNull(plan.secondary_capacity_at_radius_lb), percent: numOrNull(plan.secondary_percent_capacity) }
      }

  return {
    limit: (live ? numOrNull(evaluation.tandem_max_percent) : null) ?? settings.tandem_max_percent,
    primary: { share, ...sides.primary },
    secondary: { share: Math.round((100 - share) * 10) / 10, ...sides.secondary }
  }
}
