'use server'

import { revalidatePath } from 'next/cache'

import type { DamageInputValues, DockCheckValues, InspectionSubmission } from '@/app/(back)/warehouse/shared'
import { cleanDamage, cleanDockCheck, cleanInspection, friendly, rackPhotoPrefix } from '@/app/(back)/warehouse/shared'
import { recordScanEvent } from '@/lib/forgeScanContext'
import { loadDockCheck, loadRack, warehouseRpc } from '@/lib/forgeWarehouseAccess'

import { loadScanWarehouseContext, scanWarehouseRights } from './context'

/**
 * Port slice 24: rack damage, rack inspections and dock checks from a QR code. Only the token and the typed values
 * come from the browser; the QR, the rack or dock and the viewer are resolved again here, and the reporter or
 * inspector is always the viewer. An employee identified by number reports with no login: the reporter name is
 * theirs and the source is 'qr'.
 */

type Result = { error?: string; id?: string; message?: string; status?: string; result?: string }

const refresh = () => revalidatePath('/warehouse', 'layout')

export const scanReportRackDamage = async (token: string, item: DamageInputValues): Promise<Result> => {
  const loaded = await loadScanWarehouseContext(token, 'rack')

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind !== 'rack') return { error: 'This QR code is not for a rack.' }
  const { qr, viewer, rack } = loaded

  if (viewer.kind === 'anonymous') return { error: 'Enter your employee number on the scan page first.' }
  const rights = await scanWarehouseRights(qr, viewer, rack.location_id)

  if (!rights.report) {
    await recordScanEvent({ qr, action: 'report_issue', viewer, result: 'denied', recordType: 'warehouse_rack', recordId: rack.id, metadata: { kind: 'warehouse_rack_damage' } })

    return { error: 'You do not have permission to report rack damage here.' }
  }

  const clean = cleanDamage(item, rackPhotoPrefix(qr.organizationId, rack.id))

  if ('error' in clean) return { error: clean.error }

  const result = await warehouseRpc<string>('forge_warehouse_report_damage', {
    p_organization_id: qr.organizationId,
    p_actor_user_id: viewer.kind === 'user' ? viewer.userId : null,
    p_rack_id: rack.id,
    p_via: 'qr',

    // The QR form asks only for the cause, never a forklift (slice 24d).
    p_item: { ...clean.row, forklift_id: '', reporter_name: viewer.name }
  })

  const after = result.data ? await loadRack(qr.organizationId, rack.id) : null

  await recordScanEvent({
    qr,
    action: 'report_issue',
    viewer,
    result: result.data ? 'ok' : 'failed',
    recordType: 'warehouse_rack',
    recordId: rack.id,
    metadata: { kind: 'warehouse_rack_damage', damage_id: result.data || null, severity: clean.row.severity || null, rack_status: after?.status || null }
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to report the damage.') }
  refresh()

  return { id: result.data, status: after?.status, message: after?.status === 'out_of_service' ? 'Damage reported. The rack is out of service: keep clear and do not load it.' : 'Damage reported. Thank you.' }
}

export const scanInspectRack = async (token: string, input: InspectionSubmission): Promise<Result> => {
  const loaded = await loadScanWarehouseContext(token, 'rack')

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind !== 'rack') return { error: 'This QR code is not for a rack.' }
  const { qr, viewer, rack } = loaded

  if (viewer.kind !== 'user') return { error: 'Sign in to inspect racks.' }
  if (!(await scanWarehouseRights(qr, viewer, rack.location_id)).inspect) return { error: 'You do not have permission to inspect racks here.' }
  const clean = cleanInspection(qr.organizationId, rack.id, input)

  if ('error' in clean) return { error: clean.error }

  const result = await warehouseRpc<string>('forge_warehouse_rack_inspect', {
    p_organization_id: qr.organizationId,
    p_actor_user_id: viewer.userId,
    p_rack_id: rack.id,
    p_data: clean.data,
    p_damage: clean.damage.map(item => ({ ...item, forklift_id: '' }))
  })

  const after = result.data ? await loadRack(qr.organizationId, rack.id) : null

  await recordScanEvent({
    qr,
    action: 'inspection_complete',
    viewer,
    result: result.data ? 'ok' : 'failed',
    recordType: 'warehouse_rack',
    recordId: rack.id,
    metadata: { kind: 'warehouse_rack_inspection', inspection_id: result.data || null, inspection_kind: clean.data.kind, damage: clean.damage.length, rack_status: after?.status || null }
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to record the inspection.') }
  refresh()

  return {
    id: result.data,
    status: after?.status,
    message: after?.status === 'out_of_service' ? 'Inspection recorded. The rack is out of service: offload the damaged bays now.' : 'Inspection recorded.'
  }
}

export const scanDockCheck = async (token: string, values: DockCheckValues): Promise<Result> => {
  const loaded = await loadScanWarehouseContext(token, 'dock')

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind !== 'dock') return { error: 'This QR code is not for a dock door.' }
  const { qr, viewer, dock } = loaded

  if (viewer.kind !== 'user') return { error: 'Sign in to do dock checks.' }
  if (!(await scanWarehouseRights(qr, viewer, dock.location_id)).dockCheck) return { error: 'You do not have permission to do dock checks here.' }
  const data = cleanDockCheck(values)
  const result = await warehouseRpc<string>('forge_warehouse_dock_check', { p_organization_id: qr.organizationId, p_actor_user_id: viewer.userId, p_dock_id: dock.id, p_data: data })
  const check = result.data ? await loadDockCheck(qr.organizationId, result.data) : null

  await recordScanEvent({
    qr,
    action: 'inspection_complete',
    viewer,
    result: result.data ? 'ok' : 'failed',
    recordType: 'warehouse_dock_check',
    recordId: result.data || null,
    metadata: { kind: 'warehouse_dock_check', dock_id: dock.id, result: check?.result || null }
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to record the dock check.') }
  refresh()

  return {
    id: result.data,
    result: check?.result,
    message: check?.result === 'unsafe' ? 'Not safe: do not load or unload this trailer until the problems are fixed.' : 'Safe to load or unload.'
  }
}
