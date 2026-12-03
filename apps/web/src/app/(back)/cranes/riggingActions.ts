'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { CRANE_KEYS, companyTimeZone, craneRights, craneRpc, loadRigging, personnelForUser, riggingRightsAt } from '@/lib/forgeCraneAccess'
import { criteriaFor, daysBetween, isUuid, riggingCategory, riggingProblems, todayIn } from '@/lib/forgeCraneRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Port slice 20: rigging gear actions. Descriptive fields are written directly (the database guard keeps status and the
 * inspection date out of reach); inspections, removal from service and destruction go through the workflow functions.
 * Inspecting needs cranes.inspect at the item's location; adding, editing, removing and destroying need cranes.manage.
 * Shared gear (no location) is reached only by company-wide grants.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const NOT_FOUND = "That rigging item wasn't found, or you can't change it."
const NO_RIGHT = 'You do not have permission to do that on this rigging item.'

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

const withItem = async (riggingId: string) => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' as const }
  const item = await loadRigging(who.organizationId, who.rights, riggingId)

  if (!item) return { error: NOT_FOUND as string }

  return { ...who, item, at: riggingRightsAt(who.rights, item.location_id) }
}

const audit = (who: Who, action: string, entityId: string, afterValue: Record<string, unknown> | null, beforeValue: Record<string, unknown> | null = null, reason: string | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType: 'forge_rigging_item', entityId, beforeValue, afterValue, reason }).catch(() => {})

const refresh = () => revalidatePath('/cranes', 'layout')

const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const numberOrNull = (value: unknown) => (value === null || value === undefined || String(value).trim() === '' ? null : Number(value))

const DATE = /^\d{4}-\d{2}-\d{2}$/

const dateOrNull = (value: unknown) => (typeof value === 'string' && DATE.test(value) ? value : null)

const log = (who: Who, riggingId: string, action: string, message: string) =>
  craneRpc('forge_crane_log', {
    p_organization_id: who.organizationId,
    p_crane_id: null,
    p_rigging_item_id: riggingId,
    p_qualification_id: null,
    p_lift_plan_id: null,
    p_action: action,
    p_message: message.slice(0, 2000),
    p_actor_user_id: who.userId
  })

/** The database's error in plain words (a duplicate tag in particular). */
const friendly = (message: string, tag: string | null) => {
  if (/forge_rigging_items_tag_idx|duplicate key/i.test(message)) return `Tag ${tag || ''} is already used by another rigging item. Each tag number must be unique.`.replace('  ', ' ')
  if (/violates check constraint/.test(message)) return 'Some values are out of range. Check the form and try again.'

  return message
}

export type RiggingValues = {
  tag_number?: string
  item_type?: string
  description?: string
  wll_lb?: string
  length_ft?: string
  size?: string
  grade?: string
  manufacturer?: string
  serial_number?: string
  location_id?: string
  in_service_on?: string
  last_inspected_on?: string
  notes?: string
}

const cleanItem = (values: RiggingValues, today: string, withInspection: boolean) => {
  const problems = riggingProblems(
    {
      tag_number: values.tag_number,
      item_type: values.item_type,
      wll_lb: values.wll_lb,
      length_ft: values.length_ft,
      location_id: values.location_id || null,
      in_service_on: values.in_service_on || null,
      last_inspected_on: withInspection ? values.last_inspected_on || null : null
    },
    today
  )

  if (problems.length) return { error: problems[0] }
  if (values.notes && values.notes.length > 4000) return { error: 'Notes must be 4,000 characters or fewer.' }
  if (values.description && values.description.length > 500) return { error: 'The description must be 500 characters or fewer.' }

  return {
    row: {
      tag_number: text(values.tag_number, 60) as string,
      item_type: values.item_type as string,
      category: riggingCategory(values.item_type as string),
      description: text(values.description, 500),
      wll_lb: numberOrNull(values.wll_lb),
      length_ft: numberOrNull(values.length_ft),
      size: text(values.size, 60),
      grade: text(values.grade, 60),
      manufacturer: text(values.manufacturer, 200),
      serial_number: text(values.serial_number, 100),
      location_id: values.location_id || null,
      in_service_on: dateOrNull(values.in_service_on),
      notes: text(values.notes, 4000)
    }
  }
}

const locationOk = async (who: Who, locationId: string | null) => {
  if (!locationId) return true
  const { data } = await db().from('locations').select('id').eq('organization_id', who.organizationId).eq('id', locationId).maybeSingle()

  return Boolean(data)
}

export const createRigging = async (values: RiggingValues): Promise<Result> => {
  const who = await signedIn()

  if (!who || !who.rights.manage) return { error: "You can't add rigging gear." }
  const today = todayIn(await companyTimeZone(who.organizationId))
  const clean = cleanItem(values, today, true)

  if ('error' in clean) return { error: clean.error }
  if (!riggingRightsAt(who.rights, clean.row.location_id).manage)
    return { error: clean.row.location_id ? "You can't add rigging at that location." : 'Only someone who manages cranes for the whole company can add shared rigging (no location).' }
  if (!(await locationOk(who, clean.row.location_id))) return { error: 'Choose a location.' }

  const row = { ...clean.row, last_inspected_on: dateOrNull(values.last_inspected_on), organization_id: who.organizationId, created_by: who.userId, updated_by: who.userId }
  const { data, error } = await db().from('forge_rigging_items').insert(row).select('id').single()

  if (error || !data) return { error: error ? friendly(error.message, clean.row.tag_number) : 'Unable to add the rigging item.' }

  await log(who, data.id, 'created', `Rigging item ${clean.row.tag_number} added`)
  await audit(who, 'rigging_item.created', data.id, row)
  refresh()

  return { id: data.id, message: 'Rigging item added.' }
}

export const updateRigging = async (riggingId: string, values: RiggingValues): Promise<Result> => {
  const loaded = await withItem(riggingId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (loaded.item.status === 'destroyed') return { error: "A destroyed rigging item can't be changed." }
  const today = todayIn(await companyTimeZone(loaded.organizationId))
  const clean = cleanItem(values, today, false)

  if ('error' in clean) return { error: clean.error }
  if (!riggingRightsAt(loaded.rights, clean.row.location_id).manage)
    return { error: clean.row.location_id ? "You can't move rigging to that location." : 'Only someone who manages cranes for the whole company can make rigging shared (no location).' }
  if (!(await locationOk(loaded, clean.row.location_id))) return { error: 'Choose a location.' }

  const { error } = await db()
    .from('forge_rigging_items')
    .update({ ...clean.row, updated_by: loaded.userId })
    .eq('organization_id', loaded.organizationId)
    .eq('id', loaded.item.id)

  if (error) return { error: friendly(error.message, clean.row.tag_number) }

  await log(loaded, loaded.item.id, 'edited', 'Rigging item details edited')
  await audit(loaded, 'rigging_item.updated', loaded.item.id, clean.row, loaded.item as unknown as Record<string, unknown>)
  refresh()

  return { id: loaded.item.id, message: 'Rigging item saved.' }
}

export type RiggingInspectionInput = {
  result?: string
  findings?: string[]
  notes?: string
  inspectedOn?: string
  inspectorPersonnelId?: string | null
  inspectorName?: string
  returnToService?: boolean
}

export const recordRiggingInspection = async (riggingId: string, input: RiggingInspectionInput): Promise<Result> => {
  const loaded = await withItem(riggingId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.inspect && !loaded.at.manage) return { error: NO_RIGHT }
  if (loaded.item.status === 'destroyed') return { error: 'This rigging item was destroyed.' }
  if (input?.result !== 'pass' && input?.result !== 'fail') return { error: 'Record the inspection as pass or fail.' }

  const today = todayIn(await companyTimeZone(loaded.organizationId))
  const on = dateOrNull(input.inspectedOn) || today

  if (on > today) return { error: "The inspection date can't be in the future." }
  if (daysBetween(on, today) > 90) return { error: 'Inspections can be entered up to 90 days after they were done.' }

  const allowed = criteriaFor(loaded.item.item_type)
  const findings = [...new Set((Array.isArray(input.findings) ? input.findings : []).filter(Boolean))]

  if (findings.some(finding => !(finding in allowed))) return { error: 'Unknown finding.' }
  if (input.result === 'pass' && findings.length) return { error: 'An item with removal findings fails the inspection.' }

  const own = await personnelForUser(loaded.organizationId, loaded.userId)
  let personnelId: string | null = null
  let name: string | null = null
  const picked = input.inspectorPersonnelId || null

  if (picked && picked !== own?.id) {
    if (!loaded.at.manage) return { error: 'You can only record an inspection you did yourself.' }
    if (!isUuid(picked)) return { error: 'Choose the inspector.' }
    personnelId = picked
  } else if (picked && own) {
    personnelId = own.id
  } else {
    name = text(input.inspectorName, 200)
    if (!name) return { error: 'Name the inspector.' }
  }

  const result = await craneRpc<string>('forge_rigging_record_inspection', {
    p_organization_id: loaded.organizationId,
    p_rigging_item_id: loaded.item.id,
    p_actor_user_id: loaded.userId,
    p_inspector_personnel_id: personnelId,
    p_inspector_name: name,
    p_inspected_on: on,
    p_result: input.result,
    p_findings: findings,
    p_notes: text(input.notes, 4000),
    p_return_to_service: input.result === 'pass' && Boolean(input.returnToService)
  })

  if (result.error || !result.data) return { error: result.error || 'Unable to record the inspection.' }

  await audit(loaded, 'rigging_inspection.recorded', loaded.item.id, { inspection_id: result.data, result: input.result, findings, inspected_on: on, return_to_service: Boolean(input.returnToService) })
  refresh()

  const removed = input.result === 'fail' && loaded.item.status === 'in_service'
  const returned = input.result === 'pass' && loaded.item.status === 'removed'

  return {
    id: result.data,
    message: removed ? 'Inspection failed. The item is removed from service.' : returned ? 'Inspection passed. The item is back in service.' : input.result === 'pass' ? 'Inspection passed.' : 'Inspection failed.'
  }
}

export const setRiggingStatus = async (riggingId: string, action: 'remove' | 'destroy', reason: string): Promise<Result> => {
  const loaded = await withItem(riggingId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (action !== 'remove' && action !== 'destroy') return { error: 'Unknown action.' }
  const clean = text(reason, 1000)

  if (!clean) return { error: 'Give a reason.' }

  const result = await craneRpc('forge_rigging_set_status', {
    p_organization_id: loaded.organizationId,
    p_rigging_item_id: loaded.item.id,
    p_actor_user_id: loaded.userId,
    p_action: action,
    p_reason: clean
  })

  if (result.error) return { error: result.error }
  await audit(loaded, action === 'remove' ? 'rigging_item.removed' : 'rigging_item.destroyed', loaded.item.id, { status: action === 'remove' ? 'removed' : 'destroyed' }, { status: loaded.item.status }, clean)
  refresh()

  return { message: action === 'remove' ? 'Removed from service.' : 'Marked destroyed.' }
}
