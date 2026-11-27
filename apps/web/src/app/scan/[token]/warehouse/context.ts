import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import type { ScanQr, ScanTarget } from '@/lib/forgeScanContext'
import { loadScanQr, loadScanTarget, resolveScanViewer } from '@/lib/forgeScanContext'
import type { ScanViewer } from '@/lib/forgeScanRules'
import { loadDock, loadRack, rightsAt, warehouseRights } from '@/lib/forgeWarehouseAccess'
import type { Dock, Rack } from '@/lib/forgeWarehouseAccess'

/**
 * Port slice 24: everything a rack or dock-door QR page needs, loaded fresh from the token on every page load and
 * every submit. Nothing comes from the browser except the token.
 */

export type ScanWarehouseContext =
  | { kind: 'unavailable' }
  | { kind: 'wrong_target'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer }
  | { kind: 'rack'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; rack: Rack }
  | { kind: 'dock'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; dock: Dock }

export const loadScanWarehouseContext = async (token: string, want: 'rack' | 'dock'): Promise<ScanWarehouseContext> => {
  const qr = await loadScanQr(String(token || ''))

  if (!qr) return { kind: 'unavailable' }
  const target = await loadScanTarget(qr)

  if (!target) return { kind: 'unavailable' }
  const viewer = await resolveScanViewer(qr)

  if (want === 'rack' && target.type === 'warehouse_rack') {
    const rack = await loadRack(qr.organizationId, target.id)

    if (rack && rack.status !== 'removed') return { kind: 'rack', qr, target, viewer, rack }
  }

  if (want === 'dock' && target.type === 'warehouse_dock') {
    const dock = await loadDock(qr.organizationId, target.id)

    if (dock && !dock.archived_at) return { kind: 'dock', qr, target, viewer, dock }
  }

  return { kind: 'wrong_target', qr, target, viewer }
}

/**
 * What the viewer may do at the rack's or dock's location from the QR. An employee identified by number on this QR
 * may report damage (like the machine defect report); inspections and dock checks need a signed-in member whose
 * warehouse permission reaches the location.
 */
export const scanWarehouseRights = async (qr: ScanQr, viewer: ScanViewer, locationId: string) => {
  if (viewer.kind === 'employee') return { report: true, inspect: false, manage: false, dockCheck: false }
  if (viewer.kind !== 'user') return { report: false, inspect: false, manage: false, dockCheck: false }
  const access = await getEffectiveTenantAccess({ organizationId: qr.organizationId, userId: viewer.userId })
  const here = rightsAt(await warehouseRights(qr.organizationId, viewer.userId, access), locationId)

  return { report: here.report || here.inspect || here.manage, inspect: here.inspect || here.manage, manage: here.manage, dockCheck: here.inspect }
}
