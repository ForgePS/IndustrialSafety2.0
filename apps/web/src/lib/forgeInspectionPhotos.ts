import { randomUUID } from 'node:crypto'

import { createServiceRoleClient } from '@repo/supabase/server'

import { archiveEvidenceRow, createEvidenceMetadata, type RecordEvidence } from '@/lib/forgeEvidence'
import { INSPECTION_FINDING_CAPA_SOURCE } from '@/lib/forgeInspectionCapaRules'
import {
  INSPECTION_ITEM_PHOTO_MAX,
  INSPECTION_PHOTO_MAX_BYTES,
  INSPECTION_PHOTO_OPEN_STATUSES,
  itemPhotoDescription,
  itemPhotos,
  type InspectionItemPhoto
} from '@/lib/forgeInspectionPhotoRules'
import { requireForgePermissionForResource, requireForgeResourceManage, requireForgeResourceView, type ResolvedForgeResource } from '@/lib/forgeResourceRegistry'
import { safePhotoName, sniffImageType } from '@/lib/forgeScanIssues'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'
import { storage } from '@/lib/platform/storage'

/**
 * Photos on inspection checklist items (docs/INSPECTION_ITEM_PHOTOS.md). Server only. They are evidence on the
 * inspection (private forge-evidence bucket, forge_record_evidence) that names its item, whichever checklist took them:
 * the full site, the Field app or an employee's QR scan. Callers of the functions marked "checked" have already
 * settled who the person is and that the inspection is theirs to answer.
 */

const db = () => createServiceRoleClient() as any
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PhotoFailure = { error: string; status: number }

const PHOTO_NOT_FOUND: PhotoFailure = { error: 'Photo not found.', status: 404 }

export const TOO_MANY_PHOTOS = `Each question can have at most ${INSPECTION_ITEM_PHOTO_MAX} photos.`

/** The item and file of an upload request. */
export const readPhotoUpload = async (request: Request): Promise<{ form: FormData; itemId: string; file: File } | PhotoFailure> => {
  const read = await readFormCapped(request, INSPECTION_PHOTO_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return { error: 'Each photo must be under 10 MB.', status: 413 }

  const form = 'form' in read ? read.form : null
  const file = form?.get('file')
  const itemId = String(form?.get('itemId') || '')

  if (!form || !file || typeof file === 'string') return { error: 'Choose a photo to upload.', status: 400 }
  if (!UUID.test(itemId)) return { error: 'Checklist item not found.', status: 404 }

  return { form, itemId, file }
}

/** The item, when it is on this inspection and has room for another photo. */
export const itemForPhoto = async ({ organizationId, inspectionId, itemId }: { organizationId: string; inspectionId: string; itemId: string }): Promise<{ id: string; prompt: string } | PhotoFailure> => {
  const [{ data: item }, { count, error }] = await Promise.all([
    db().from('forge_inspection_items').select('id, prompt').eq('organization_id', organizationId).eq('inspection_id', inspectionId).eq('id', itemId).maybeSingle(),
    db().from('forge_record_evidence').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('inspection_item_id', itemId).is('archived_at', null)
  ])

  if (!item) return { error: 'Checklist item not found.', status: 404 }
  if (error) return { error: 'Unable to save the photo. Try again.', status: 500 }
  if ((count || 0) >= INSPECTION_ITEM_PHOTO_MAX) return { error: TOO_MANY_PHOTOS, status: 409 }

  return item
}

/** Checked: stores one photo on an item. `uploader` is an account, or the name of an employee without one. */
export const storeItemPhoto = async ({
  inspection,
  itemId,
  file,
  uploader
}: {
  inspection: ResolvedForgeResource
  itemId: string
  file: File
  uploader: { userId: string } | { name: string }
}): Promise<{ id: string; fileName: string } | PhotoFailure> => {
  const { organizationId, resourceId: inspectionId } = inspection

  if (file.size < 1 || file.size > INSPECTION_PHOTO_MAX_BYTES) return { error: 'Each photo must be under 10 MB.', status: 400 }

  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = sniffImageType(bytes)

  if (!type) return { error: 'Photos must be JPG, PNG or WebP images.', status: 400 }

  const item = await itemForPhoto({ organizationId, inspectionId, itemId })

  if ('error' in item) return item

  const id = randomUUID()
  const storagePath = `${organizationId}/inspection/${inspectionId}/${id}`
  const fileName = safePhotoName(file.name, type)
  const upload = await storage().upload('forge-evidence', storagePath, bytes, type)

  if (upload.error) return { error: 'Unable to upload the photo. Try again.', status: 500 }

  const saved = await createEvidenceMetadata({
    id,
    organizationId,
    resourceType: 'inspection',
    resourceId: inspectionId,
    fileName,
    storagePath,
    contentType: type,
    sizeBytes: bytes.byteLength,
    uploadedBy: 'userId' in uploader ? uploader.userId : null,
    uploadedByName: 'name' in uploader ? uploader.name : null,
    evidenceType: 'photo',
    description: itemPhotoDescription(item.prompt),
    inspectionItemId: item.id,
    authorizedResource: inspection
  })

  if (saved.error) {
    await storage().remove('forge-evidence', [storagePath])

    return { error: 'Unable to save the photo. Try again.', status: 500 }
  }

  return { id, fileName }
}

/** An inspection the signed-in person can answer now, with photos. */
const answerable = async (inspectionId: string) => {
  if (!UUID.test(inspectionId)) return PHOTO_NOT_FOUND

  const manage = await requireForgeResourceManage({ resourceType: 'inspection', resourceId: inspectionId })

  if (!manage.ok) return { error: 'You cannot change this inspection.', status: 404 }
  if (!INSPECTION_PHOTO_OPEN_STATUSES.includes(String(manage.resource.source.status))) return { error: 'This checklist is read-only in its current status.', status: 409 }

  const allowed = (permissionKey: string) =>
    requireForgePermissionForResource({
      permissionKey,
      resource: manage.resource,
      access: manage.access,
      organizationId: manage.context.activeOrganization.id,
      userId: manage.context.user.id
    })

  if (!(await allowed('records.evidence.upload')).ok) return { error: 'You do not have permission to attach photos.', status: 403 }

  return { inspection: manage.resource, userId: manage.context.user.id, mayManage: async () => (await allowed('records.evidence.manage')).ok }
}

/** The full site's upload. */
export const uploadInspectionPhoto = async (request: Request): Promise<{ id: string; fileName: string } | PhotoFailure> => {
  const read = await readPhotoUpload(request)

  if ('error' in read) return read

  const may = await answerable(String(read.form.get('inspectionId') || ''))

  return 'error' in may ? may : storeItemPhoto({ inspection: may.inspection, itemId: read.itemId, file: read.file, uploader: { userId: may.userId } })
}

/** An item's photo that hasn't been removed. */
const findItemPhoto = async (organizationId: string, photoId: string): Promise<RecordEvidence | null> => {
  if (!UUID.test(photoId)) return null

  const { data } = await db()
    .from('forge_record_evidence')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('resource_type', 'inspection')
    .eq('evidence_type', 'photo')
    .eq('id', photoId)
    .is('archived_at', null)
    .maybeSingle()

  return data || null
}

/** Checked: an item's photo on this inspection. */
export const inspectionItemPhoto = async (organizationId: string, inspectionId: string, photoId: string) => {
  const photo = await findItemPhoto(organizationId, photoId)

  return photo && photo.resource_id === inspectionId && photo.inspection_item_id ? photo : null
}

/**
 * Takes a photo off an item while the checklist is open: one's own, or anyone's with records.evidence.manage. It is
 * archived, like any evidence, so the audit trail keeps it.
 */
export const removeInspectionPhoto = async (organizationId: string, photoId: string): Promise<{ ok: true } | PhotoFailure> => {
  const photo = await findItemPhoto(organizationId, photoId)

  if (!photo?.inspection_item_id) return PHOTO_NOT_FOUND

  const may = await answerable(photo.resource_id)

  if ('error' in may) return may
  if (photo.uploaded_by !== may.userId && !(await may.mayManage())) return { error: 'Only the person who added this photo can remove it.', status: 403 }

  const removed = await archiveEvidenceRow(photo, may.userId)

  return 'error' in removed ? { error: 'Unable to remove the photo. Try again.', status: 500 } : { ok: true }
}

/** A short-lived link to a stored photo. */
export const inspectionPhotoUrl = async (photo: RecordEvidence) => (await storage().createSignedUrl(photo.storage_bucket || 'forge-evidence', photo.storage_path, 300)).url

/** The photo, for someone who can see its inspection, or the corrective action opened from its item. */
export const viewInspectionPhoto = async (organizationId: string, photoId: string, correctiveActionId: string | null): Promise<{ url: string } | PhotoFailure> => {
  const photo = await findItemPhoto(organizationId, photoId)

  if (!photo) return PHOTO_NOT_FOUND

  const view = await requireForgeResourceView(correctiveActionId ? { resourceType: 'corrective_action', resourceId: correctiveActionId } : { resourceType: 'inspection', resourceId: photo.resource_id })

  if (!view.ok || view.resource.organizationId !== organizationId) return PHOTO_NOT_FOUND

  const evidence = await requireForgePermissionForResource({
    permissionKey: 'records.evidence.view',
    resource: view.resource,
    access: view.access,
    organizationId: view.context.activeOrganization.id,
    userId: view.context.user.id
  })

  if (!evidence.ok) return PHOTO_NOT_FOUND
  if (correctiveActionId && !(await findingPhotos(organizationId, view.resource.source)).some(row => row.id === photo.id)) return PHOTO_NOT_FOUND

  const url = await inspectionPhotoUrl(photo)

  return url ? { url } : PHOTO_NOT_FOUND
}

/** Checked: an inspection's item photos, oldest first. */
export const loadItemPhotos = async (organizationId: string, inspectionId: string, items: { id: string; prompt: string }[]): Promise<InspectionItemPhoto[]> => {
  const { data, error } = await db()
    .from('forge_record_evidence')
    .select('id, evidence_type, file_name, inspection_item_id, description')
    .eq('organization_id', organizationId)
    .eq('resource_type', 'inspection')
    .eq('resource_id', inspectionId)
    .eq('evidence_type', 'photo')
    .is('archived_at', null)
    .order('uploaded_at')

  if (error) throw new Error('Unable to load inspection photos: ' + error.message)

  return itemPhotos(data || [], items)
}

/** Checked: the photos of the checklist item a corrective action was opened from. Empty for any other action. */
const findingPhotos = async (organizationId: string, action: Record<string, unknown>): Promise<InspectionItemPhoto[]> => {
  if (action.source_type !== INSPECTION_FINDING_CAPA_SOURCE || !UUID.test(String(action.source_id || ''))) return []

  const { data: finding } = await db().from('forge_inspection_findings').select('inspection_id, inspection_item_id').eq('organization_id', organizationId).eq('id', action.source_id).maybeSingle()

  if (!finding?.inspection_item_id) return []

  const { data: items, error } = await db().from('forge_inspection_items').select('id, prompt').eq('organization_id', organizationId).eq('inspection_id', finding.inspection_id)

  if (error) throw new Error('Unable to load inspection items: ' + error.message)

  return (await loadItemPhotos(organizationId, finding.inspection_id, items || [])).filter(photo => photo.itemId === finding.inspection_item_id)
}

/** The inspection photos shown on a corrective action, when the signed-in person may see evidence there. */
export const listActionInspectionPhotos = async (organizationId: string, correctiveActionId: string): Promise<InspectionItemPhoto[]> => {
  const view = await requireForgeResourceView({ resourceType: 'corrective_action', resourceId: correctiveActionId })

  if (!view.ok || view.resource.organizationId !== organizationId) return []

  const evidence = await requireForgePermissionForResource({
    permissionKey: 'records.evidence.view',
    resource: view.resource,
    access: view.access,
    organizationId,
    userId: view.context.user.id
  })

  return evidence.ok ? findingPhotos(organizationId, view.resource.source) : []
}
