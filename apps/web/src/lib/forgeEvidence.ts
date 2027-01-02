import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from './forgeAudit'
import { writeRecordActivity } from './forgeRecordActivity'
import {
  isForgeResourceType,
  requireForgePermissionForResource,
  requireForgeResourceManage,
  requireForgeResourceView,
  resolveForgeResource,
  type ForgeResourceType,
  type ResolvedForgeResource
} from './forgeResourceRegistry'
import { getTenantContext } from './forgeTenantContext'
import { storage } from '@/lib/platform/storage'

export type EvidenceType =
  | 'photo'
  | 'document'
  | 'video'
  | 'form'
  | 'signature'
  | 'measurement'
  | 'other'

export type RecordEvidence = {
  id: string
  organization_id: string
  resource_type: string
  resource_id: string
  file_name: string
  storage_path: string

  /** 'forge-1x-documents' for a file kept in 1.0's storage (copied from 1.0); otherwise 2.0's own evidence bucket. */
  storage_bucket: 'forge-evidence' | 'forge-1x-documents'
  content_type: string
  size_bytes: number
  evidence_type: EvidenceType
  description: string | null

  /** Null for a file from 1.0 whose uploader has no 2.0 account, and for a photo an employee took on a scanned inspection. */
  uploaded_by: string | null

  /** The employee's name on such a photo. */
  uploaded_by_name?: string | null

  /** The checklist item an inspection photo was taken for. */
  inspection_item_id?: string | null
  uploaded_at: string
  archived_at: string | null

  /** A permission a person needs besides seeing the record: medical, for workers' comp files copied from 1.0 (port slice 47). */
  view_permission?: string | null
}

const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv'
])

const MAX_BYTES = 10485760

/** Whether the person has the further permission a file asks for (view_permission), where its record is. */
const mayOpen = async (viewPermission: string | null | undefined, auth: Extract<Awaited<ReturnType<typeof requireForgeResourceView>>, { ok: true }>) =>
  !viewPermission ||
  (
    await requireForgePermissionForResource({
      permissionKey: viewPermission,
      resource: auth.resource,
      access: auth.access,
      organizationId: auth.context.activeOrganization.id,
      userId: auth.context.user.id
    })
  ).ok

export const listRecordEvidence = async ({
  organizationId,
  resourceType,
  resourceId
}: {
  organizationId: string
  resourceType: string
  resourceId: string
}) => {
  const auth = await requireForgeResourceView({ resourceType, resourceId })

  if (!auth.ok || auth.resource.organizationId !== organizationId) {
    return [] as Omit<RecordEvidence, 'storage_path'>[]
  }

  const evidencePerm = await requireForgePermissionForResource({
    permissionKey: 'records.evidence.view',
    resource: auth.resource,
    access: auth.access,
    organizationId: auth.context.activeOrganization.id,
    userId: auth.context.user.id
  })

  if (!evidencePerm.ok) {
    return [] as Omit<RecordEvidence, 'storage_path'>[]
  }

  const supabase = createServiceRoleClient() as any

  const { data, error } = await supabase
    .from('forge_record_evidence')
    .select(
      'id, organization_id, resource_type, resource_id, file_name, content_type, size_bytes, evidence_type, description, uploaded_by, uploaded_at, archived_at, view_permission, inspection_item_id'
    )
    .eq('organization_id', organizationId)
    .eq('resource_type', resourceType)
    .eq('resource_id', resourceId)
    .is('archived_at', null)
    .order('uploaded_at', { ascending: false })

  if (error) throw new Error(error.message)
  const rows = (data || []) as Omit<RecordEvidence, 'storage_path'>[]
  const asked = [...new Set(rows.map(row => row.view_permission).filter(Boolean))] as string[]
  const refused = new Set((await Promise.all(asked.map(async key => ((await mayOpen(key, auth)) ? '' : key)))).filter(Boolean))

  return rows.filter(row => !row.view_permission || !refused.has(row.view_permission))
}

export const createEvidenceMetadata = async ({
  organizationId,
  resourceType,
  resourceId,
  fileName,
  storagePath,
  contentType,
  sizeBytes,
  uploadedBy,
  uploadedByName = null,
  evidenceType = 'other',
  description = null,
  inspectionItemId = null,
  authorizedResource = null,
  id
}: {
  organizationId: string
  resourceType: ForgeResourceType | string
  resourceId: string
  fileName: string
  storagePath: string
  contentType: string
  sizeBytes: number

  /** Null only with uploadedByName, for an employee without an account on a scanned inspection. */
  uploadedBy: string | null
  uploadedByName?: string | null
  evidenceType?: EvidenceType
  description?: string | null

  /** The checklist item an inspection photo is for, already checked to be on that inspection. */
  inspectionItemId?: string | null

  /** When the caller already authorized via requireForgeResource*, pass the resolved resource. */
  authorizedResource?: ResolvedForgeResource | null

  /** The new row's id, when the caller chose one (field slice F7: a photo sent again is not stored twice). */
  id?: string
}) => {
  if (!isForgeResourceType(resourceType)) return { error: 'Unsupported resource type.' }

  if (!ALLOWED_MIME.has(contentType)) {
    return { error: 'File type is not allowed.' }
  }

  if (sizeBytes < 1 || sizeBytes > MAX_BYTES) {
    return { error: 'File size must be between 1 byte and 10 MB.' }
  }

  let resource = authorizedResource

  if (!resource) {
    const auth = await requireForgeResourceManage({ resourceType, resourceId })

    if (!auth.ok) return { error: 'Not found.' }
    if (auth.resource.organizationId !== organizationId) return { error: 'Not found.' }

    const evidencePerm = await requireForgePermissionForResource({
      permissionKey: 'records.evidence.upload',
      resource: auth.resource,
      access: auth.access,
      organizationId: auth.context.activeOrganization.id,
      userId: auth.context.user.id
    })

    if (!evidencePerm.ok) return { error: 'Not found.' }

    resource = auth.resource
  } else {
    if (resource.organizationId !== organizationId) return { error: 'Not found.' }

    if (resource.resourceType !== resourceType || resource.resourceId !== resourceId) {
      return { error: 'Not found.' }
    }
  }

  const supabase = createServiceRoleClient() as any

  const { data, error } = await supabase
    .from('forge_record_evidence')
    .insert({
      ...(id ? { id } : {}),
      organization_id: organizationId,
      resource_type: resourceType,
      resource_id: resourceId,
      file_name: fileName.slice(0, 255),
      storage_path: storagePath,
      content_type: contentType,
      size_bytes: sizeBytes,
      evidence_type: evidenceType,
      description,
      uploaded_by: uploadedBy,
      ...(uploadedByName ? { uploaded_by_name: uploadedByName } : {}),
      ...(inspectionItemId ? { inspection_item_id: inspectionItemId } : {})
    })
    .select('*')
    .single()

  if (error || !data) return { error: error?.message || 'Unable to save evidence metadata.' }

  await writeRecordActivity({
    organizationId,
    resourceType,
    resourceId,
    activityType: 'evidence_uploaded',
    message: 'Evidence uploaded: ' + fileName,
    actorUserId: uploadedBy,
    metadata: { evidence_id: data.id, evidence_type: evidenceType }
  })

  await writeForgeAudit({
    actorUserId: uploadedBy,
    organizationId,
    action: 'record_evidence.uploaded',
    entityType: 'record_evidence',
    entityId: data.id,
    afterValue: {
      resource_type: resourceType,
      resource_id: resourceId,
      file_name: fileName,
      evidence_type: evidenceType
    }
  })

  return { evidence: data as RecordEvidence }
}

export const archiveRecordEvidence = async ({ evidenceId }: { evidenceId: string }) => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return { error: 'Not found.' }

  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: before } = await supabase
    .from('forge_record_evidence')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('id', evidenceId)
    .maybeSingle()

  if (!before) return { error: 'Not found.' }
  if (before.archived_at) return { error: 'Evidence is already archived.' }

  const parentAuth = await requireForgeResourceManage({
    resourceType: before.resource_type,
    resourceId: before.resource_id
  })

  if (!parentAuth.ok) return { error: 'Not found.' }

  const evidencePerm = await requireForgePermissionForResource({
    permissionKey: 'records.evidence.manage',
    resource: parentAuth.resource,
    access: parentAuth.access,
    organizationId: parentAuth.context.activeOrganization.id,
    userId: parentAuth.context.user.id
  })

  if (!evidencePerm.ok || !(await mayOpen(before.view_permission, parentAuth))) return { error: 'Not found.' }

  const archived = await archiveEvidenceRow(before, context.user.id)

  return 'error' in archived ? archived : { ...archived, message: 'Evidence archived.' }
}

/** Archives one evidence row the caller has already checked the person may remove (null: an employee without an account). */
export const archiveEvidenceRow = async (before: RecordEvidence, actorUserId: string | null): Promise<{ evidence: RecordEvidence } | { error: string }> => {
  const { id: evidenceId, organization_id: organizationId } = before
  const supabase = createServiceRoleClient() as any

  const { data, error } = await supabase
    .from('forge_record_evidence')
    .update({
      archived_at: new Date().toISOString(),
      archived_by: actorUserId
    })
    .eq('id', evidenceId)
    .eq('organization_id', organizationId)
    .select('*')
    .single()

  if (error || !data) return { error: error?.message || 'Unable to archive evidence.' }

  await writeRecordActivity({
    organizationId,
    resourceType: before.resource_type,
    resourceId: before.resource_id,
    activityType: 'evidence_archived',
    message: 'Evidence archived: ' + before.file_name,
    actorUserId,
    metadata: { evidence_id: evidenceId }
  })

  await writeForgeAudit({
    actorUserId,
    organizationId,
    action: 'record_evidence.archived',
    entityType: 'record_evidence',
    entityId: evidenceId,
    beforeValue: before,
    afterValue: data
  })

  return { evidence: data as RecordEvidence }
}

export const getEvidenceDownloadUrl = async ({
  organizationId,
  evidenceId
}: {
  organizationId: string
  evidenceId: string
}) => {
  const supabase = createServiceRoleClient() as any

  const { data: evidence } = await supabase
    .from('forge_record_evidence')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('id', evidenceId)
    .is('archived_at', null)
    .maybeSingle()

  if (!evidence) return { error: 'Not found.' }

  // Re-check parent resource access on every download.
  const auth = await requireForgeResourceView({
    resourceType: evidence.resource_type,
    resourceId: evidence.resource_id
  })

  if (!auth.ok || auth.resource.organizationId !== organizationId) {
    return { error: 'Not found.' }
  }

  const evidencePerm = await requireForgePermissionForResource({
    permissionKey: 'records.evidence.view',
    resource: auth.resource,
    access: auth.access,
    organizationId: auth.context.activeOrganization.id,
    userId: auth.context.user.id
  })

  if (!evidencePerm.ok || !(await mayOpen(evidence.view_permission, auth))) {
    return { error: 'Not found.' }
  }

  const { url, error } = await storage().createSignedUrl(evidence.storage_bucket || 'forge-evidence', evidence.storage_path, 60, { downloadAs: evidence.file_name })

  if (error || !url) {
    return { error: error?.message || 'Unable to create download URL.' }
  }

  return { url, evidence: evidence as RecordEvidence }
}

export const assertEvidenceParentExists = async ({
  organizationId,
  resourceType,
  resourceId
}: {
  organizationId: string
  resourceType: string
  resourceId: string
}) => resolveForgeResource({ organizationId, resourceType, resourceId })

export const isAllowedEvidenceMime = (mime: string) => ALLOWED_MIME.has(mime)
export const EVIDENCE_MAX_BYTES = MAX_BYTES
