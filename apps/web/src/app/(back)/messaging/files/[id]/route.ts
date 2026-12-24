import { NextResponse } from 'next/server'

import { conversationSession } from '@/lib/forgeMessagingAccess'
import { opensInline } from '@/lib/forgeMessagingRules'
import { loadAttachment, threadAccess } from '@/lib/forgeMessagingServer'
import { storage } from '@/lib/platform/storage'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }
const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404, headers })

/**
 * Port slice 26: opens one file through a link that works for 60 seconds, after checking that the person is in its
 * conversation now. A removed message's files can't be opened, and a file that hasn't been sent yet only by the person
 * who uploaded it. Images and PDFs open in the browser; everything else downloads.
 * A file copied from 1.0 (port slice 42) is read where 1.0 stored it.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const who = await conversationSession()
    const file = who ? await loadAttachment(who.organizationId, (await params).id) : null

    if (!who || !file || !(await threadAccess(who.organizationId, who.userId, file.thread_id))) return notFound()
    if (file.removed || (!file.message_id && file.uploaded_by !== who.userId)) return notFound()
    const signed = await storage().createSignedUrl(file.storage_bucket, file.storage_path, 60, opensInline(file.mime_type) ? {} : { downloadAs: file.file_name })

    return signed.url ? NextResponse.redirect(signed.url, { headers }) : notFound()
  } catch (failure) {
    console.error('[messaging] opening a file', (failure as Error).message)

    return NextResponse.json({ error: 'Unable to open the file.' }, { status: 500, headers })
  }
}
