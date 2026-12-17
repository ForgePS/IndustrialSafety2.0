import { rightsAt } from '@/lib/forgeSanitation'
import { loadTask } from '@/lib/forgeSanitationCleaning'
import { photoFail, storeSanitationPhoto } from '@/lib/forgeSanitationPhotos'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30b: POST uploads one cleaning task photo: before and after photos while the task is being cleaned
 * (clean at its location), or verification photos while it awaits verification (verify at its location).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const who = await sanitationSession()

  if (!who || !isUuid(id)) return photoFail('Task not found.', 404)
  const task = await loadTask(who.organizationId, id)

  if (!task || !rightsAt(who.rights, task.location_id).view) return photoFail('Task not found.', 404)
  const rights = rightsAt(who.rights, task.location_id)
  const allowed = (task.status === 'in_progress' && rights.clean) || (task.status === 'awaiting_verification' && rights.verify)

  if (!allowed) return photoFail('Photos can be added while cleaning, or while verifying, by someone allowed to do that here.', 403)

  return storeSanitationPhoto(`${who.organizationId}/tasks/${task.id}`, request)
}
