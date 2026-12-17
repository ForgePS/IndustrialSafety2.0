import { photoLocation, rightsAt } from '@/lib/forgeSanitation'
import { photoFail, sanitationPhotoRedirect } from '@/lib/forgeSanitationPhotos'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30a: GET ?path= opens an inspection, finding or dust photo for anyone who can see sanitation at the
 * record's location.
 */
export async function GET(request: Request) {
  const who = await sanitationSession()
  const path = new URL(request.url).searchParams.get('path') || ''

  if (!who || !path) return photoFail('Photo not found.', 404)
  const locationId = await photoLocation(who.organizationId, path)

  if (!locationId || !rightsAt(who.rights, locationId).view) return photoFail('Photo not found.', 404)

  return sanitationPhotoRedirect(path)
}
