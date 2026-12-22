import { isId } from '@/lib/fieldOffline/rules'
import { EVIDENCE_MAX_BYTES } from '@/lib/forgeEvidence'
import { FIELD_PHOTO_TARGETS, saveFieldPhoto, type FieldPhotoTarget } from '@/lib/forgeFieldPhotos'
import { answer, queueSender, sameOrigin } from '@/lib/forgeFieldRequest'
import { once } from '@/lib/forgeFieldSync'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'

export const dynamic = 'force-dynamic'

/** Field slice F7a: a photo from the Field app, sent at once or from the offline queue (lib/forgeFieldPhotos). */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return answer({ error: 'Invalid request origin.' }, 403)

  const read = await readFormCapped(request, EVIDENCE_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return answer({ status: 'rejected', error: 'Each photo must be under 10 MB.' })
  if (!('form' in read)) return answer({ error: 'Unreadable request.' }, 400)

  const text = (key: string) => String(read.form.get(key) || '')
  const sender = await queueSender(text('organizationId'), text('userId'))

  if ('response' in sender) return sender.response

  const file = read.form.get('file')
  const target = text('target') as FieldPhotoTarget

  if (!isId(text('id')) || !isId(text('targetId')) || !FIELD_PHOTO_TARGETS.includes(target) || !(file instanceof File)) return answer({ status: 'rejected', error: 'This photo could not be read.' })

  return answer(
    await once(sender.session, 'photo', text('id'), async () => {
      const saved = await saveFieldPhoto({ session: sender.session, id: text('id'), target, targetId: text('targetId'), description: text('description').slice(0, 500) || null, file })

      return 'error' in saved ? { status: 'rejected', error: saved.error } : { status: 'done', result: { id: saved.id } }
    })
  )
}
