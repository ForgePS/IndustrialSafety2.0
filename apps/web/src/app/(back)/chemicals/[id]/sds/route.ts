import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { chemicalRpc, loadChemical, SDS_BUCKET } from '@/lib/forgeChemicalAccess'
import { chemicalSession, mayAddSds } from '@/lib/forgeChemicalServer'
import { routeFail as fail, sameOrigin } from '@/lib/forgeDocumentRoute'
import { safeFileName, sniffDocumentType } from '@/lib/forgeDocumentRules'
import { storage } from '@/lib/platform/storage'

import { SDS_MAX_BYTES } from '../../shared'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'

const SDS_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']

/**
 * Port slice 22: upload an SDS revision (multipart: file, revisionDate, language, notes). PDF or an image of the sheet,
 * up to 25 MB, checked by the file's first bytes. Stored privately in 'forge-chemical-sds' at <org>/<chemical>/<uuid>;
 * forge_chemical_add_sds makes it current. The file is removed again if the database refuses the revision.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return fail('Invalid request origin.', 403)
  if (Number(request.headers.get('content-length') || 0) > SDS_MAX_BYTES + 200_000) return fail('Files must be 25 MB or smaller.', 413)

  const { id } = await params
  const who = await chemicalSession()

  if (!who) return fail('Not found.', 404)
  const chemical = await loadChemical(who.organizationId, id)

  if (!chemical) return fail('Not found.', 404)
  if (!mayAddSds(who.rights, who.userId, chemical)) return fail('You do not have permission to add a safety data sheet.', 403)

  const read = await readFormCapped(request, SDS_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return fail('Files must be 25 MB or smaller.', 413)
  const form = 'form' in read ? read.form : null
  const file = form?.get('file')
  const revisionDate = String(form?.get('revisionDate') || '').trim()
  const language = String(form?.get('language') || 'en').trim().toLowerCase().slice(0, 10) || 'en'
  const notes = String(form?.get('notes') || '').trim().slice(0, 2000)

  if (!(file instanceof File) || file.size < 1) return fail('Choose the SDS file.', 400)
  if (file.size > SDS_MAX_BYTES) return fail('Files must be 25 MB or smaller.', 400)

  const bytes = new Uint8Array(await file.arrayBuffer())
  const contentType = sniffDocumentType(bytes, file.name)

  if (!contentType || !SDS_TYPES.includes(contentType)) return fail('Choose a PDF or an image (JPG, PNG, WebP) of the safety data sheet.', 400)

  const storagePath = `${who.organizationId}/${chemical.id}/${crypto.randomUUID()}`
  const fileName = safeFileName(file.name)
  const { error: uploadError } = await storage().upload(SDS_BUCKET, storagePath, bytes, contentType)

  if (uploadError) return fail('Unable to upload the file.', 500)

  const added = await chemicalRpc<string>('forge_chemical_add_sds', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_chemical_id: chemical.id,
    p_data: { revision_date: /^\d{4}-\d{2}-\d{2}$/.test(revisionDate) ? revisionDate : '', language, storage_path: storagePath, file_name: fileName, notes }
  })

  if (added.error) {
    await storage().remove(SDS_BUCKET, [storagePath])

    return fail(added.error, 400)
  }

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'chemical.sds_added',
    entityType: 'forge_chemical',
    entityId: chemical.id,
    afterValue: { sds_id: added.data, file_name: fileName, content_type: contentType, size_bytes: file.size }
  }).catch(() => {})
  revalidatePath('/chemicals', 'layout')

  return NextResponse.json({ id: added.data, message: 'Safety data sheet added.' })
}
