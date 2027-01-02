import { NextResponse } from 'next/server'

import { archiveEvidenceRow } from '@/lib/forgeEvidence'
import { inspectionItemPhoto, inspectionPhotoUrl } from '@/lib/forgeInspectionPhotos'

import { scanInspectionForPhotos } from '../context'

/** A photo on the employee's own unfinished scan inspection: shown while they fill it in, and removed. */

type Params = { params: Promise<{ token: string; photoId: string }> }

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

const load = async (request: Request, { params }: Params) => {
  const { token, photoId } = await params
  const found = await scanInspectionForPhotos(token, new URL(request.url).searchParams.get('inspection'))

  if ('error' in found) return found

  const photo = await inspectionItemPhoto(found.inspection.organizationId, found.inspection.resourceId, photoId)

  return photo ? { photo } : { error: 'Photo not found.', status: 404 }
}

export async function GET(request: Request, context: Params) {
  const loaded = await load(request, context)

  if ('error' in loaded) return fail(loaded.error, loaded.status)

  const url = await inspectionPhotoUrl(loaded.photo)

  return url ? NextResponse.redirect(url) : fail('Photo not found.', 404)
}

export async function DELETE(request: Request, context: Params) {
  const loaded = await load(request, context)

  if ('error' in loaded) return fail(loaded.error, loaded.status)

  const removed = await archiveEvidenceRow(loaded.photo, null)

  return 'error' in removed ? fail('Unable to remove the photo. Try again.', 500) : NextResponse.json({ ok: true })
}
