import { randomUUID } from 'node:crypto'

import { NextResponse } from 'next/server'

import { MFG_BUCKET } from '@/lib/forgeManufacturingAccess'
import { ISSUE_PHOTO_MAX_BYTES, sniffImageType } from '@/lib/forgeScanIssues'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'
import { storage } from '@/lib/platform/storage'

/**
 * Port slice 25: safety stop photos. Server actions are capped at 1 MB, so a photo is uploaded first to
 * forge-manufacturing at <org>/lines/<line id>/<random id> and the stop form sends the path back; the actions (and
 * forge_mfg_add_stop_photo) accept only paths under that line's folder. The type is checked from the file's first bytes.
 */

export const photoFail = (error: string, status: number) => NextResponse.json({ error }, { status })

/** The folder a line's stop photos go in (same as forge_mfg_stop_photo_prefix). */
export const stopPhotoPrefix = (organizationId: string, lineId: string) => `${organizationId}/lines/${lineId}/`

/** Photo paths sent back by a form: only ones under the line's folder, at most 10. Null when one isn't. */
export const cleanPhotoPaths = (organizationId: string, lineId: string, paths: unknown) => {
  const prefix = stopPhotoPrefix(organizationId, lineId)
  const list = (Array.isArray(paths) ? paths : []).filter(path => typeof path === 'string').slice(0, 10) as string[]

  return list.every(path => path.startsWith(prefix) && !path.includes('..')) ? [...new Set(list)] : null
}

export const storeStopPhoto = async (organizationId: string, lineId: string, request: Request) => {
  const read = await readFormCapped(request, ISSUE_PHOTO_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return photoFail('Each photo must be under 5 MB.', 413)
  const form = 'form' in read ? read.form : null
  const file = form?.get('file')

  if (!file || typeof file === 'string') return photoFail('Choose a photo to upload.', 400)
  if (file.size < 1 || file.size > ISSUE_PHOTO_MAX_BYTES) return photoFail('Each photo must be under 5 MB.', 400)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = sniffImageType(bytes)

  if (!type) return photoFail('Photos must be JPG, PNG or WebP images.', 400)
  if (bytes.byteLength < 1 || bytes.byteLength > ISSUE_PHOTO_MAX_BYTES) return photoFail('Each photo must be under 5 MB.', 400)
  const path = `${stopPhotoPrefix(organizationId, lineId)}${randomUUID()}`
  const upload = await storage().upload(MFG_BUCKET, path, bytes, type)

  if (upload.error) return photoFail('Unable to upload the photo. Try again.', 500)

  return NextResponse.json({ path, type, size: bytes.byteLength })
}

/** A short-lived link to one stop photo, after the caller checked the person may see the line. */
export const stopPhotoRedirect = async (organizationId: string, lineId: string, path: string | null) => {
  if (!path || !path.startsWith(stopPhotoPrefix(organizationId, lineId)) || path.includes('..')) return photoFail('Photo not found.', 404)
  const signed = await storage().createSignedUrl(MFG_BUCKET, path, 300)

  if (!signed.url) return photoFail('Photo not found.', 404)

  return NextResponse.redirect(signed.url)
}
