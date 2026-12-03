import { loadRack, rightsAt } from '@/lib/forgeWarehouseAccess'
import { photoFail, rackPhotoRedirect, storeRackPhoto } from '@/lib/forgeWarehousePhotos'
import { warehouseSession } from '@/lib/forgeWarehouseServer'

/**
 * Port slice 24: POST uploads one damage photo for this rack (report, inspect or manage at its location); GET
 * ?path= opens one of its photos for anyone who can see the rack.
 */

const withRack = async (id: string) => {
  const who = await warehouseSession()

  if (!who) return null
  const rack = await loadRack(who.organizationId, id)

  if (!rack) return null
  const here = rightsAt(who.rights, rack.location_id)

  return here.view ? { who, rack, here } : null
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await withRack((await params).id)

  if (!loaded || loaded.rack.status === 'removed') return photoFail('Rack not found.', 404)
  if (!loaded.here.report && !loaded.here.inspect && !loaded.here.manage) return photoFail('You cannot add photos to this rack.', 403)

  return storeRackPhoto(loaded.who.organizationId, loaded.rack.id, request)
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await withRack((await params).id)

  if (!loaded) return photoFail('Photo not found.', 404)

  return rackPhotoRedirect(loaded.who.organizationId, loaded.rack.id, new URL(request.url).searchParams.get('path'))
}
