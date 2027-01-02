import { NextResponse } from 'next/server'

import { readPhotoUpload, storeItemPhoto } from '@/lib/forgeInspectionPhotos'

import { scanInspectionForPhotos } from './context'

/**
 * Adds one photo to a checklist item of an employee's scan inspection (docs/INSPECTION_ITEM_PHOTOS.md). The QR, the
 * employee and their unfinished inspection are checked again from the token; the photo keeps the employee's name.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const found = await scanInspectionForPhotos(token, new URL(request.url).searchParams.get('inspection'))

  if ('error' in found) return NextResponse.json({ error: found.error }, { status: found.status })

  const read = await readPhotoUpload(request)
  const saved = 'error' in read ? read : await storeItemPhoto({ inspection: found.inspection, itemId: read.itemId, file: read.file, uploader: { name: found.name } })

  return 'error' in saved ? NextResponse.json({ error: saved.error }, { status: saved.status }) : NextResponse.json(saved)
}
