import { randomUUID } from 'node:crypto'

import { createServiceRoleClient } from '@repo/supabase/server'

import { createEvidenceMetadata, EVIDENCE_MAX_BYTES, isAllowedEvidenceMime } from '@/lib/forgeEvidence'
import type { FieldSession } from '@/lib/forgeField'
import { withinReportPhotoWindow } from '@/lib/forgeFieldRules'
import { canEditFormSubmission } from '@/lib/forgeFormSubmissions'
import { requireForgePermissionForResource, requireForgeResourceManage, resolveForgeResource } from '@/lib/forgeResourceRegistry'
import { itemPhotoDescription, taggedPhotoItemId } from '@/lib/forgeInspectionPhotoRules'
import { itemForPhoto } from '@/lib/forgeInspectionPhotos'
import { ISSUE_PHOTO_MAX, ISSUE_PHOTO_MAX_BYTES, safePhotoName, sniffImageType } from '@/lib/forgeScanIssues'
import { storage } from '@/lib/platform/storage'

/**
 * Field slices F3 and F7a: a photo from the Field app, on a form being filled, an inspection or a report. The phone
 * chooses the photo's id, so one that is sent again is not stored twice, and a form's answers can name a photo that
 * hasn't been sent yet. Images only, checked from the file's first bytes. Who may attach:
 *
 * - **Form:** whoever may fill it: the person's own new submission, or one they can edit.
 * - **Inspection:** the usual evidence rules: edit within scope, and records.evidence.upload. The description names the
 *   checklist item (docs/INSPECTION_ITEM_PHOTOS.md).
 * - **Incident or observation:** editors as on the desktop. Most reporters can't edit what they filed (employees have
 *   incidents.create, not incidents.edit), so the person who filed it may also attach for a day afterwards, with
 *   records.evidence.upload.
 * - **Equipment problem (F7b):** the person who sent it, for a day afterwards. It joins the report's own photos (slice
 *   10's, at most three), not the evidence list, so it needs no evidence permission, as on the scan page.
 */

export const FIELD_PHOTO_TARGETS = ['form_submission', 'inspection', 'incident', 'observation', 'equipment_problem'] as const
export type FieldPhotoTarget = (typeof FIELD_PHOTO_TARGETS)[number]

const db = () => createServiceRoleClient() as any
const extension: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

type Saved = { id: string } | { error: string }

/** What the photo may be attached to: a resolved record, or a form submission (which may not exist yet). */
const authorize = async (session: FieldSession, target: Exclude<FieldPhotoTarget, 'equipment_problem'>, targetId: string) => {
  const { organizationId, userId, access, view } = session

  if (target === 'form_submission') {
    if (!view.moduleRoutes.has('/forms') || !(view.permissions.has('forms.submit') || view.permissions.has('forms.edit'))) return { error: 'You no longer have permission to fill out forms.' }

    const { data: submission } = await db().from('forge_form_submissions').select('*').eq('id', targetId).maybeSingle()

    if (submission && (submission.organization_id !== organizationId || !(await canEditFormSubmission({ organizationId, userId, access, submission })))) {
      return { error: 'This form can no longer be changed, so the photo was not added.' }
    }

    return { resource: null }
  }

  if (!view.permissions.has('records.evidence.upload')) return { error: 'You do not have permission to attach photos.' }

  const manage = await requireForgeResourceManage({ resourceType: target, resourceId: targetId })

  if (manage.ok && manage.resource.organizationId === organizationId) {
    if (manage.resource.archived || manage.resource.lifecycleState === 'archived') return { error: 'The record is archived, so the photo was not added.' }

    const allowed = await requireForgePermissionForResource({
      permissionKey: 'records.evidence.upload',
      resource: manage.resource,
      access: manage.access,
      organizationId: manage.context.activeOrganization.id,
      userId: manage.context.user.id
    })

    if (allowed.ok) return { resource: manage.resource }
  }

  if (target !== 'inspection') {
    const { resource } = await resolveForgeResource({ organizationId, resourceType: target, resourceId: targetId })
    const source = resource?.source as { created_by?: string | null; created_at?: string | null } | undefined

    if (resource && resource.organizationId === organizationId && source?.created_by === userId && withinReportPhotoWindow(source?.created_at)) return { resource }
  }

  return { error: target === 'inspection' ? 'You can no longer add photos to this inspection.' : 'Photos can no longer be added to this report.' }
}

const NOT_SAVED = 'Unable to save the photo. Take it again.'

const saveProblemPhoto = async ({ organizationId, userId }: FieldSession, id: string, reportId: string, file: File): Promise<Saved> => {
  const { data: prior, error: priorError } = await db().from('forge_qr_issue_uploads').select('organization_id, uploader_user_id, report_id').eq('id', id).maybeSingle()

  if (priorError) throw new Error('Unable to look for the photo: ' + priorError.message)
  if (prior) return prior.organization_id === organizationId && prior.uploader_user_id === userId && prior.report_id === reportId ? { id } : { error: NOT_SAVED }

  if (file.size < 1 || file.size > ISSUE_PHOTO_MAX_BYTES) return { error: 'Each photo must be under 5 MB.' }

  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = sniffImageType(bytes)

  if (!type) return { error: 'Photos must be JPG, PNG or WebP images.' }

  const { data: report, error: reportError } = await db().from('forge_qr_issue_reports').select('qr_code_id, created_at, reporter_user_id').eq('organization_id', organizationId).eq('id', reportId).maybeSingle()

  if (reportError) throw new Error('Unable to look for the report: ' + reportError.message)
  if (!report || report.reporter_user_id !== userId || !withinReportPhotoWindow(report.created_at)) return { error: 'Photos can no longer be added to this report.' }

  const storagePath = `${organizationId}/qr_issue/${report.qr_code_id}/${randomUUID()}`
  const upload = await storage().upload('forge-evidence', storagePath, bytes, type)

  if (upload.error) throw new Error('Unable to store the photo.')

  const { data: saved, error } = await db().rpc('forge_qr_issue_add_photo', {
    p_organization_id: organizationId,
    p_report_id: reportId,
    p_actor_user_id: userId,
    p_photo_id: id,
    p_storage_path: storagePath,
    p_file_name: safePhotoName(file.name, type),
    p_content_type: type,
    p_size_bytes: bytes.byteLength,
    p_max: ISSUE_PHOTO_MAX
  })

  if (saved === 'saved') return { id }

  await storage().remove('forge-evidence', [storagePath])
  if (error) throw new Error('Unable to save the photo.')

  return { error: saved === 'full' ? `This report already has ${ISSUE_PHOTO_MAX} photos.` : 'Photos can no longer be added to this report.' }
}

export const saveFieldPhoto = async ({
  session,
  id,
  target,
  targetId,
  description,
  file
}: {
  session: FieldSession
  id: string
  target: FieldPhotoTarget
  targetId: string
  description: string | null
  file: File
}): Promise<Saved> => {
  if (target === 'equipment_problem') return saveProblemPhoto(session, id, targetId, file)

  const { organizationId, userId } = session
  const { data: prior } = await db().from('forge_record_evidence').select('organization_id, resource_type, resource_id, uploaded_by').eq('id', id).maybeSingle()

  if (prior) {
    return prior.organization_id === organizationId && prior.uploaded_by === userId && prior.resource_type === target && prior.resource_id === targetId
      ? { id }
      : { error: NOT_SAVED }
  }

  if (file.size < 1 || file.size > EVIDENCE_MAX_BYTES) return { error: 'Each photo must be under 10 MB.' }

  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = sniffImageType(bytes)

  if (!type || !isAllowedEvidenceMime(type)) return { error: 'Photos must be JPG, PNG or WebP images.' }

  const allowed = await authorize(session, target, targetId)

  if ('error' in allowed) return { error: allowed.error as string }

  const itemId = target === 'inspection' ? taggedPhotoItemId(description) : null
  const item = itemId ? await itemForPhoto({ organizationId, inspectionId: targetId, itemId }) : null

  if (item && 'error' in item) {
    // Not an answer about the photo: the phone keeps it and tries again.
    if (item.status >= 500) throw new Error(item.error)

    return { error: item.error }
  }

  const storagePath = `${organizationId}/${target}/${targetId}/${randomUUID()}`
  const fileName = (file.name || '').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 200) || `photo.${extension[type] || 'jpg'}`
  const upload = await storage().upload('forge-evidence', storagePath, bytes, type)

  // Not an answer about the photo: the phone keeps it and tries again.
  if (upload.error) throw new Error('Unable to store the photo.')

  const row = { organizationId, resourceType: target, resourceId: targetId, fileName, storagePath, contentType: type, sizeBytes: bytes.byteLength, uploadedBy: userId, evidenceType: 'photo' as const, id }

  const error = allowed.resource
    ? (await createEvidenceMetadata({ ...row, description: item ? itemPhotoDescription(item.prompt) : description || 'Photo from the Field app', inspectionItemId: item?.id, authorizedResource: allowed.resource })).error
    : (
        await db().from('forge_record_evidence').insert({
          id,
          organization_id: organizationId,
          resource_type: target,
          resource_id: targetId,
          file_name: fileName,
          storage_path: storagePath,
          content_type: type,
          size_bytes: bytes.byteLength,
          evidence_type: 'photo',
          description: 'Form photo',
          uploaded_by: userId
        })
      ).error

  if (error) {
    await storage().remove('forge-evidence', [storagePath])
    throw new Error('Unable to save the photo.')
  }

  return { id }
}
