import type { CraneRights } from '@/lib/forgeCraneAccess'
import { companyPersonnel, companyTimeZone, covers, listCranes, listRigging, loadCraneCharts, loadCraneSettings, qualificationIndex } from '@/lib/forgeCraneAccess'
import { crewIndexObject } from '@/lib/forgeCraneCrew'
import type { LoadChart } from '@/lib/forgeCraneRules'
import { CRANE_TYPES, todayIn } from '@/lib/forgeCraneRules'

export type LiftCraneOption = {
  id: string
  label: string
  crane_type: string
  typeLabel: string
  rated_capacity_lb: number
  max_radius_ft: number | null
  boom_length_ft: number | null
  status: string
  periodic_inspected_on: string | null
  locationId: string | null
}

/** A load chart as the lift form needs it (archived ones only when a plan already names them). */
export type LiftChartOption = LoadChart & { boom_length_ft: number | null; counterweight_lb: number | null; outriggers: string | null }

export type LiftRiggingOption = { id: string; tag_number: string; item_type: string; category: string; wll_lb: number; status: string; last_inspected_on: string | null; description: string | null }

const toOption = (crane: Awaited<ReturnType<typeof listCranes>>[number]): LiftCraneOption => ({
  id: crane.id,
  label: `${crane.asset.asset_number} ${crane.asset.name}`.trim(),
  crane_type: crane.crane_type,
  typeLabel: CRANE_TYPES[crane.crane_type] || crane.crane_type,
  rated_capacity_lb: crane.rated_capacity_lb,
  max_radius_ft: crane.max_radius_ft === null ? null : Number(crane.max_radius_ft),
  boom_length_ft: crane.boom_length_ft === null ? null : Number(crane.boom_length_ft),
  status: crane.asset.status,
  periodic_inspected_on: crane.periodic_inspected_on,
  locationId: crane.asset.location_id
})

/**
 * Port slice 20: what the lift plan form needs: the cranes the viewer plans for (not retired), the cranes they can see
 * (for the second crane of a tandem lift), each crane's current load charts (plus any chart already on the plan), the
 * rigging in service they can see (plus anything already on the plan), the people, everyone's qualifications, the
 * settings and today.
 */
export const liftFormData = async (
  organizationId: string,
  rights: CraneRights,
  current?: { craneId: string | null; riggingIds: string[]; chartIds?: (string | null | undefined)[] }
) => {
  const [cranes, rigging, personnel, index, settings, timeZone] = await Promise.all([
    listCranes({ organizationId, rights }),
    listRigging({ organizationId, rights, includeDestroyed: Boolean(current?.riggingIds.length) }),
    companyPersonnel(organizationId),
    qualificationIndex(organizationId),
    loadCraneSettings(organizationId),
    companyTimeZone(organizationId)
  ])

  const keep = new Set(current?.riggingIds || [])
  const onPlan = new Set((current?.chartIds || []).filter(Boolean) as string[])

  const charts = (await loadCraneCharts(organizationId, cranes.map(crane => crane.id), { includeArchived: onPlan.size > 0 }))
    .filter(chart => !chart.archived_at || onPlan.has(chart.id))
    .map(
      (chart): LiftChartOption => ({
        id: chart.id,
        crane_id: chart.crane_id,
        name: chart.name,
        archived_at: chart.archived_at,
        points: chart.points,
        deductions: chart.deductions,
        boom_length_ft: chart.boom_length_ft,
        counterweight_lb: chart.counterweight_lb,
        outriggers: chart.outriggers
      })
    )

  return {
    cranes: cranes.filter(crane => covers(rights.plan, crane.asset.location_id) || crane.id === current?.craneId).map(toOption),
    secondaryCranes: cranes.map(toOption),
    charts,
    rigging: rigging
      .filter(item => item.status === 'in_service' || keep.has(item.id))
      .map(
        (item): LiftRiggingOption => ({
          id: item.id,
          tag_number: item.tag_number,
          item_type: item.item_type,
          category: item.category,
          wll_lb: item.wll_lb,
          status: item.status,
          last_inspected_on: item.last_inspected_on,
          description: item.description
        })
      ),
    people: personnel.map(person => ({ id: person.id, name: person.name, employeeNumber: person.employeeNumber })),
    crew: crewIndexObject(index),
    settings,
    timeZone,
    today: todayIn(timeZone)
  }
}


const str = (value: unknown) => (value === null || value === undefined ? '' : String(value))

const decimal = (value: unknown) => (value === null || value === undefined ? '' : String(Number(value)))

/** A plan's saved values as form values (blank for a new plan). A tandem plan is always multi-crane, so its box starts unchecked and shows its own value again if tandem is turned off. */
export const liftFormValues = (plan: any | null) => ({
  title: str(plan?.title),
  lift_date: str(plan?.lift_date),
  load_description: str(plan?.load_description),
  load_weight_lb: plan?.load_weight_lb === null || plan?.load_weight_lb === undefined ? '' : String(Number(plan.load_weight_lb)),
  weight_source: str(plan?.weight_source),
  rigging_weight_lb: plan?.rigging_weight_lb === null || plan?.rigging_weight_lb === undefined ? '' : String(Number(plan.rigging_weight_lb)),
  deductions_lb: plan?.deductions_lb === null || plan?.deductions_lb === undefined ? '' : String(Number(plan.deductions_lb)),
  crane_id: str(plan?.crane_id),
  radius_ft: plan?.radius_ft === null || plan?.radius_ft === undefined ? '' : String(Number(plan.radius_ft)),
  boom_length_ft: plan?.boom_length_ft === null || plan?.boom_length_ft === undefined ? '' : String(Number(plan.boom_length_ft)),
  capacity_at_radius_lb: plan?.capacity_at_radius_lb === null || plan?.capacity_at_radius_lb === undefined ? '' : String(Number(plan.capacity_at_radius_lb)),
  crane_configuration: str(plan?.crane_configuration),
  ground_conditions: str(plan?.ground_conditions),
  wind_limit_mph: str(plan?.wind_limit_mph),
  exclusion_zone: str(plan?.exclusion_zone),
  communication: str(plan?.communication),
  steps: str(plan?.steps),
  hazards: str(plan?.hazards),
  power_line_distance_ft: plan?.power_line_distance_ft === null || plan?.power_line_distance_ft === undefined ? '' : String(Number(plan.power_line_distance_ft)),
  power_line_measures: str(plan?.power_line_measures),
  other_critical_reason: str(plan?.other_critical_reason),
  multi_crane: Boolean(plan?.multi_crane) && !plan?.secondary_crane_id,
  personnel_lift: Boolean(plan?.personnel_lift),
  over_occupied: Boolean(plan?.over_occupied),
  blind_lift: Boolean(plan?.blind_lift),
  operator_personnel_id: str(plan?.operator_personnel_id),
  rigger_personnel_id: str(plan?.rigger_personnel_id),
  signal_personnel_id: str(plan?.signal_personnel_id),
  director_personnel_id: str(plan?.director_personnel_id),
  load_chart_id: str(plan?.load_chart_id),
  tandem: Boolean(plan?.secondary_crane_id),
  secondary_crane_id: str(plan?.secondary_crane_id),
  secondary_load_chart_id: str(plan?.secondary_load_chart_id),
  secondary_radius_ft: decimal(plan?.secondary_radius_ft),
  secondary_boom_length_ft: decimal(plan?.secondary_boom_length_ft),
  secondary_capacity_at_radius_lb: decimal(plan?.secondary_capacity_at_radius_lb),
  secondary_deductions_lb: decimal(plan?.secondary_deductions_lb),
  primary_share_percent: plan?.secondary_crane_id ? decimal(plan?.primary_share_percent) || '50' : '50',
  secondary_operator_personnel_id: str(plan?.secondary_operator_personnel_id),
  personnel_justification: str(plan?.personnel_justification),
  platform_description: str(plan?.platform_description),
  platform_rated_capacity_lb: decimal(plan?.platform_rated_capacity_lb),
  platform_weight_lb: decimal(plan?.platform_weight_lb),
  platform_max_occupants: decimal(plan?.platform_max_occupants),
  platform_occupants: decimal(plan?.platform_occupants),
  occupant_weight_lb: decimal(plan?.occupant_weight_lb),
  platform_gear_weight_lb: decimal(plan?.platform_gear_weight_lb),
  proof_test_on: str(plan?.proof_test_on),
  proof_test_load_lb: decimal(plan?.proof_test_load_lb)
})

/** A plan's saved rigging lines as form lines. */
export const liftFormLines = (rows: any[]) =>
  rows.map(row => ({
    rigging_item_id: row.rigging_item_id as string,
    hitch: (row.hitch as string) || 'none',
    sling_angle_deg: row.sling_angle_deg === null || row.sling_angle_deg === undefined ? '' : String(row.sling_angle_deg),
    share: (row.share === 'full' ? 'full' : 'leg') as 'leg' | 'full'
  }))
