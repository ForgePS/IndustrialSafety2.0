import { NextResponse } from 'next/server'

import { canOpenFile, HR_BUCKET, type HrFile, hrSession, one } from '@/lib/forgeHr'
import { RESTRICTED_CATEGORIES } from '@/lib/forgeHrRules'
import { storage } from '@/lib/platform/storage'

export const dynamic = 'force-dynamic'

/** Slice 49: opens one HR file through a short-lived link, after checking the viewer may see it. Private kinds are audited. */
export const GET = async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await hrSession()
  const { id } = await params

  const file = session
    ? await one<HrFile & { archived_at: string | null }>('forge_hr_files', session.organizationId, id)
    : null

  if (!session || !file || file.archived_at || !(await canOpenFile(session, file)))
    return NextResponse.json({ error: 'File not found.' }, { status: 404 })
  if (RESTRICTED_CATEGORIES.includes(file.category) || file.case_id)
    await session.audit('file.opened', 'hr_file', file.id, { category: file.category })
  const signed = await storage().createSignedUrl(HR_BUCKET, file.storage_path, 120)

  return signed.url
    ? NextResponse.redirect(signed.url)
    : NextResponse.json({ error: 'File not found.' }, { status: 404 })
}
