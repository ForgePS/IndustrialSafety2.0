import { rightsAt } from '@/lib/forgeManufacturingAccess'
import { photoFail, stopPhotoRedirect, storeStopPhoto } from '@/lib/forgeManufacturingPhotos'
import { loadLine, mfgSession } from '@/lib/forgeManufacturingServer'

/**
 * Port slice 25: POST uploads one safety stop photo to this line's folder (anyone who may report a stop at its
 * location); GET ?path= opens one of its photos for anyone who can see the line.
 */

const withLine = async (id: string) => {
  const who = await mfgSession()

  if (!who) return null
  const line = await loadLine(who.organizationId, id)

  if (!line) return null
  const here = rightsAt(who.rights, line.location_id)

  return here.view ? { who, line, here } : null
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await withLine((await params).id)

  if (!loaded || loaded.line.status === 'archived') return photoFail('Line not found.', 404)
  if (!loaded.here.report) return photoFail('You cannot add photos on this line.', 403)

  return storeStopPhoto(loaded.who.organizationId, loaded.line.id, request)
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await withLine((await params).id)

  if (!loaded) return photoFail('Photo not found.', 404)

  return stopPhotoRedirect(loaded.who.organizationId, loaded.line.id, new URL(request.url).searchParams.get('path'))
}
