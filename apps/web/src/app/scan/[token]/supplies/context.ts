import type { ScanQr, ScanTarget } from '@/lib/forgeScanContext'
import { loadScanQr, loadScanTarget, resolveScanViewer } from '@/lib/forgeScanContext'
import type { ScanViewer } from '@/lib/forgeScanRules'
import type { Station } from '@/lib/forgeSupplyRequests'
import { loadStation } from '@/lib/forgeSupplyRequests'

/**
 * Port slice 28b: everything a request station page needs, loaded fresh from the token on every page load and every
 * submit. The station must still be taking requests.
 */
export type ScanSupplyContext =
  | { kind: 'unavailable' }
  | { kind: 'not_station'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer }
  | { kind: 'paused'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; station: Station }
  | { kind: 'ok'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; station: Station }

export const loadScanSupplyContext = async (token: string): Promise<ScanSupplyContext> => {
  const qr = await loadScanQr(String(token || ''))

  if (!qr) return { kind: 'unavailable' }
  const target = await loadScanTarget(qr)

  if (!target) return { kind: 'unavailable' }
  const viewer = await resolveScanViewer(qr)

  if (target.type !== 'supply_station') return { kind: 'not_station', qr, target, viewer }
  const station = await loadStation(qr.organizationId, target.id)

  if (!station || station.status === 'archived') return { kind: 'unavailable' }
  if (station.status !== 'active') return { kind: 'paused', qr, target, viewer, station }

  return { kind: 'ok', qr, target, viewer, station }
}

/**
 * Who the request is from. An identified employee (or a signed-in member linked to personnel) asks as themselves;
 * anyone else only as a contractor or visitor, and only at a station that takes those on a QR code open to anyone.
 */
export const scanRequester = (qr: ScanQr, viewer: ScanViewer, station: Station) => {
  if (viewer.kind !== 'anonymous' && viewer.personnelId)
    return { kind: 'employee' as const, personnelId: viewer.personnelId, name: viewer.name }
  if (station.allow_contractors && qr.accessMode === 'public_report') return { kind: 'guest' as const }

  return null
}
