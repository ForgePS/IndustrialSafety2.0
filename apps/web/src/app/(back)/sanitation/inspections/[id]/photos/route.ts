import { isUuid } from '@/lib/forgeSanitationRules'
import { loadInspection, rightsAt } from '@/lib/forgeSanitation'
import { photoFail, storeSanitationPhoto } from '@/lib/forgeSanitationPhotos'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/** Port slice 30a: POST uploads one answer photo to an inspection in progress (inspect at its location). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const who = await sanitationSession()

  if (!who || !isUuid(id)) return photoFail('Inspection not found.', 404)
  const inspection = await loadInspection(who.organizationId, id)

  if (!inspection || !rightsAt(who.rights, inspection.location_id).view) return photoFail('Inspection not found.', 404)
  if (!rightsAt(who.rights, inspection.location_id).inspect) return photoFail('You cannot add photos to this inspection.', 403)
  if (inspection.status !== 'in_progress') return photoFail('This inspection is finished; photos can no longer be added.', 409)

  return storeSanitationPhoto(`${who.organizationId}/inspections/${inspection.id}`, request)
}
