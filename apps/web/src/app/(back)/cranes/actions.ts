'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import {
  CRANE_KEYS,
  companyTimeZone,
  covers,
  craneRights,
  craneRpc,
  loadCrane,
  loadCraneDefect,
  loadCraneSettings,
  loadInspectionItems,
  personnelForUser,
  rightsAt,
  userNameMap
} from '@/lib/forgeCraneAccess'
import type { InspectionAnswer, InspectionKind } from '@/lib/forgeCraneRules'
import { answersProblem, daysBetween, applicableItems, CONTROL_TYPES, craneProblems, isUuid, settingsProblems, todayIn } from '@/lib/forgeCraneRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Port slice 20: crane, inspection, defect, checklist and settings actions. Every action finds the signed-in person's
 * rights again and checks them against the crane's location, whatever the page showed. Inspections, defects and service
 * status go through the database workflow functions, whose errors are plain language and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const NOT_FOUND = "That crane wasn't found, or you can't change it."
const NO_RIGHT = 'You do not have permission to do that on this crane.'
const NO_COMPANY = 'Only someone who manages cranes for the whole company can change these settings.'

/** The signed-in person and their crane rights, or null. */
const signedIn = async () => {
  for (const key of Object.values(CRANE_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string
    const rights = await craneRights(organizationId, userId, context.access)

    return { organizationId, userId, rights }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

/** The person, the crane (in this company and their scope) and what they may do at its location. */
const withCrane = async (craneId: string) => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' as const }
  const crane = await loadCrane(who.organizationId, who.rights, craneId)

  if (!crane) return { error: NOT_FOUND as string }

  return { ...who, crane, at: rightsAt(who.rights, crane.asset.location_id) }
}

const audit = (who: Who, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null, beforeValue: Record<string, unknown> | null = null, reason: string | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, beforeValue, afterValue, reason }).catch(() => {})

const refresh = (assetId?: string) => {
  revalidatePath('/cranes', 'layout')
  if (assetId) revalidatePath('/assets/' + assetId)
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const numberOrNull = (value: unknown) => (value === null || value === undefined || String(value).trim() === '' ? null : Number(value))

const DATE = /^\d{4}-\d{2}-\d{2}$/

const dateOrNull = (value: unknown) => (typeof value === 'string' && DATE.test(value) ? value : null)

const actorName = async (who: Who, personnel: { name: string } | null) => personnel?.name || (await userNameMap([who.userId])).get(who.userId) || null

const friendly = (message: string) => (/violates check constraint/.test(message) ? 'Some values are out of range. Check the form and try again.' : message)

// ---------------------------------------------------------------------------
// Cranes
// ---------------------------------------------------------------------------

export type CraneValues = {
  asset_id?: string
  name?: string
  location_id?: string
  manufacturer?: string
  model?: string
  serial_number?: string
  crane_type?: string
  rated_capacity_lb?: string
  span_ft?: string
  max_radius_ft?: string
  boom_length_ft?: string
  lift_height_ft?: string
  control_type?: string
  load_tested_on?: string
  periodic_inspected_on?: string
  notes?: string
}

/** The descriptive profile columns to save, or the first problem. */
const cleanProfile = (values: CraneValues, today: string, newAsset: boolean) => {
  const problems = craneProblems(
    {
      name: values.name,
      location_id: values.location_id,
      crane_type: values.crane_type,
      rated_capacity_lb: values.rated_capacity_lb,
      span_ft: values.span_ft,
      max_radius_ft: values.max_radius_ft,
      boom_length_ft: values.boom_length_ft,
      lift_height_ft: values.lift_height_ft,
      control_type: values.control_type || null,
      load_tested_on: values.load_tested_on || null,
      periodic_inspected_on: values.periodic_inspected_on || null
    },
    { newAsset, today }
  )

  if (problems.length) return { error: problems[0] }
  if (values.notes && values.notes.length > 4000) return { error: 'Notes must be 4,000 characters or fewer.' }
  const control = text(values.control_type, 20)

  if (control && !(control in CONTROL_TYPES)) return { error: 'Choose how the crane is controlled.' }

  return {
    row: {
      crane_type: values.crane_type as string,
      rated_capacity_lb: numberOrNull(values.rated_capacity_lb),
      span_ft: numberOrNull(values.span_ft),
      max_radius_ft: numberOrNull(values.max_radius_ft),
      boom_length_ft: numberOrNull(values.boom_length_ft),
      lift_height_ft: numberOrNull(values.lift_height_ft),
      control_type: control,
      load_tested_on: dateOrNull(values.load_tested_on),
      notes: text(values.notes, 4000)
    }
  }
}

/** Add a crane: new equipment, or a profile on existing equipment (`values.asset_id`). */
export const createCrane = async (values: CraneValues): Promise<Result> => {
  const who = await signedIn()

  if (!who || !who.rights.manage) return { error: "You can't add cranes." }
  const existing = Boolean(values.asset_id)
  const today = todayIn(await companyTimeZone(who.organizationId))
  const clean = cleanProfile(values, today, !existing)

  if ('error' in clean) return { error: clean.error }

  let data: Record<string, unknown> = { ...clean.row, periodic_inspected_on: dateOrNull(values.periodic_inspected_on) }

  if (existing) {
    if (!isUuid(values.asset_id)) return { error: 'Choose the equipment.' }
    const { data: asset } = await db().from('forge_assets').select('id, location_id').eq('organization_id', who.organizationId).eq('id', values.asset_id).maybeSingle()

    if (!asset) return { error: 'That equipment record was not found.' }
    if (!covers(who.rights.manage, asset.location_id)) return { error: "You can't manage cranes at that equipment's location." }
    data = { ...data, asset_id: asset.id }
  } else {
    if (!covers(who.rights.manage, values.location_id)) return { error: "You can't add cranes at that location." }
    data = {
      ...data,
      name: text(values.name, 200),
      location_id: values.location_id,
      manufacturer: text(values.manufacturer, 200),
      model: text(values.model, 200),
      serial_number: text(values.serial_number, 200)
    }
  }

  const result = await craneRpc<string>('forge_crane_create', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_data: data })

  if (result.error || !result.data) return { error: result.error ? friendly(result.error) : 'Unable to save the crane.' }

  await audit(who, 'crane.created', 'forge_crane', result.data, data)
  refresh(existing ? (values.asset_id as string) : undefined)

  return { id: result.data, message: existing ? 'Equipment set up as a crane.' : 'Crane added.' }
}

/** Edit a crane's descriptive profile and its equipment record. The periodic inspection date moves only by inspections. */
export const updateCrane = async (craneId: string, values: CraneValues): Promise<Result> => {
  const loaded = await withCrane(craneId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (loaded.crane.asset.retired_at) return { error: 'This crane is retired.' }
  if (!covers(loaded.rights.manage, values.location_id)) return { error: "You can't move cranes to that location." }

  const today = todayIn(await companyTimeZone(loaded.organizationId))
  const clean = cleanProfile({ ...values, periodic_inspected_on: '' }, today, true)

  if ('error' in clean) return { error: clean.error }

  const supabase = db()
  const { data: location } = await supabase.from('locations').select('id').eq('organization_id', loaded.organizationId).eq('id', values.location_id).maybeSingle()

  if (!location) return { error: "Choose the crane's location." }

  const asset = {
    name: text(values.name, 200),
    location_id: values.location_id,
    manufacturer: text(values.manufacturer, 200),
    model: text(values.model, 200),
    serial_number: text(values.serial_number, 200)
  }

  const { error: assetError } = await supabase
    .from('forge_assets')
    .update({ ...asset, updated_by: loaded.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', loaded.organizationId)
    .eq('id', loaded.crane.asset_id)

  if (assetError) return { error: friendly(assetError.message) }

  const { error } = await supabase.from('forge_cranes').update({ ...clean.row, updated_by: loaded.userId }).eq('organization_id', loaded.organizationId).eq('id', loaded.crane.id)

  if (error) return { error: friendly(error.message) }

  await craneRpc('forge_crane_log', {
    p_organization_id: loaded.organizationId,
    p_crane_id: loaded.crane.id,
    p_rigging_item_id: null,
    p_qualification_id: null,
    p_lift_plan_id: null,
    p_action: 'edited',
    p_message: 'Crane details edited',
    p_actor_user_id: loaded.userId
  })

  const { asset: beforeAsset, ...beforeProfile } = loaded.crane

  await audit(loaded, 'crane.updated', 'forge_crane', loaded.crane.id, { ...clean.row, ...asset }, { ...beforeProfile, ...beforeAsset } as unknown as Record<string, unknown>)
  refresh(loaded.crane.asset_id)

  return { id: loaded.crane.id, message: 'Crane saved.' }
}

export const takeCraneOutOfService = async (craneId: string, reason: string): Promise<Result> => {
  const loaded = await withCrane(craneId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (loaded.crane.asset.status === 'out_of_service') return { error: 'This crane is already out of service.' }
  const clean = text(reason, 500)

  if (!clean) return { error: 'Say why the crane is out of service.' }

  const result = await craneRpc('forge_crane_take_out_of_service', { p_organization_id: loaded.organizationId, p_crane_id: loaded.crane.id, p_actor_user_id: loaded.userId, p_reason: clean })

  if (result.error) return { error: result.error }
  await audit(loaded, 'crane.out_of_service', 'forge_crane', loaded.crane.id, { status: 'out_of_service' }, { status: loaded.crane.asset.status }, clean)
  refresh(loaded.crane.asset_id)

  return { message: 'Crane taken out of service.' }
}

export const returnCraneToService = async (craneId: string, notes: string): Promise<Result> => {
  const loaded = await withCrane(craneId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (loaded.crane.asset.status !== 'out_of_service') return { error: 'This crane is not out of service.' }

  const result = await craneRpc('forge_crane_return_to_service', {
    p_organization_id: loaded.organizationId,
    p_crane_id: loaded.crane.id,
    p_actor_user_id: loaded.userId,
    p_notes: text(notes, 2000)
  })

  if (result.error) return { error: result.error }
  await audit(loaded, 'crane.returned_to_service', 'forge_crane', loaded.crane.id, { status: 'active' }, { status: 'out_of_service' }, text(notes, 2000))
  refresh(loaded.crane.asset_id)

  return { message: 'Crane returned to service.' }
}

// ---------------------------------------------------------------------------
// Defects
// ---------------------------------------------------------------------------

export const reportCraneDefect = async (craneId: string, input: { label?: string; description?: string; critical?: boolean }): Promise<Result & { outOfService?: boolean }> => {
  const loaded = await withCrane(craneId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.inspect && !loaded.at.manage) return { error: NO_RIGHT }
  const label = text(input.label, 300)
  const description = text(input.description, 4000)

  if (!label) return { error: 'Say what is wrong (for example "Upper limit switch").' }
  if (!description) return { error: 'Describe the defect.' }

  const personnel = await personnelForUser(loaded.organizationId, loaded.userId)
  const critical = input.critical !== false

  const result = await craneRpc<string>('forge_crane_report_defect', {
    p_organization_id: loaded.organizationId,
    p_crane_id: loaded.crane.id,
    p_actor_user_id: loaded.userId,
    p_actor_personnel_id: personnel?.id || null,
    p_actor_name: await actorName(loaded, personnel),
    p_label: label,
    p_description: description,
    p_critical: critical
  })

  if (result.error || !result.data) return { error: result.error || 'Unable to report the defect.' }

  const settings = await loadCraneSettings(loaded.organizationId)
  const outOfService = critical && settings.critical_defect_out_of_service && loaded.crane.asset.status !== 'out_of_service'

  await audit(loaded, 'crane_defect.reported', 'forge_crane_defect', result.data, { crane_id: loaded.crane.id, label, description, critical })
  refresh(loaded.crane.asset_id)

  return { id: result.data, outOfService, message: outOfService ? 'Defect reported. The crane is out of service.' : 'Defect reported.' }
}

export const resolveCraneDefect = async (defectId: string, input: { status?: string; note?: string; recordRepair?: boolean }): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  const defect = await loadCraneDefect(who.organizationId, defectId)

  if (!defect) return { error: 'Defect not found.' }
  const crane = await loadCrane(who.organizationId, who.rights, defect.crane_id)

  if (!crane) return { error: 'Defect not found.' }
  if (!rightsAt(who.rights, crane.asset.location_id).manage) return { error: 'You do not have permission to close defects on this crane.' }
  if (input.status !== 'repaired' && input.status !== 'not_a_defect') return { error: 'Close the defect as repaired or not a defect.' }

  const result = await craneRpc('forge_crane_resolve_defect', {
    p_organization_id: who.organizationId,
    p_defect_id: defect.id,
    p_actor_user_id: who.userId,
    p_status: input.status,
    p_note: text(input.note, 4000),
    p_record_repair: input.status === 'repaired' && Boolean(input.recordRepair)
  })

  if (result.error) return { error: result.error }
  await audit(who, 'crane_defect.closed', 'forge_crane_defect', defect.id, { status: input.status, note: text(input.note, 4000), record_repair: Boolean(input.recordRepair) }, { status: 'open' })
  refresh(crane.asset_id)

  return { message: input.status === 'repaired' ? 'Defect closed as repaired.' : 'Defect closed as not a defect.' }
}

// ---------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------

export type InspectionSubmission = {
  kind: InspectionKind
  inspectorPersonnelId?: string | null
  inspectorName?: string
  inspectorCompany?: string
  certificateNumber?: string
  inspectedOn?: string
  answers: InspectionAnswer[]
  notes?: string
}

export const recordCraneInspection = async (craneId: string, input: InspectionSubmission): Promise<Result & { result?: string; outOfService?: boolean; defects?: number }> => {
  const loaded = await withCrane(craneId)

  if ('error' in loaded) return { error: loaded.error }
  const kind = input?.kind

  if (kind !== 'frequent' && kind !== 'periodic') return { error: 'Choose a shift or periodic inspection.' }
  if (kind === 'frequent' && !loaded.at.inspect && !loaded.at.manage) return { error: NO_RIGHT }
  if (kind === 'periodic' && !loaded.at.manage) return { error: 'Only someone who manages cranes here can record a periodic inspection.' }

  const today = todayIn(await companyTimeZone(loaded.organizationId))
  let inspectorPersonnelId: string | null = null
  let inspectorName: string | null = null
  let inspectedOn = today

  if (kind === 'frequent') {
    const own = await personnelForUser(loaded.organizationId, loaded.userId)
    const picked = input.inspectorPersonnelId || null

    if (picked && picked !== own?.id) {
      if (!loaded.at.manage) return { error: 'You can only do a shift inspection as yourself.' }
      if (!isUuid(picked)) return { error: 'Choose the person doing the inspection.' }
      inspectorPersonnelId = picked
    } else if (own) {
      inspectorPersonnelId = own.id
    } else {
      return { error: loaded.at.manage ? 'Choose the person doing the inspection.' : 'Your login is not linked to a personnel record, so you cannot do a shift inspection.' }
    }
  } else {
    inspectorName = text(input.inspectorName, 200)
    if (!inspectorName) return { error: 'Name the inspector.' }
    const on = dateOrNull(input.inspectedOn)

    if (!on) return { error: 'Enter the date of the inspection.' }
    if (on > today) return { error: "The inspection date can't be in the future." }
    if (daysBetween(on, today) > 90) return { error: 'Periodic inspections can be entered up to 90 days after they were done.' }
    inspectedOn = on
  }

  const items = applicableItems(await loadInspectionItems(loaded.organizationId), kind, loaded.crane.crane_type)

  const answers = (Array.isArray(input.answers) ? input.answers : []).map(answer => ({
    item_id: String(answer?.item_id || ''),
    answer: answer?.answer || null,
    note: text(answer?.note, 1001)
  }))

  const problem = answersProblem(items, answers)

  if (problem) return { error: problem }
  if (input.notes && input.notes.length > 4000) return { error: 'Notes must be 4,000 characters or fewer.' }

  const result = await craneRpc<{ inspection_id: string; result: string; out_of_service: boolean; defects: number }>('forge_crane_record_inspection', {
    p_organization_id: loaded.organizationId,
    p_crane_id: loaded.crane.id,
    p_kind: kind,
    p_actor_user_id: loaded.userId,
    p_inspector_personnel_id: inspectorPersonnelId,
    p_inspector_name: inspectorName,
    p_inspected_on: inspectedOn,
    p_answers: answers,
    p_notes: text(input.notes, 4000),
    p_inspector_company: kind === 'periodic' ? text(input.inspectorCompany, 200) : null,
    p_certificate_number: kind === 'periodic' ? text(input.certificateNumber, 100) : null,
    p_source: 'app',
    p_qr_code_id: null
  })

  if (result.error || !result.data) return { error: result.error || 'Unable to record the inspection.' }
  const outcome = result.data

  await audit(loaded, 'crane_inspection.recorded', 'forge_crane_inspection', outcome.inspection_id, {
    crane_id: loaded.crane.id,
    kind,
    inspected_on: inspectedOn,
    inspector_personnel_id: inspectorPersonnelId,
    inspector_name: inspectorName,
    result: outcome.result,
    out_of_service: outcome.out_of_service,
    defects: outcome.defects
  })
  refresh(loaded.crane.asset_id)

  return {
    id: outcome.inspection_id,
    result: outcome.result,
    outOfService: outcome.out_of_service,
    defects: outcome.defects,
    message:
      outcome.result === 'pass' ? 'Inspection passed.' : outcome.out_of_service ? 'Inspection failed. The crane is out of service.' : 'Inspection recorded with defects.'
  }
}

// ---------------------------------------------------------------------------
// Settings and the company checklist (company-wide cranes.manage)
// ---------------------------------------------------------------------------

const companyManager = async () => {
  const who = await signedIn()

  return who && who.rights.manage && who.rights.manage.locations === null ? who : null
}

export const saveCraneSettings = async (values: Record<string, unknown>): Promise<Result> => {
  const who = await companyManager()

  if (!who) return { error: NO_COMPANY }

  const row = {
    periodic_months: Number(values.periodic_months),
    rigging_inspection_months: Number(values.rigging_inspection_months),
    employer_qualification_months: Number(values.employer_qualification_months),
    critical_lift_percent: Number(values.critical_lift_percent),
    power_line_clearance_ft: Number(values.power_line_clearance_ft),
    require_qualified_crew: values.require_qualified_crew === true,
    require_frequent_inspection: values.require_frequent_inspection === true,
    allow_self_approve_standard: values.allow_self_approve_standard === true,
    critical_defect_out_of_service: values.critical_defect_out_of_service === true,
    expiry_notice_days: Number(values.expiry_notice_days),
    tandem_max_percent: Number(values.tandem_max_percent),
    chart_interpolation: values.chart_interpolation === true
  }

  const problems = settingsProblems(row)

  if (problems.length) return { error: problems[0] }

  const before = await loadCraneSettings(who.organizationId)

  const { error } = await db()
    .from('forge_crane_settings')
    .upsert({ ...row, organization_id: who.organizationId, updated_by: who.userId, updated_at: new Date().toISOString() }, { onConflict: 'organization_id' })

  if (error) return { error: friendly(error.message) }
  await audit(who, 'crane_settings.updated', 'forge_crane_settings', who.organizationId, row, before as unknown as Record<string, unknown>)
  refresh()

  return { message: 'Settings saved.' }
}

export type ChecklistItemInput = { kind?: string; label?: string; crane_groups?: string[]; critical?: boolean; allow_na?: boolean; sort_order?: string | number }

const GROUPS = ['overhead', 'mobile', 'tower', 'other']

/** Add a company checklist item. Built-in items can't be changed; company items are archived, never deleted. */
export const addCraneChecklistItem = async (input: ChecklistItemInput): Promise<Result> => {
  const who = await companyManager()

  if (!who) return { error: NO_COMPANY }
  const label = text(input?.label, 300)

  if (!label) return { error: 'Enter the checklist item.' }
  if (input.kind !== 'frequent' && input.kind !== 'periodic') return { error: 'Choose shift or periodic.' }
  const groups = [...new Set((input.crane_groups || []).filter(Boolean))]

  if (groups.some(group => !GROUPS.includes(group))) return { error: 'Unknown crane group.' }
  const sort = input.sort_order === undefined || input.sort_order === '' ? 500 : Number(input.sort_order)

  if (!Number.isInteger(sort) || sort < 0 || sort > 10000) return { error: 'Order must be a whole number from 0 to 10,000.' }

  const row = {
    kind: input.kind,
    label,
    crane_groups: groups.length && groups.length < GROUPS.length ? groups : null,
    critical: input.critical !== false,
    allow_na: input.allow_na === true,
    sort_order: sort
  }

  const { data, error } = await db()
    .from('forge_crane_inspection_items')
    .insert({ ...row, organization_id: who.organizationId, created_by: who.userId })
    .select('id')
    .single()

  if (error || !data) return { error: error ? friendly(error.message) : 'Unable to add the item.' }
  await audit(who, 'crane_checklist_item.added', 'forge_crane_settings', who.organizationId, { id: data.id, ...row })
  refresh()

  return { id: data.id, message: 'Checklist item added.' }
}

export const setCraneChecklistItemArchived = async (itemId: string, archived: boolean): Promise<Result> => {
  const who = await companyManager()

  if (!who) return { error: NO_COMPANY }
  if (!isUuid(itemId)) return { error: 'Checklist item not found.' }

  const { data, error } = await db()
    .from('forge_crane_inspection_items')
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq('organization_id', who.organizationId)
    .eq('id', itemId)
    .select('id, label')
    .maybeSingle()

  if (error) return { error: error.message }
  if (!data) return { error: 'Built-in checklist items can’t be changed.' }
  await audit(who, archived ? 'crane_checklist_item.archived' : 'crane_checklist_item.restored', 'forge_crane_settings', who.organizationId, { id: itemId, label: data.label, archived })
  refresh()

  return { message: archived ? 'Checklist item archived.' : 'Checklist item restored.' }
}
