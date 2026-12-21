import { randomUUID } from 'node:crypto'

import { NextResponse } from 'next/server'

import { createEvidenceMetadata, EVIDENCE_MAX_BYTES, isAllowedEvidenceMime } from '@/lib/forgeEvidence'
import { fieldSession } from '@/lib/forgeField'
import { withinReportPhotoWindow } from '@/lib/forgeFieldRules'
import { requireForgeResourceManage, resolveForgeResource } from '@/lib/forgeResourceRegistry'
import { sniffImageType } from '@/lib/forgeScanIssues'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'
import { storage } from '@/lib/platform/storage'

/**
 * Field slice F3: a photo on a report just filed from the Field app. Most reporters can't edit their report after
 * filing it (employees have incidents.create, not incidents.edit), so the usual evidence upload would refuse them.
 * This route lets the person who created the incident or observation attach photos to it for an hour after filing,
 * if they hold records.evidence.upload. Anyone who can edit the record may too, as on the desktop. Images only,
 * checked from the file's first bytes.
 */

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

const RESOURCE_TYPES = ['incident', 'observation'] as const

export async function POST(request: Request) {
  const origin = request.headers.get('origin')
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host')

  try {
    if (!origin || !host || new URL(origin).host !== host) return fail('Invalid request origin.', 403)
  } catch {
    return fail('Invalid request origin.', 403)
  }

  const session = await fieldSession()

  if (!session?.allowed) return fail('Sign in required.', 401)
  if (!session.view.permissions.has('records.evidence.upload')) return fail('You cannot attach photos.', 403)

  const read = await readFormCapped(request, EVIDENCE_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return fail('Each photo must be under 10 MB.', 413)
  if (!('form' in read)) return fail('Choose a photo.', 400)

  const resourceType = String(read.form.get('resourceType') || '')
  const resourceId = String(read.form.get('resourceId') || '')
  const file = read.form.get('file')

  if (!(RESOURCE_TYPES as readonly string[]).includes(resourceType) || !/^[0-9a-f-]{36}$/i.test(resourceId)) return fail('Not found.', 404)
  if (!(file instanceof File) || file.size < 1 || file.size > EVIDENCE_MAX_BYTES) return fail('Each photo must be under 10 MB.', 400)

  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = sniffImageType(bytes)

  if (!type || !isAllowedEvidenceMime(type)) return fail('Photos must be JPG, PNG or WebP images.', 400)

  // Editors attach as on the desktop; otherwise only the reporter, within the hour.
  const manage = await requireForgeResourceManage({ resourceType, resourceId })
  let resource = manage.ok ? manage.resource : null

  if (!resource) {
    const resolved = (await resolveForgeResource({ organizationId: session.organizationId, resourceType, resourceId })).resource
    const source = resolved?.source as { created_by?: string | null; created_at?: string | null } | undefined

    if (!resolved || resolved.organizationId !== session.organizationId || source?.created_by !== session.userId || !withinReportPhotoWindow(source?.created_at)) {
      return fail('Not found.', 404)
    }

    resource = resolved
  }

  if (resource.organizationId !== session.organizationId) return fail('Not found.', 404)

  const storagePath = `${session.organizationId}/${resourceType}/${resourceId}/${randomUUID()}`
  const upload = await storage().upload('forge-evidence', storagePath, bytes, type)

  if (upload.error) return fail('Unable to upload the photo. Try again.', 500)

  const created = await createEvidenceMetadata({
    organizationId: session.organizationId,
    resourceType,
    resourceId,
    fileName: (file.name || 'photo').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120) || 'photo',
    storagePath,
    contentType: type,
    sizeBytes: bytes.byteLength,
    uploadedBy: session.userId,
    evidenceType: 'photo',
    description: 'Photo from the Field app report',
    authorizedResource: resource
  })

  if (created.error || !created.evidence) {
    await storage().remove('forge-evidence', [storagePath])

    return fail('Unable to save the photo. Try again.', 500)
  }

  return NextResponse.json({ id: created.evidence.id })
}
