import { NextResponse } from 'next/server'

import { conversationSession } from '@/lib/forgeMessagingAccess'
import { loadThread } from '@/lib/forgeMessagingServer'

export const dynamic = 'force-dynamic'

/**
 * Port slice 26: messages for an open conversation. ?after=<seq>&from=<seq> is the poll: newer messages, plus the
 * removed ones the page may still be showing. ?before=<seq> loads earlier ones. Membership is checked every time, in the
 * same snapshot as the read; anyone else gets a 404, which stops the page's polling.
 */

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const query = new URL(request.url).searchParams

  // Below 1: history from 1.0 that came before a conversation started in 2.0 (port slice 42).
  const seq = (key: string) => {
    const value = query.get(key)

    return value !== null && /^-?\d{1,15}$/.test(value) ? Number(value) : undefined
  }

  try {
    const who = await conversationSession()
    const view = who ? await loadThread(who.organizationId, who.userId, (await params).id, { after: seq('after'), before: seq('before'), from: seq('from') }) : null

    if (!view) return NextResponse.json({ error: 'Not found.' }, { status: 404, headers })

    return NextResponse.json(view, { headers })
  } catch (failure) {
    console.error('[messaging] loading messages', (failure as Error).message)

    return NextResponse.json({ error: 'Unable to load messages.' }, { status: 500, headers })
  }
}
