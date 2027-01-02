import { NextResponse } from 'next/server'

import { removeInspectionPhoto, viewInspectionPhoto } from '@/lib/forgeInspectionPhotos'
import { getTenantContext } from '@/lib/forgeTenantContext'

/** A checklist item's photo: shown to whoever can see the inspection (or the ?action= opened from it), and removed. */

type Params = { params: Promise<{ photoId: string }> }

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

export async function GET(request: Request, { params }: Params) {
  const { photoId } = await params
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return fail('Sign in required.', 401)

  const photo = await viewInspectionPhoto(context.activeOrganization.id, photoId, new URL(request.url).searchParams.get('action'))

  if ('error' in photo) return fail(photo.error, photo.status)

  const { url } = photo

  return NextResponse.redirect(url)
}

export async function DELETE(_request: Request, { params }: Params) {
  const { photoId } = await params
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return fail('Sign in required.', 401)

  const removed = await removeInspectionPhoto(context.activeOrganization.id, photoId)

  return 'error' in removed ? fail(removed.error, removed.status) : NextResponse.json(removed)
}
