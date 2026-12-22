'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { createCapaForSource } from '@/lib/forgeCapaCreate'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import {
  MACHINE_KEYS,
  companyTimeZone,
  covers,
  loadInspectionItems,
  loadMachine,
  loadMachineDefect,
  loadSafeguard,
  loadSafeguards,
  machineRights,
  machineRpc,
  personnelForUser,
  rightsAt,
  userNameMap
} from '@/lib/forgeMachineAccess'
import type { InspectionAnswer, InspectionKind, SafeguardAnswer } from '@/lib/forgeMachineRules'
import type { CapaValues } from './shared'
import { cleanAnswers, cleanCapaValues, dateOrNull, text } from './shared'
import { answersProblem, applicableItems, daysBetween, isUuid, MACHINE_GROUP_LABELS, machineProblems, machineSettingsProblems, safeguardProblems, todayIn } from '@/lib/forgeMachineRules'

/**
 * Port slice 21: machine, safeguard, inspection, defect, corrective action, checklist and settings actions. Every action
 * finds the signed-in person's rights again and checks them against the machine's location, whatever the page showed.
 * Inspections, defects and service status go through the database workflow functions, whose errors are plain language
 * and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const NOT_FOUND = "That machine wasn't found, or you can't change it."
const NO_RIGHT = 'You do not have permission to do that on this machine.'
const NO_COMPANY = 'Only someone who manages machine safety for the whole company can change these settings.'

/** The signed-in person and their machine rights, or null. */
const signedIn = async () => {
  for (const key of Object.values(MACHINE_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string
    const rights = await machineRights(organizationId, userId, context.access)

    return { organizationId, userId, rights }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

/** The person, the machine (in this company and their scope) and what they may do at its location. */
const withMachine = async (machineId: string) => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' as const }
  const machine = await loadMachine(who.organizationId, who.rights, machineId)

  if (!machine) return { error: NOT_FOUND as string }

  return { ...who, machine, at: rightsAt(who.rights, machine.asset.location_id) }
}

const audit = (who: Who, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null, beforeValue: Record<string, unknown> | null = null, reason: string | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, beforeValue, afterValue, reason }).catch(() => {})

const refresh = (assetId?: string) => {
  revalidatePath('/machines', 'layout')
  if (assetId) revalidatePath('/assets/' + assetId)
}

const numberOrNull = (value: unknown) => (value === null || value === undefined || String(value).trim() === '' ? null : Number(value))

const actorName = async (who: Who, personnel: { name: string } | null) => personnel?.name || (await userNameMap([who.userId])).get(who.userId) || null

const friendly = (message: string) => (/violates check constraint/.test(message) ? 'Some values are out of range. Check the form and try again.' : message)

const isRetired = (machine: { asset: { retired_at: string | null; status: string } }) => Boolean(machine.asset.retired_at) || machine.asset.status === 'retired'

const log = (who: Who, machineId: string, action: string, message: string) =>
  machineRpc('forge_machine_log', { p_organization_id: who.organizationId, p_machine_id: machineId, p_assessment_id: null, p_action: action, p_message: message, p_actor_user_id: who.userId })

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

export type MachineValues = {
  asset_id?: string
  name?: string
  location_id?: string
  manufacturer?: string
  model?: string
  serial_number?: string
  in_service_date?: string
  machine_type?: string
  energy_sources?: string[]
  hazards?: string[]
  inspection_interval_days?: string
  operating_instructions?: string
  notes?: string
}

const list = (value: unknown) => (Array.isArray(value) ? [...new Set(value.filter(item => typeof item === 'string' && item))] : []) as string[]

/** The descriptive profile columns to save, or the first problem. */
const cleanProfile = (values: MachineValues, newAsset: boolean, existing = false) => {
  const input = {
    name: values.name,
    location_id: values.location_id,
    asset_id: values.asset_id,
    machine_type: values.machine_type,
    energy_sources: list(values.energy_sources),
    hazards: list(values.hazards),
    inspection_interval_days: values.inspection_interval_days
  }

  const problems = machineProblems(input, { newAsset: newAsset && !existing })

  if (problems.length) return { error: problems[0] }
  if (values.notes && values.notes.length > 4000) return { error: 'Notes must be 4,000 characters or fewer.' }
  if (values.operating_instructions && values.operating_instructions.length > 4000) return { error: 'Operating instructions must be 4,000 characters or fewer.' }

  return {
    row: {
      machine_type: values.machine_type as string,
      energy_sources: input.energy_sources,
      hazards: input.hazards,
      inspection_interval_days: numberOrNull(values.inspection_interval_days),
      operating_instructions: text(values.operating_instructions, 4000),
      notes: text(values.notes, 4000)
    }
  }
}

/** Add a machine: new equipment, or a profile on existing equipment (`values.asset_id`). */
export const createMachine = async (values: MachineValues): Promise<Result> => {
  const who = await signedIn()

  if (!who || !who.rights.manage) return { error: "You can't add machines." }
  const existing = Boolean(values.asset_id)
  const clean = cleanProfile(values, true, existing)

  if ('error' in clean) return { error: clean.error }

  let data: Record<string, unknown> = { ...clean.row }

  if (existing) {
    if (!isUuid(values.asset_id)) return { error: 'Choose the equipment record.' }
    const { data: asset } = await db().from('forge_assets').select('id, location_id').eq('organization_id', who.organizationId).eq('id', values.asset_id).maybeSingle()

    if (!asset) return { error: 'That equipment record was not found.' }
    if (!covers(who.rights.manage, asset.location_id)) return { error: "You can't manage machines at that equipment's location." }
    data = { ...data, asset_id: asset.id }
  } else {
    if (!covers(who.rights.manage, values.location_id)) return { error: "You can't add machines at that location." }
    data = {
      ...data,
      name: text(values.name, 200),
      location_id: values.location_id,
      manufacturer: text(values.manufacturer, 200),
      model: text(values.model, 200),
      serial_number: text(values.serial_number, 200),
      in_service_date: dateOrNull(values.in_service_date)
    }
  }

  const result = await machineRpc<string>('forge_machine_create', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_data: data })

  if (result.error || !result.data) return { error: result.error ? friendly(result.error) : 'Unable to save the machine.' }

  await audit(who, 'machine.created', 'forge_machine', result.data, data)
  refresh(existing ? (values.asset_id as string) : undefined)

  return { id: result.data, message: existing ? 'Equipment set up as a machine.' : 'Machine added.' }
}

/** Edit a machine's descriptive profile and its equipment record. Its dates move only by inspections and assessments. */
export const updateMachine = async (machineId: string, values: MachineValues): Promise<Result> => {
  const loaded = await withMachine(machineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (isRetired(loaded.machine)) return { error: 'This machine is retired.' }
  if (!covers(loaded.rights.manage, values.location_id)) return { error: "You can't move machines to that location." }

  const clean = cleanProfile(values, true)

  if ('error' in clean) return { error: clean.error }

  const supabase = db()
  const { data: location } = await supabase.from('locations').select('id').eq('organization_id', loaded.organizationId).eq('id', values.location_id).maybeSingle()

  if (!location) return { error: "Choose the machine's location." }

  const asset = {
    name: text(values.name, 200),
    location_id: values.location_id,
    manufacturer: text(values.manufacturer, 200),
    model: text(values.model, 200),
    serial_number: text(values.serial_number, 200),
    in_service_date: dateOrNull(values.in_service_date)
  }

  const { error: assetError } = await supabase
    .from('forge_assets')
    .update({ ...asset, updated_by: loaded.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', loaded.organizationId)
    .eq('id', loaded.machine.asset_id)

  if (assetError) return { error: friendly(assetError.message) }

  const { error } = await supabase
    .from('forge_machines')
    .update({ ...clean.row, updated_by: loaded.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', loaded.organizationId)
    .eq('id', loaded.machine.id)

  if (error) return { error: friendly(error.message) }

  await log(loaded, loaded.machine.id, 'edited', 'Machine details edited')

  const { asset: beforeAsset, ...beforeProfile } = loaded.machine

  await audit(loaded, 'machine.updated', 'forge_machine', loaded.machine.id, { ...clean.row, ...asset }, { ...beforeProfile, ...beforeAsset } as unknown as Record<string, unknown>)
  refresh(loaded.machine.asset_id)

  return { id: loaded.machine.id, message: 'Machine saved.' }
}

export const takeMachineOutOfService = async (machineId: string, reason: string): Promise<Result> => {
  const loaded = await withMachine(machineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (loaded.machine.asset.status === 'out_of_service') return { error: 'This machine is already out of service.' }
  const clean = text(reason, 500)

  if (!clean) return { error: 'Say why the machine is out of service.' }

  const result = await machineRpc('forge_machine_take_out_of_service', { p_organization_id: loaded.organizationId, p_machine_id: loaded.machine.id, p_actor_user_id: loaded.userId, p_reason: clean })

  if (result.error) return { error: result.error }
  await audit(loaded, 'machine.out_of_service', 'forge_machine', loaded.machine.id, { status: 'out_of_service' }, { status: loaded.machine.asset.status }, clean)
  refresh(loaded.machine.asset_id)

  return { message: 'Machine taken out of service.' }
}

export const returnMachineToService = async (machineId: string, notes: string): Promise<Result> => {
  const loaded = await withMachine(machineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (loaded.machine.asset.status !== 'out_of_service') return { error: 'This machine is not out of service.' }

  const result = await machineRpc('forge_machine_return_to_service', {
    p_organization_id: loaded.organizationId,
    p_machine_id: loaded.machine.id,
    p_actor_user_id: loaded.userId,
    p_notes: text(notes, 2000)
  })

  if (result.error) return { error: result.error }
  await audit(loaded, 'machine.returned_to_service', 'forge_machine', loaded.machine.id, { status: 'active' }, { status: 'out_of_service' }, text(notes, 2000))
  refresh(loaded.machine.asset_id)

  return { message: 'Machine returned to service.' }
}

// ---------------------------------------------------------------------------
// Safeguards
// ---------------------------------------------------------------------------

export type SafeguardValues = {
  safeguard_type?: string
  description?: string
  hazard?: string
  performance_level?: string
  stopping_time_ms?: string
  safety_distance_in?: string
  verified_on?: string
  notes?: string
  sort_order?: string
}

/** Add a safeguard (no `safeguardId`) or change one. */
export const saveSafeguard = async (machineId: string, safeguardId: string | null, values: SafeguardValues): Promise<Result> => {
  const loaded = await withMachine(machineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }
  if (isRetired(loaded.machine)) return { error: 'This machine is retired.' }

  const today = todayIn(await companyTimeZone(loaded.organizationId))
  const problems = safeguardProblems(values, today)

  if (problems.length) return { error: problems[0] }
  if (values.notes && values.notes.length > 2000) return { error: 'Notes must be 2,000 characters or fewer.' }
  const sort = values.sort_order === undefined || String(values.sort_order).trim() === '' ? 0 : Number(values.sort_order)

  if (!Number.isInteger(sort) || sort < 0 || sort > 10000) return { error: 'Order must be a whole number from 0 to 10,000.' }

  const row = {
    safeguard_type: values.safeguard_type as string,
    description: text(values.description, 300) as string,
    hazard: text(values.hazard, 40),
    performance_level: text(values.performance_level, 1),
    stopping_time_ms: numberOrNull(values.stopping_time_ms),
    safety_distance_in: numberOrNull(values.safety_distance_in),
    verified_on: dateOrNull(values.verified_on),
    notes: text(values.notes, 2000),
    sort_order: sort
  }

  const supabase = db()

  if (safeguardId) {
    const before = await loadSafeguard(loaded.organizationId, safeguardId)

    if (!before || before.machine_id !== loaded.machine.id) return { error: 'Safeguard not found.' }
    if (before.archived_at) return { error: 'This safeguard is archived.' }
    const { error } = await supabase.from('forge_machine_safeguards').update(row).eq('organization_id', loaded.organizationId).eq('id', safeguardId)

    if (error) return { error: friendly(error.message) }
    await log(loaded, loaded.machine.id, 'safeguard', 'Safeguard changed: ' + row.description)
    await audit(loaded, 'machine_safeguard.updated', 'forge_machine_safeguard', safeguardId, row, before as unknown as Record<string, unknown>)
    refresh(loaded.machine.asset_id)

    return { id: safeguardId, message: 'Safeguard saved.' }
  }

  const { data, error } = await supabase
    .from('forge_machine_safeguards')
    .insert({ ...row, organization_id: loaded.organizationId, machine_id: loaded.machine.id, created_by: loaded.userId })
    .select('id')
    .single()

  if (error || !data) return { error: error ? friendly(error.message) : 'Unable to add the safeguard.' }
  await log(loaded, loaded.machine.id, 'safeguard', 'Safeguard added: ' + row.description)
  await audit(loaded, 'machine_safeguard.added', 'forge_machine_safeguard', data.id, row)
  refresh(loaded.machine.asset_id)

  return { id: data.id, message: 'Safeguard added.' }
}

/** Archive a safeguard (it leaves the inspections) or bring it back. */
export const setSafeguardArchived = async (safeguardId: string, archived: boolean): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  const guard = await loadSafeguard(who.organizationId, safeguardId)

  if (!guard) return { error: 'Safeguard not found.' }
  const loaded = await withMachine(guard.machine_id)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.manage) return { error: NO_RIGHT }

  const { error } = await db()
    .from('forge_machine_safeguards')
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq('organization_id', loaded.organizationId)
    .eq('id', guard.id)

  if (error) return { error: friendly(error.message) }
  await log(loaded, loaded.machine.id, 'safeguard', (archived ? 'Safeguard archived: ' : 'Safeguard restored: ') + guard.description)
  await audit(loaded, archived ? 'machine_safeguard.archived' : 'machine_safeguard.restored', 'forge_machine_safeguard', guard.id, { archived })
  refresh(loaded.machine.asset_id)

  return { message: archived ? 'Safeguard archived.' : 'Safeguard restored.' }
}

// ---------------------------------------------------------------------------
// Defects
// ---------------------------------------------------------------------------

export const reportMachineDefect = async (machineId: string, input: { label?: string; description?: string; critical?: boolean; safeguardId?: string | null }): Promise<Result & { outOfService?: boolean }> => {
  const loaded = await withMachine(machineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.at.inspect && !loaded.at.manage) return { error: NO_RIGHT }
  const safeguardId = input.safeguardId && isUuid(input.safeguardId) ? input.safeguardId : null
  const label = text(input.label, 300)
  const description = text(input.description, 4000)

  if (!label && !safeguardId) return { error: 'Say what is wrong (a short title).' }
  if (!description) return { error: 'Describe the defect.' }

  const personnel = await personnelForUser(loaded.organizationId, loaded.userId)

  const result = await machineRpc<{ defect_id: string; out_of_service: boolean }>('forge_machine_report_defect', {
    p_organization_id: loaded.organizationId,
    p_machine_id: loaded.machine.id,
    p_actor_user_id: loaded.userId,
    p_reporter_personnel_id: personnel?.id || null,
    p_reporter_name: await actorName(loaded, personnel),
    p_label: label,
    p_description: description,
    p_critical: input.critical !== false,
    p_safeguard_id: safeguardId,
    p_qr_code_id: null
  })

  if (result.error || !result.data) return { error: result.error || 'Unable to report the defect.' }

  await audit(loaded, 'machine_defect.reported', 'forge_machine_defect', result.data.defect_id, { machine_id: loaded.machine.id, label, description, critical: input.critical !== false, safeguard_id: safeguardId })
  refresh(loaded.machine.asset_id)

  return { id: result.data.defect_id, outOfService: result.data.out_of_service, message: result.data.out_of_service ? 'Defect reported. The machine is out of service.' : 'Defect reported.' }
}

/** The defect and its machine, for someone who manages machines at its location. */
const withDefect = async (defectId: string) => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  const defect = await loadMachineDefect(who.organizationId, defectId)

  if (!defect) return { error: 'Defect not found.' }
  const machine = await loadMachine(who.organizationId, who.rights, defect.machine_id)

  if (!machine) return { error: 'Defect not found.' }
  if (!rightsAt(who.rights, machine.asset.location_id).manage) return { error: 'You do not have permission to do that for defects on this machine.' }

  return { ...who, defect, machine }
}

export const resolveMachineDefect = async (defectId: string, input: { status?: string; note?: string; recordRepair?: boolean }): Promise<Result> => {
  const loaded = await withDefect(defectId)

  if ('error' in loaded) return { error: loaded.error }
  if (input.status !== 'repaired' && input.status !== 'not_a_defect') return { error: 'Close the defect as repaired or not a defect.' }

  const result = await machineRpc('forge_machine_resolve_defect', {
    p_organization_id: loaded.organizationId,
    p_defect_id: loaded.defect.id,
    p_actor_user_id: loaded.userId,
    p_status: input.status,
    p_note: text(input.note, 4000),
    p_record_repair: input.status === 'repaired' && Boolean(input.recordRepair)
  })

  if (result.error) return { error: result.error }
  await audit(loaded, 'machine_defect.closed', 'forge_machine_defect', loaded.defect.id, { status: input.status, note: text(input.note, 4000), record_repair: Boolean(input.recordRepair) }, { status: 'open' })
  refresh(loaded.machine.asset_id)

  return { message: input.status === 'repaired' ? 'Defect closed as repaired.' : 'Defect closed as not a defect.' }
}

/** Open a corrective action for a defect (once) and link it. */
export const openDefectCapa = async (defectId: string, values: CapaValues): Promise<Result> => {
  const loaded = await withDefect(defectId)

  if ('error' in loaded) return { error: loaded.error }
  if (loaded.defect.capa_id) return { error: 'This defect already has a corrective action.' }
  const clean = await cleanCapaValues(loaded.organizationId, values)

  if ('error' in clean) return { error: clean.error }
  const machine = loaded.machine

  const created = await createCapaForSource({
    organizationId: loaded.organizationId,
    actorUserId: loaded.userId,
    source: { type: 'machine_defect', id: loaded.defect.id, reference: machine.asset.asset_number, linkResourceType: 'machine', linkResourceId: machine.id },
    values: {
      title: clean.title,
      description: (clean.description ? clean.description + '\n\n' : '') + `From a defect on machine ${machine.asset.asset_number} ${machine.asset.name}: ${loaded.defect.item_label}. ${String(loaded.defect.description).slice(0, 500)}`,
      action_type: 'corrective',
      severity: clean.severity,
      location_id: machine.asset.location_id,
      division_id: null,
      due_at: new Date(clean.dueOn + 'T12:00:00Z').toISOString(),
      assigned_personnel_id: clean.owner
    },
    createdMessage: `Corrective Action created from a defect on machine ${machine.asset.asset_number}`
  })

  if ('error' in created) return { error: 'Unable to open the corrective action: ' + created.error }

  const linked = await machineRpc('forge_machine_link_capa', { p_organization_id: loaded.organizationId, p_actor_user_id: loaded.userId, p_subject: 'defect', p_subject_id: loaded.defect.id, p_capa_id: created.id })

  if (linked.error) return { error: linked.error }
  await audit(loaded, 'machine_defect.capa_opened', 'forge_machine_defect', loaded.defect.id, { capa_id: created.id })
  refresh(machine.asset_id)

  return { id: created.id, message: `Corrective Action ${created.actionNumber} opened.` }
}

// ---------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------

export type InspectionSubmission = {
  kind: InspectionKind
  inspectorPersonnelId?: string | null
  inspectorName?: string
  inspectedOn?: string
  answers: InspectionAnswer[]
  safeguardAnswers: SafeguardAnswer[]
  notes?: string
}

export const recordMachineInspection = async (machineId: string, input: InspectionSubmission): Promise<Result & { result?: string; outOfService?: boolean; defects?: number }> => {
  const loaded = await withMachine(machineId)

  if ('error' in loaded) return { error: loaded.error }
  const kind = input?.kind

  if (kind !== 'pre_use' && kind !== 'periodic') return { error: 'Choose a pre-use or periodic inspection.' }
  if (kind === 'pre_use' && !loaded.at.inspect && !loaded.at.manage) return { error: NO_RIGHT }
  if (kind === 'periodic' && !loaded.at.manage) return { error: 'Only someone who manages machines here can record a periodic inspection.' }

  const today = todayIn(await companyTimeZone(loaded.organizationId))
  let inspectorPersonnelId: string | null = null
  let inspectorName: string | null = null
  let inspectedOn = today
  const own = await personnelForUser(loaded.organizationId, loaded.userId)
  const picked = input.inspectorPersonnelId || null

  if (kind === 'pre_use') {
    if (picked && picked !== own?.id) {
      if (!loaded.at.manage) return { error: 'You can only do a pre-use inspection as yourself.' }
      if (!isUuid(picked)) return { error: 'Choose the person doing the inspection.' }
      inspectorPersonnelId = picked
    } else if (own) {
      inspectorPersonnelId = own.id
    } else {
      return { error: loaded.at.manage ? 'Choose the person doing the inspection.' : 'Your login is not linked to a personnel record, so you cannot do a pre-use inspection.' }
    }
  } else {
    if (picked) {
      if (!isUuid(picked)) return { error: 'Choose the inspector.' }
      inspectorPersonnelId = picked
    } else {
      inspectorName = text(input.inspectorName, 200)
      if (!inspectorName) return { error: 'Name the inspector.' }
    }

    const on = dateOrNull(input.inspectedOn)

    if (!on) return { error: 'Enter the date of the inspection.' }
    if (on > today) return { error: "The inspection date can't be in the future." }
    if (daysBetween(on, today) > 30) return { error: 'Periodic inspections can be entered up to 30 days after they were done.' }
    inspectedOn = on
  }

  const [items, safeguards] = await Promise.all([loadInspectionItems(loaded.organizationId), loadSafeguards(loaded.organizationId, [loaded.machine.id])])
  const applicable = applicableItems(items, kind, loaded.machine.machine_type)
  const { answers, safeguardAnswers } = cleanAnswers(input)
  const problem = answersProblem(applicable, answers, safeguards, safeguardAnswers)

  if (problem) return { error: problem }
  if (input.notes && input.notes.length > 4000) return { error: 'Notes must be 4,000 characters or fewer.' }

  const result = await machineRpc<{ inspection_id: string; result: string; out_of_service: boolean; defects: number }>('forge_machine_record_inspection', {
    p_organization_id: loaded.organizationId,
    p_machine_id: loaded.machine.id,
    p_kind: kind,
    p_actor_user_id: loaded.userId,
    p_inspector_personnel_id: inspectorPersonnelId,
    p_inspector_name: inspectorName,
    p_inspected_on: inspectedOn,
    p_answers: answers,
    p_safeguard_answers: safeguardAnswers,
    p_notes: text(input.notes, 4000),
    p_source: 'app',
    p_qr_code_id: null
  })

  if (result.error || !result.data) return { error: result.error || 'Unable to record the inspection.' }
  const outcome = result.data

  await audit(loaded, 'machine_inspection.recorded', 'forge_machine_inspection', outcome.inspection_id, {
    machine_id: loaded.machine.id,
    kind,
    inspected_on: inspectedOn,
    inspector_personnel_id: inspectorPersonnelId,
    inspector_name: inspectorName,
    result: outcome.result,
    out_of_service: outcome.out_of_service,
    defects: outcome.defects
  })
  refresh(loaded.machine.asset_id)

  return {
    id: outcome.inspection_id,
    result: outcome.result,
    outOfService: outcome.out_of_service,
    defects: outcome.defects,
    message: outcome.result === 'pass' ? 'Inspection passed.' : outcome.out_of_service ? 'Inspection failed. The machine is out of service.' : 'Inspection recorded with defects.'
  }
}

// ---------------------------------------------------------------------------
// Settings and the company checklist (company-wide machines.manage)
// ---------------------------------------------------------------------------

const companyManager = async () => {
  const who = await signedIn()

  return who && who.rights.manage && who.rights.manage.locations === null ? who : null
}

export const saveMachineSettings = async (values: Record<string, unknown>): Promise<Result> => {
  const who = await companyManager()

  if (!who) return { error: NO_COMPANY }

  const row = {
    periodic_inspection_days: Number(values.periodic_inspection_days),
    assessment_review_months: Number(values.assessment_review_months),
    expiry_notice_days: Number(values.expiry_notice_days),
    require_loto_procedure: values.require_loto_procedure === true,
    critical_defect_out_of_service: values.critical_defect_out_of_service === true,
    medium_residual_needs_action: values.medium_residual_needs_action === true
  }

  const problems = machineSettingsProblems(row)

  if (problems.length) return { error: problems[0] }

  const { data: before } = await db().from('forge_machine_settings').select('*').eq('organization_id', who.organizationId).maybeSingle()

  const { error } = await db()
    .from('forge_machine_settings')
    .upsert({ ...row, organization_id: who.organizationId, updated_by: who.userId, updated_at: new Date().toISOString() }, { onConflict: 'organization_id' })

  if (error) return { error: friendly(error.message) }
  await audit(who, 'machine_settings.updated', 'forge_machine_settings', who.organizationId, row, before || null)
  refresh()

  return { message: 'Settings saved.' }
}

export type ChecklistItemInput = { kind?: string; label?: string; machine_groups?: string[]; critical?: boolean; allow_na?: boolean; sort_order?: string | number }

const GROUPS = Object.keys(MACHINE_GROUP_LABELS)

/** Add a company checklist item. Built-in items can't be changed; company items are archived, never deleted. */
export const addMachineChecklistItem = async (input: ChecklistItemInput): Promise<Result> => {
  const who = await companyManager()

  if (!who) return { error: NO_COMPANY }
  const label = text(input?.label, 300)

  if (!label) return { error: 'Enter the checklist item.' }
  if (input.kind !== 'pre_use' && input.kind !== 'periodic') return { error: 'Choose pre-use or periodic.' }
  const groups = [...new Set((input.machine_groups || []).filter(Boolean))]

  if (groups.some(group => !GROUPS.includes(group))) return { error: 'Unknown machine group.' }
  const sort = input.sort_order === undefined || input.sort_order === '' ? 500 : Number(input.sort_order)

  if (!Number.isInteger(sort) || sort < 0 || sort > 10000) return { error: 'Order must be a whole number from 0 to 10,000.' }

  const row = {
    kind: input.kind,
    label,
    machine_groups: groups.length && groups.length < GROUPS.length ? groups : null,
    critical: input.critical !== false,
    allow_na: input.allow_na === true,
    sort_order: sort
  }

  const { data, error } = await db()
    .from('forge_machine_inspection_items')
    .insert({ ...row, organization_id: who.organizationId })
    .select('id')
    .single()

  if (error || !data) return { error: error ? friendly(error.message) : 'Unable to add the item.' }
  await audit(who, 'machine_checklist_item.added', 'forge_machine_settings', who.organizationId, { id: data.id, ...row })
  refresh()

  return { id: data.id, message: 'Checklist item added.' }
}

export const setMachineChecklistItemArchived = async (itemId: string, archived: boolean): Promise<Result> => {
  const who = await companyManager()

  if (!who) return { error: NO_COMPANY }
  if (!isUuid(itemId)) return { error: 'Checklist item not found.' }

  const { data, error } = await db()
    .from('forge_machine_inspection_items')
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq('organization_id', who.organizationId)
    .eq('id', itemId)
    .select('id, label')
    .maybeSingle()

  if (error) return { error: error.message }
  if (!data) return { error: 'Built-in checklist items can’t be changed.' }
  await audit(who, archived ? 'machine_checklist_item.archived' : 'machine_checklist_item.restored', 'forge_machine_settings', who.organizationId, { id: itemId, label: data.label, archived })
  refresh()

  return { message: archived ? 'Checklist item archived.' : 'Checklist item restored.' }
}
