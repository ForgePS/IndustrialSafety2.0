import { photoFail, storeStopPhoto } from '@/lib/forgeManufacturingPhotos'

import { loadScanMfgContext, scanMfgRights } from '../context'

/**
 * Port slice 25: uploads one safety stop photo from a line's QR code. The QR, the line and the viewer are resolved
 * again from the token; the viewer must be identified (employee number or signed in) and allowed to report there.
 * Someone reporting with only their name can't upload photos.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const loaded = await loadScanMfgContext((await params).token)

  if (loaded.kind !== 'line') return photoFail('This QR code is not for an active production line.', 404)
  if (loaded.viewer.kind === 'anonymous') return photoFail('Enter your employee number on the scan page to add photos.', 403)
  if (!(await scanMfgRights(loaded.qr, loaded.viewer, loaded.line.location_id)).report) return photoFail('You cannot add photos on this line.', 403)

  return storeStopPhoto(loaded.qr.organizationId, loaded.line.id, request)
}
