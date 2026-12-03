import { craneForAsset, craneRights, rightsAt } from '@/lib/forgeCraneAccess'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import type { ScanQr, ScanTarget } from '@/lib/forgeScanContext'
import { loadScanQr, loadScanTarget, resolveScanViewer } from '@/lib/forgeScanContext'
import type { ScanViewer } from '@/lib/forgeScanRules'

/**
 * Port slice 20 follow-up: everything a QR shift (frequent) crane inspection needs, loaded fresh from the token on
 * every page load and every submit. The asset must still have a crane profile and be in service.
 */

type LoadedCrane = NonNullable<Awaited<ReturnType<typeof craneForAsset>>>

export type ScanCraneContext =
  | { kind: 'unavailable' }
  | { kind: 'not_crane'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer }
  | { kind: 'blocked'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; crane: LoadedCrane; retired: boolean }
  | { kind: 'ok'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; crane: LoadedCrane }

export const loadScanCraneContext = async (token: string): Promise<ScanCraneContext> => {
  const qr = await loadScanQr(String(token || ''))

  if (!qr) return { kind: 'unavailable' }

  const target = await loadScanTarget(qr)

  if (!target) return { kind: 'unavailable' }

  const viewer = await resolveScanViewer(qr)

  if (target.type !== 'asset') return { kind: 'not_crane', qr, target, viewer }

  const crane = await craneForAsset(qr.organizationId, target.id)

  if (!crane) return { kind: 'not_crane', qr, target, viewer }

  const retired = Boolean(crane.asset.retired_at) || crane.asset.status === 'retired'

  if (retired || crane.asset.status === 'out_of_service') return { kind: 'blocked', qr, target, viewer, crane, retired }

  return { kind: 'ok', qr, target, viewer, crane }
}

/**
 * Who may do the inspection from the QR: an employee identified by number on this QR, or a signed-in member whose
 * cranes.inspect (or cranes.manage) reaches the crane's location. Either way the inspector is the viewer's own
 * personnel record.
 */
export const viewerMayInspectCrane = async (qr: ScanQr, viewer: ScanViewer, crane: LoadedCrane) => {
  if (viewer.kind === 'employee') return true
  if (viewer.kind !== 'user') return false
  const access = await getEffectiveTenantAccess({ organizationId: qr.organizationId, userId: viewer.userId })
  const here = rightsAt(await craneRights(qr.organizationId, viewer.userId, access), crane.asset.location_id)

  return here.inspect || here.manage
}
