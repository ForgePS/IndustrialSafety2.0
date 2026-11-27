import { photoFail, storeRackPhoto } from '@/lib/forgeWarehousePhotos'

import { loadScanWarehouseContext, scanWarehouseRights } from '../context'

/**
 * Port slice 24: uploads one damage photo from a rack's QR code. The QR, the rack and the viewer are resolved again
 * from the token; the viewer must be identified (employee number or signed in) and allowed to report damage there.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const loaded = await loadScanWarehouseContext((await params).token, 'rack')

  if (loaded.kind !== 'rack') return photoFail('This QR code is not for an active rack.', 404)
  if (loaded.viewer.kind === 'anonymous') return photoFail('Enter your employee number on the scan page first.', 403)
  if (!(await scanWarehouseRights(loaded.qr, loaded.viewer, loaded.rack.location_id)).report) return photoFail('You cannot add photos to this rack.', 403)

  return storeRackPhoto(loaded.qr.organizationId, loaded.rack.id, request)
}
