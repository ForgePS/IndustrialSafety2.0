'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { CRANE_KEYS, craneRights, craneRpc, loadCrane, loadCraneChart, rightsAt } from '@/lib/forgeCraneAccess'
import { chartDeductionProblems, chartProblems, isUuid } from '@/lib/forgeCraneRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Port slice 20 follow-up: crane load charts. Adding, changing, archiving and restoring a chart needs cranes.manage at
 * the crane's location, checked again here whatever the page showed. The chart's crane always comes from the database
 * (the crane id from the page is only a lookup inside the signed-in person's company), and the writes go through the
 * workflow functions (forge_crane_load_chart_save / _archive), whose errors are plain language and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string }

const NOT_FOUND = "That crane wasn't found, or you can't change it."
const NO_RIGHT = 'Only someone who manages cranes at this location can change its load charts.'

const signedIn = async () => {
  for (const key of Object.values(CRANE_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, rights: await craneRights(organizationId, userId, context.access) }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

/** The person and the crane they may manage, or the reason they can't. */
const managedCrane = async (craneId: string) => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  const crane = await loadCrane(who.organizationId, who.rights, craneId)

  if (!crane) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, crane.asset.location_id).manage) return { error: NO_RIGHT }

  return { ...who, crane }
}

const audit = (who: Who, action: string, entityId: string, afterValue: Record<string, unknown> | null, beforeValue: Record<string, unknown> | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType: 'forge_crane_load_chart', entityId, beforeValue, afterValue }).catch(() => {})

const refresh = (craneId: string, assetId: string) => {
  revalidatePath('/cranes', 'layout')
  revalidatePath('/cranes/' + craneId)
  revalidatePath('/assets/' + assetId)
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '')

const decimal = (value: unknown) => (value === null || value === undefined || String(value).trim() === '' ? '' : String(value).trim())

const friendly = (message: string) => (/violates check constraint/.test(message) ? 'Some values are out of range. Check the chart and try again.' : message)

export type LoadChartValues = { name?: string; boom_length_ft?: string; counterweight_lb?: string; outriggers?: string; notes?: string }

export type LoadChartPointValue = { radius_ft?: string | number; capacity_lb?: string | number }

export type LoadChartDeductionValue = { label?: string; weight_lb?: string | number }

/** Add (chartId null) or change a crane's load chart, replacing its points. */
export const saveLoadChart = async (
  craneId: string,
  chartId: string | null,
  values: LoadChartValues,
  points: LoadChartPointValue[],
  deductions: LoadChartDeductionValue[] = []
): Promise<Result> => {
  const loaded = await managedCrane(craneId)

  if ('error' in loaded) return { error: loaded.error }
  const { crane } = loaded

  if (crane.asset.retired_at) return { error: 'This crane is retired.' }

  let before: Record<string, unknown> | null = null

  if (chartId) {
    if (!isUuid(chartId)) return { error: 'Load chart not found.' }
    const chart = await loadCraneChart(loaded.organizationId, chartId)

    if (!chart || chart.crane_id !== crane.id) return { error: 'Load chart not found.' }
    if (chart.archived_at) return { error: 'This load chart is archived. Restore it before changing it.' }
    before = chart as unknown as Record<string, unknown>
  }

  const data = {
    name: text(values?.name, 200),
    boom_length_ft: decimal(values?.boom_length_ft),
    counterweight_lb: decimal(values?.counterweight_lb),
    outriggers: text(values?.outriggers, 200),
    notes: text(values?.notes, 2000)
  }

  if (values?.notes && values.notes.trim().length > 2000) return { error: 'Notes must be 2,000 characters or fewer.' }

  for (const [key, label] of [
    ['boom_length_ft', 'Boom length'],
    ['counterweight_lb', 'Counterweight']
  ] as const) {
    const value = data[key]

    if (value !== '' && (!Number.isFinite(Number(value)) || Number(value) < 0 || (key === 'boom_length_ft' && Number(value) === 0))) return { error: `${label} must be a number above zero.` }
  }

  const rows = (Array.isArray(points) ? points : []).map(point => ({ radius_ft: decimal(point?.radius_ft), capacity_lb: decimal(point?.capacity_lb) }))
  const problems = chartProblems(data.name, rows, { rated_capacity_lb: crane.rated_capacity_lb, max_radius_ft: crane.max_radius_ft === null ? null : Number(crane.max_radius_ft) })

  if (problems.length) return { error: problems[0] }

  const cuts = (Array.isArray(deductions) ? deductions : [])
    .map(item => ({ label: text(item?.label, 100), weight_lb: decimal(item?.weight_lb) }))
    .filter(item => item.label || item.weight_lb)

  const cutProblems = chartDeductionProblems(cuts)

  if (cutProblems.length) return { error: cutProblems[0] }

  const result = await craneRpc<string>('forge_crane_load_chart_save', {
    p_organization_id: loaded.organizationId,
    p_actor_user_id: loaded.userId,
    p_load_chart_id: chartId,
    p_crane_id: crane.id,
    p_data: { ...data, deductions: cuts },
    p_points: rows
  })

  if (result.error || !result.data) return { error: result.error ? friendly(result.error) : 'Unable to save the load chart.' }

  await audit(loaded, chartId ? 'crane_load_chart.updated' : 'crane_load_chart.created', result.data, { crane_id: crane.id, ...data, points: rows, deductions: cuts }, before)
  refresh(crane.id, crane.asset_id)

  return { id: result.data, message: chartId ? 'Load chart saved.' : 'Load chart added.' }
}

/** Archive or restore a load chart. */
export const setLoadChartArchived = async (chartId: string, archived: boolean): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  const chart = await loadCraneChart(who.organizationId, chartId)

  if (!chart) return { error: 'Load chart not found.' }
  const loaded = await managedCrane(chart.crane_id)

  if ('error' in loaded) return { error: loaded.error }

  const result = await craneRpc('forge_crane_load_chart_archive', {
    p_organization_id: loaded.organizationId,
    p_actor_user_id: loaded.userId,
    p_load_chart_id: chart.id,
    p_archive: archived === true
  })

  if (result.error) return { error: result.error }
  await audit(loaded, archived ? 'crane_load_chart.archived' : 'crane_load_chart.restored', chart.id, { archived: archived === true, name: chart.name }, { archived: Boolean(chart.archived_at) })
  refresh(loaded.crane.id, loaded.crane.asset_id)

  return { message: archived ? 'Load chart archived.' : 'Load chart restored.' }
}
