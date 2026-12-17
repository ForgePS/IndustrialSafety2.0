import { randomUUID } from 'node:crypto'

import { NextResponse } from 'next/server'

import { ISSUE_PHOTO_MAX_BYTES, sniffImageType } from '@/lib/forgeScanIssues'
import { SANITATION_BUCKET } from '@/lib/forgeSanitation'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'
import { storage, type StorageBucket } from '@/lib/platform/storage'

/**
 * Port slice 30a: inspection and dust photos. Server actions are capped at 1 MB, so a photo is uploaded first to
 * forge-sanitation at <org>/inspections/<inspection id>/<random id> or <org>/dust/<upload id>/<random id>, and the
 * answer or the dust form sends the path back; the database accepts only paths under those folders. The type is
 * checked from the file's first bytes.
 */

export const photoFail = (error: string, status: number) => NextResponse.json({ error }, { status })

export const storeSanitationPhoto = async (folder: string, request: Request) => {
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
  const path = `${folder}/${randomUUID()}`
  const upload = await storage().upload(SANITATION_BUCKET, path, bytes, type)

  if (upload.error) return photoFail('Unable to upload the photo. Try again.', 500)

  return NextResponse.json({ path, type, size: bytes.byteLength })
}

/** A short-lived link to one photo, after the caller checked the person may see its record (1.0 photos: their bucket). */
export const sanitationPhotoRedirect = async (path: string, bucket: StorageBucket = SANITATION_BUCKET) => {
  const signed = await storage().createSignedUrl(bucket, path, 300)

  if (!signed.url) return photoFail('Photo not found.', 404)

  return NextResponse.redirect(signed.url)
}
