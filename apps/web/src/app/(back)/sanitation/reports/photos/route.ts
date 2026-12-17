import { photoFail, storeSanitationPhoto } from '@/lib/forgeSanitationPhotos'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30c: POST uploads one photo for a spill, concern, pest check or sample before it is saved (anyone who can
 * report something anywhere). The report's save checks the location and that the photo is the person's own upload.
 */
export async function POST(request: Request) {
  const who = await sanitationSession()
  const r = who?.rights

  if (!who || !r || !(r.inspect || r.clean || r.verify || r.manage)) return photoFail('You cannot add sanitation reports.', 403)

  return storeSanitationPhoto(`${who.organizationId}/reports/${who.userId}`, request)
}
