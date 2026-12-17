import { photoFail, storeSanitationPhoto } from '@/lib/forgeSanitationPhotos'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30a: POST uploads one dust photo before the measurement is saved (inspect anywhere). The measurement's
 * save checks the location; a photo never attached to a measurement can't be opened.
 */
export async function POST(request: Request) {
  const who = await sanitationSession()

  if (!who || !who.rights.inspect) return photoFail('You cannot record dust measurements.', 403)

  return storeSanitationPhoto(`${who.organizationId}/dust/${who.userId}`, request)
}
