import { NextResponse } from 'next/server'

import { uploadInspectionPhoto } from '@/lib/forgeInspectionPhotos'

/** Adds one photo to a checklist item of an inspection the person can answer (docs/INSPECTION_ITEM_PHOTOS.md). */
export async function POST(request: Request) {
  const saved = await uploadInspectionPhoto(request)

  return 'error' in saved ? NextResponse.json({ error: saved.error }, { status: saved.status }) : NextResponse.json(saved)
}
