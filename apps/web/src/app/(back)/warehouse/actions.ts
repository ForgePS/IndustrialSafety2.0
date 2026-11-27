'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { createCapaForSource } from '@/lib/forgeCapaCreate'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { parseScanAccessMode } from '@/lib/forgeScanRules'
import { companyWide, covers, loadDamage, loadDock, loadDockCheck, loadRack, loadZone, rightsAt, warehouseRpc } from '@/lib/forgeWarehouseAccess'
import type { Rack } from '@/lib/forgeWarehouseAccess'
import { COMPONENT_LABELS, isUuid, warehouseSettingsProblems } from '@/lib/forgeWarehouseRules'
import type { WarehouseSettings } from '@/lib/forgeWarehouseRules'
import { warehouseSession } from '@/lib/forgeWarehouseServer'
import type { WarehouseSession } from '@/lib/forgeWarehouseServer'

import type { CapaValues, DamageInputValues, DockCheckValues, DockValues, InspectionSubmission, RackValues, ZoneValues } from './shared'
import { cleanCapaValues, cleanDamage, cleanDock, cleanDockCheck, cleanInspection, cleanRack, cleanZone, friendly, rackPhotoPrefix, text } from './shared'

/**
 * Port slice 24: zone, rack, inspection, damage, dock, dock check, corrective action, QR code and settings actions.
 * Every action finds the signed-in person's rights again and checks them against the record's location, whatever the
 * page showed. Writes go through the database workflow functions, whose errors are plain language and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string; status?: string }

const db = () => createServiceRoleClient() as any

const NO_RIGHT = 'You do not have permission to do that here.'
const NOT_FOUND = "That record wasn't found, or you can't change it."

const audit = (who: WarehouseSession, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null, beforeValue: Record<string, unknown> | null = null, reason: string | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, beforeValue, afterValue, reason }).catch(() => {})

const refresh = () => revalidatePath('/warehouse', 'layout')

const actor = (who: WarehouseSession) => ({ p_organization_id: who.organizationId, p_actor_user_id: who.userId })

// ---------------------------------------------------------------------------
// Zones
// ---------------------------------------------------------------------------

/** Add a zone (no id) or change one. Managers at both the old and the new location. */
export const saveZone = async (zoneId: string | null, values: ZoneValues): Promise<Result> => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const data = cleanZone(values)

  if (!covers(who.rights.manage, data.location_id)) return { error: "You can't manage warehouse safety at that location." }
  let before: Record<string, unknown> | null = null

  if (zoneId) {
    const zone = await loadZone(who.organizationId, zoneId)

    if (!zone || zone.archived_at || !covers(who.rights.manage, zone.location_id)) return { error: NOT_FOUND }
    before = zone as unknown as Record<string, unknown>
  }

  const result = await warehouseRpc<string>('forge_warehouse_zone_save', { ...actor(who), p_zone_id: zoneId, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to save the zone.') }
  await audit(who, zoneId ? 'warehouse_zone.updated' : 'warehouse_zone.created', 'forge_warehouse_zone', result.data, data, before)
  refresh()

  return { id: result.data, message: zoneId ? 'Zone saved.' : 'Zone added.' }
}

export const archiveZone = async (zoneId: string): Promise<Result> => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const zone = await loadZone(who.organizationId, zoneId)

  if (!zone || zone.archived_at || !covers(who.rights.manage, zone.location_id)) return { error: NOT_FOUND }
  const result = await warehouseRpc('forge_warehouse_zone_archive', { ...actor(who), p_zone_id: zone.id })

  if (result.error) return { error: result.error }
  await audit(who, 'warehouse_zone.archived', 'forge_warehouse_zone', zone.id, { archived: true })
  refresh()

  return { message: 'Zone removed.' }
}

// ---------------------------------------------------------------------------
// Racks
// ---------------------------------------------------------------------------

/** The person and the rack (in this company, not removed), with what they may do at its location. */
const withRack = async (rackId: string, { allowRemoved = false } = {}) => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const rack = await loadRack(who.organizationId, rackId)

  if (!rack || (!allowRemoved && rack.status === 'removed')) return { error: NOT_FOUND }
  const here = rightsAt(who.rights, rack.location_id)

  if (!here.view) return { error: NOT_FOUND }

  return { who, rack, here }
}

export const saveRack = async (rackId: string | null, values: RackValues): Promise<Result> => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const data = cleanRack(values)

  if (!covers(who.rights.manage, data.location_id)) return { error: "You can't manage racks at that location." }
  let before: Rack | null = null

  if (rackId) {
    before = await loadRack(who.organizationId, rackId)
    if (!before || before.status === 'removed' || !covers(who.rights.manage, before.location_id)) return { error: NOT_FOUND }
  }

  const result = await warehouseRpc<string>('forge_warehouse_rack_save', { ...actor(who), p_rack_id: rackId, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to save the rack.') }
  await audit(who, rackId ? 'warehouse_rack.updated' : 'warehouse_rack.created', 'forge_warehouse_rack', result.data, data, before as unknown as Record<string, unknown> | null)
  refresh()

  return { id: result.data, message: rackId ? 'Rack saved.' : 'Rack added.' }
}

export const removeRack = async (rackId: string, note: string): Promise<Result> => {
  const loaded = await withRack(rackId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  const clean = text(note, 1000)

  if (!clean) return { error: 'Say why the rack is removed (for example dismantled or relocated).' }
  const result = await warehouseRpc('forge_warehouse_rack_remove', { ...actor(loaded.who), p_rack_id: loaded.rack.id, p_note: clean })

  if (result.error) return { error: result.error }
  await audit(loaded.who, 'warehouse_rack.removed', 'forge_warehouse_rack', loaded.rack.id, { status: 'removed' }, { status: loaded.rack.status }, clean)
  refresh()

  return { message: 'Rack removed.' }
}

export const inspectRack = async (rackId: string, input: InspectionSubmission): Promise<Result> => {
  const loaded = await withRack(rackId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.inspect && !loaded.here.manage) return { error: 'You do not have permission to inspect racks here.' }
  const clean = cleanInspection(loaded.who.organizationId, loaded.rack.id, input)

  if ('error' in clean) return { error: clean.error }
  const result = await warehouseRpc<string>('forge_warehouse_rack_inspect', { ...actor(loaded.who), p_rack_id: loaded.rack.id, p_data: clean.data, p_damage: clean.damage })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to record the inspection.') }
  const after = await loadRack(loaded.who.organizationId, loaded.rack.id)

  await audit(loaded.who, 'warehouse_rack.inspected', 'forge_warehouse_rack_inspection', result.data, { rack_id: loaded.rack.id, kind: clean.data.kind, damage: clean.damage.length, status: after?.status })
  refresh()

  return {
    id: result.data,
    status: after?.status,
    message:
      after?.status === 'out_of_service'
        ? 'Inspection recorded. The rack is out of service: offload the damaged bays now.'
        : after?.status === 'restricted'
          ? 'Inspection recorded. The rack is restricted until the amber damage is repaired.'
          : 'Inspection recorded.'
  }
}

export const reportRackDamage = async (rackId: string, item: DamageInputValues): Promise<Result> => {
  const loaded = await withRack(rackId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.report && !loaded.here.inspect && !loaded.here.manage) return { error: 'You do not have permission to report damage here.' }
  const clean = cleanDamage(item, rackPhotoPrefix(loaded.who.organizationId, loaded.rack.id))

  if ('error' in clean) return { error: clean.error }
  const result = await warehouseRpc<string>('forge_warehouse_report_damage', { ...actor(loaded.who), p_rack_id: loaded.rack.id, p_via: 'report', p_item: { ...clean.row, reporter_name: '' } })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to report the damage.') }
  const after = await loadRack(loaded.who.organizationId, loaded.rack.id)

  await audit(loaded.who, 'warehouse_damage.reported', 'forge_warehouse_rack_damage', result.data, { rack_id: loaded.rack.id, ...clean.row })
  refresh()

  return { id: result.data, status: after?.status, message: after?.status === 'out_of_service' ? 'Damage reported. The rack is out of service.' : 'Damage reported.' }
}

/** The damage and its rack, with what the person may do at the rack's location. */
const withDamage = async (damageId: string) => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const damage = await loadDamage(who.organizationId, damageId)

  if (!damage) return { error: NOT_FOUND }
  const rack = await loadRack(who.organizationId, damage.rack_id)

  if (!rack) return { error: NOT_FOUND }
  const here = rightsAt(who.rights, rack.location_id)

  if (!here.view) return { error: NOT_FOUND }

  return { who, damage, rack, here }
}

export const offloadDamage = async (damageId: string, note: string): Promise<Result> => {
  const loaded = await withDamage(damageId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.inspect && !loaded.here.manage) return { error: NO_RIGHT }
  const result = await warehouseRpc('forge_warehouse_damage_offload', { ...actor(loaded.who), p_damage_id: loaded.damage.id, p_note: text(note, 1000) })

  if (result.error) return { error: result.error }
  await audit(loaded.who, 'warehouse_damage.offloaded', 'forge_warehouse_rack_damage', loaded.damage.id, { offloaded: true, note: text(note, 1000) })
  refresh()

  return { message: 'Marked offloaded and isolated.' }
}

export const repairDamage = async (damageId: string, note: string): Promise<Result> => {
  const loaded = await withDamage(damageId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: 'Only someone who manages warehouse safety here can sign off a repair.' }
  const clean = text(note, 2000)

  if (!clean) return { error: 'Say what was replaced or who confirmed the rack is safe.' }
  const result = await warehouseRpc<string>('forge_warehouse_damage_repair', { ...actor(loaded.who), p_damage_id: loaded.damage.id, p_note: clean })

  if (result.error) return { error: result.error }
  await audit(loaded.who, 'warehouse_damage.repaired', 'forge_warehouse_rack_damage', loaded.damage.id, { status: 'repaired', rack_status: result.data }, { status: 'open' }, clean)
  refresh()

  return { status: result.data, message: result.data === 'in_service' ? 'Repair signed off. The rack is back in service.' : 'Repair signed off.' }
}

/** Open a corrective action for amber or red damage (once) and link it. */
export const openDamageCapa = async (damageId: string, values: CapaValues): Promise<Result> => {
  const loaded = await withDamage(damageId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  const { damage, rack, who } = loaded

  if (damage.severity === 'green') return { error: 'Green damage is recorded and rechecked; it needs no corrective action.' }
  if (damage.capa_id) return { error: 'This damage already has a corrective action.' }
  const clean = await cleanCapaValues(who.organizationId, values)

  if ('error' in clean) return { error: clean.error }
  const where = [damage.bay ? `bay ${damage.bay}` : '', damage.level ? `level ${damage.level}` : ''].filter(Boolean).join(', ')

  const created = await createCapaForSource({
    organizationId: who.organizationId,
    actorUserId: who.userId,
    source: { type: 'warehouse_rack_damage', id: damage.id, reference: rack.rack_number, linkResourceType: 'warehouse_rack', linkResourceId: rack.id },
    values: {
      title: clean.title,
      description:
        (clean.description ? clean.description + '\n\n' : '') +
        `From ${damage.severity} damage on rack ${rack.rack_number} (${rack.label}): ${COMPONENT_LABELS[damage.component as keyof typeof COMPONENT_LABELS] || damage.component}${where ? ' at ' + where : ''}. ${damage.description.slice(0, 500)}`,
      action_type: 'corrective',
      severity: clean.severity,
      location_id: rack.location_id,
      division_id: null,
      due_at: new Date(clean.dueOn + 'T12:00:00Z').toISOString(),
      assigned_personnel_id: clean.owner
    },
    createdMessage: `Corrective Action created from rack damage on ${rack.rack_number}`
  })

  if ('error' in created) return { error: 'Unable to open the corrective action: ' + created.error }
  const linked = await warehouseRpc('forge_warehouse_link_capa', { ...actor(who), p_kind: 'damage', p_subject_id: damage.id, p_capa_id: created.id })

  if (linked.error) return { error: linked.error }
  await audit(who, 'warehouse_damage.capa_opened', 'forge_warehouse_rack_damage', damage.id, { capa_id: created.id })
  refresh()

  return { id: created.id, message: `Corrective Action ${created.actionNumber} opened.` }
}

// ---------------------------------------------------------------------------
// Docks and dock checks
// ---------------------------------------------------------------------------

export const saveDock = async (dockId: string | null, values: DockValues): Promise<Result> => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const data = cleanDock(values)

  if (!covers(who.rights.manage, data.location_id)) return { error: "You can't manage docks at that location." }
  let before: Record<string, unknown> | null = null

  if (dockId) {
    const dock = await loadDock(who.organizationId, dockId)

    if (!dock || dock.archived_at || !covers(who.rights.manage, dock.location_id)) return { error: NOT_FOUND }
    before = dock as unknown as Record<string, unknown>
  }

  const result = await warehouseRpc<string>('forge_warehouse_dock_save', { ...actor(who), p_dock_id: dockId, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to save the dock.') }
  await audit(who, dockId ? 'warehouse_dock.updated' : 'warehouse_dock.created', 'forge_warehouse_dock', result.data, data, before)
  refresh()

  return { id: result.data, message: dockId ? 'Dock saved.' : 'Dock added.' }
}

export const recordDockCheck = async (dockId: string, values: DockCheckValues): Promise<Result & { result?: string }> => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const dock = await loadDock(who.organizationId, dockId)

  if (!dock || dock.archived_at || !rightsAt(who.rights, dock.location_id).view) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, dock.location_id).inspect) return { error: 'You do not have permission to do dock checks here.' }
  const data = cleanDockCheck(values)
  const result = await warehouseRpc<string>('forge_warehouse_dock_check', { ...actor(who), p_dock_id: dock.id, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to record the dock check.') }
  const check = await loadDockCheck(who.organizationId, result.data)

  await audit(who, 'warehouse_dock.checked', 'forge_warehouse_dock_check', result.data, { dock_id: dock.id, trailer_number: data.trailer_number, result: check?.result })
  refresh()

  return {
    id: result.data,
    result: check?.result,
    message: check?.result === 'unsafe' ? 'Not safe: do not load or unload this trailer until the problems are fixed.' : 'Safe to load or unload.'
  }
}

const withCheck = async (checkId: string) => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  const check = await loadDockCheck(who.organizationId, checkId)

  if (!check) return { error: NOT_FOUND }
  const dock = await loadDock(who.organizationId, check.dock_id)

  if (!dock) return { error: NOT_FOUND }
  const here = rightsAt(who.rights, dock.location_id)

  if (!here.view) return { error: NOT_FOUND }

  return { who, check, dock, here }
}

export const releaseTrailer = async (checkId: string): Promise<Result> => {
  const loaded = await withCheck(checkId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.inspect) return { error: NO_RIGHT }
  if (loaded.check.released_at) return { error: 'This trailer was already released.' }
  const result = await warehouseRpc('forge_warehouse_dock_release', { ...actor(loaded.who), p_check_id: loaded.check.id })

  if (result.error) return { error: result.error }
  await audit(loaded.who, 'warehouse_dock.released', 'forge_warehouse_dock_check', loaded.check.id, { released: true })
  refresh()

  return { message: `Trailer ${loaded.check.trailer_number} released.` }
}

export const openDockCheckCapa = async (checkId: string, values: CapaValues): Promise<Result> => {
  const loaded = await withCheck(checkId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  const { check, dock, who } = loaded

  if (check.result !== 'unsafe') return { error: 'Only an unsafe dock check needs a corrective action.' }
  if (check.capa_id) return { error: 'This dock check already has a corrective action.' }
  const clean = await cleanCapaValues(who.organizationId, values)

  if ('error' in clean) return { error: clean.error }

  const created = await createCapaForSource({
    organizationId: who.organizationId,
    actorUserId: who.userId,
    source: { type: 'warehouse_dock_check', id: check.id, reference: check.check_number },
    values: {
      title: clean.title,
      description: (clean.description ? clean.description + '\n\n' : '') + `From dock check ${check.check_number} at door ${dock.door_number}, trailer ${check.trailer_number}: ${check.problems.join(' ')}`.slice(0, 3000),
      action_type: 'corrective',
      severity: clean.severity,
      location_id: dock.location_id,
      division_id: null,
      due_at: new Date(clean.dueOn + 'T12:00:00Z').toISOString(),
      assigned_personnel_id: clean.owner
    },
    createdMessage: `Corrective Action created from dock check ${check.check_number}`
  })

  if ('error' in created) return { error: 'Unable to open the corrective action: ' + created.error }
  const linked = await warehouseRpc('forge_warehouse_link_capa', { ...actor(who), p_kind: 'dock_check', p_subject_id: check.id, p_capa_id: created.id })

  if (linked.error) return { error: linked.error }
  await audit(who, 'warehouse_dock_check.capa_opened', 'forge_warehouse_dock_check', check.id, { capa_id: created.id })
  refresh()

  return { id: created.id, message: `Corrective Action ${created.actionNumber} opened.` }
}

// ---------------------------------------------------------------------------
// QR codes on racks and dock doors
// ---------------------------------------------------------------------------

/**
 * Make a QR sticker for a rack or a dock door: warehouse.manage at its location and permission to create QR codes. It
 * always opens the scan menu; the access mode says whether people without a login may identify by employee number.
 */
export const createWarehouseQr = async (targetType: 'warehouse_rack' | 'warehouse_dock', targetId: string, accessMode: string): Promise<Result> => {
  const who = await warehouseSession()

  if (!who) return { error: NO_RIGHT }
  if (!(await tenantPermissionOrNull('qr_management.create'))) return { error: 'You do not have permission to create QR codes.' }
  if (targetType !== 'warehouse_rack' && targetType !== 'warehouse_dock') return { error: 'Choose a rack or a dock door.' }
  if (!isUuid(targetId)) return { error: NOT_FOUND }

  const target =
    targetType === 'warehouse_rack'
      ? await loadRack(who.organizationId, targetId).then(rack => (rack && rack.status !== 'removed' ? { locationId: rack.location_id, name: `Rack ${rack.rack_number} ${rack.label}` } : null))
      : await loadDock(who.organizationId, targetId).then(dock => (dock && !dock.archived_at ? { locationId: dock.location_id, name: `Dock door ${dock.door_number}` } : null))

  if (!target) return { error: NOT_FOUND }
  if (!covers(who.rights.manage, target.locationId)) return { error: NO_RIGHT }
  const mode = parseScanAccessMode(accessMode)
  const supabase = db()
  const { data: qrNumber, error: numberError } = await supabase.rpc('next_forge_qr_number', { p_organization_id: who.organizationId })

  if (numberError || !qrNumber) return { error: 'Unable to number the QR code.' }

  const { data: qr, error } = await supabase
    .from('forge_qr_codes')
    .insert({
      organization_id: who.organizationId,
      qr_number: qrNumber,
      name: target.name.slice(0, 200),
      status: 'active',
      target_type: targetType,
      target_id: targetId,
      default_action: 'scan_menu',
      access_mode: mode,
      action_config: { reportIssue: false, markOutOfService: false, returnToService: false, history: false, lotoView: false },
      created_by: who.userId,
      updated_by: who.userId
    })
    .select('id, qr_number')
    .single()

  if (error || !qr) return { error: 'Unable to create the QR code: ' + (error?.message || 'no row') }
  await supabase
    .from('forge_creator_audit_log')
    .insert({ actor_user_id: who.userId, organization_id: who.organizationId, action: 'qr.created', entity_type: 'managed_qr_code', entity_id: qr.id, before_value: null, after_value: { target_type: targetType, target_id: targetId, access_mode: mode } })
  refresh()
  revalidatePath('/qr')

  return { id: qr.id, message: `QR code ${qr.qr_number} created.` }
}

// ---------------------------------------------------------------------------
// Settings (company-wide warehouse.manage)
// ---------------------------------------------------------------------------

export const saveWarehouseSettings = async (values: Record<string, unknown>): Promise<Result> => {
  const who = await warehouseSession()

  if (!who || !companyWide(who.rights.manage)) return { error: 'Only someone who manages warehouse safety for the whole company can change these settings.' }

  const row: WarehouseSettings = {
    internal_rack_days: Number(values.internal_rack_days),
    expert_rack_days: Number(values.expert_rack_days),
    amber_repair_days: Number(values.amber_repair_days),
    sprinkler_clearance_in: Number(values.sprinkler_clearance_in),
    esfr_clearance_in: Number(values.esfr_clearance_in),
    reminder_days: Number(values.reminder_days)
  }

  const problems = warehouseSettingsProblems(row)

  if (problems.length) return { error: problems[0] }
  const { data: before } = await db().from('forge_warehouse_settings').select('*').eq('organization_id', who.organizationId).maybeSingle()
  const result = await warehouseRpc('forge_warehouse_save_settings', { ...actor(who), p_data: row })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, 'warehouse_settings.updated', 'forge_warehouse_settings', who.organizationId, row, before || null)
  refresh()

  return { message: 'Settings saved.' }
}
