import type { PhotoFailure } from '@/lib/forgeInspectionPhotos'
import { resolveForgeResource, type ResolvedForgeResource } from '@/lib/forgeResourceRegistry'
import { loadScanQr, resolveScanViewer } from '@/lib/forgeScanContext'
import { loadEmployeeScanInspection } from '@/lib/forgeScanInspections'

/** The identified employee's own unfinished inspection on this QR code, for its photos. */
export const scanInspectionForPhotos = async (token: string, inspectionId: string | null): Promise<{ inspection: ResolvedForgeResource; name: string } | PhotoFailure> => {
  const qr = await loadScanQr(token)

  if (!qr) return { error: 'This QR code is no longer active.', status: 404 }

  const viewer = await resolveScanViewer(qr)

  if (viewer.kind !== 'employee') return { error: 'Enter your employee number on the scan page first.', status: 403 }

  const own = await loadEmployeeScanInspection({ qr, viewer, inspectionId: inspectionId || '' })
  const { resource } = own ? await resolveForgeResource({ organizationId: qr.organizationId, resourceType: 'inspection', resourceId: own.id }) : { resource: null }

  return resource ? { inspection: resource, name: viewer.name } : { error: 'This inspection is no longer open.', status: 409 }
}
