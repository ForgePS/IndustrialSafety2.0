import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { mfgRights, rightsAt } from '@/lib/forgeManufacturingAccess'
import { loadLine } from '@/lib/forgeManufacturingServer'
import type { Line } from '@/lib/forgeManufacturingServer'
import type { ScanQr, ScanTarget } from '@/lib/forgeScanContext'
import { loadScanQr, loadScanTarget, resolveScanViewer } from '@/lib/forgeScanContext'
import type { ScanViewer } from '@/lib/forgeScanRules'

/**
 * Port slice 25: everything a production line QR page needs, loaded fresh from the token on every page load and every
 * submit. Nothing comes from the browser except the token.
 */

export type ScanMfgContext =
  | { kind: 'unavailable' }
  | { kind: 'wrong_target'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer }
  | { kind: 'line'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; line: Line }

export const loadScanMfgContext = async (token: string): Promise<ScanMfgContext> => {
  const qr = await loadScanQr(String(token || ''))

  if (!qr) return { kind: 'unavailable' }
  const target = await loadScanTarget(qr)

  if (!target) return { kind: 'unavailable' }
  const viewer = await resolveScanViewer(qr)

  if (target.type === 'mfg_line') {
    const line = await loadLine(qr.organizationId, target.id)

    if (line && line.status !== 'archived') return { kind: 'line', qr, target, viewer, line }
  }

  return { kind: 'wrong_target', qr, target, viewer }
}

/**
 * What the viewer may do at the line's location from the QR. Anyone identified by employee number on this QR may
 * report a safety stop, and so may anyone giving their name on a public QR (stopping a line for safety must never wait
 * for a login); the startup check needs a signed-in member who operates lines at the location.
 */
export const scanMfgRights = async (qr: ScanQr, viewer: ScanViewer, locationId: string) => {
  if (viewer.kind === 'employee') return { report: true, operate: false, manage: false }
  if (viewer.kind === 'anonymous') return { report: qr.accessMode === 'public_report', operate: false, manage: false }
  const access = await getEffectiveTenantAccess({ organizationId: qr.organizationId, userId: viewer.userId })
  const here = rightsAt(await mfgRights(qr.organizationId, viewer.userId, access), locationId)

  return { report: here.report, operate: here.operate, manage: here.manage }
}
