import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'

import { SupportAccessError, supportRpc } from '@/lib/forgeSupportAccess'
import { SUPPORT_SESSION_COOKIE, supportPageLabel } from '@/lib/forgeSupportAccessRules'
import { clearSessionCookie, sameOrigin } from '@/lib/forgeSupportHttp'
import { currentUser } from '@/lib/platform/identity'

export const dynamic = 'force-dynamic'

/** The support banner reports each page a session opens, for the company's support log. */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Not allowed.' }, { status: 403 })

  const user = await currentUser()
  const sessionId = (await cookies()).get(SUPPORT_SESSION_COOKIE)?.value || ''

  if (!user || !/^[0-9a-f-]{36}$/i.test(sessionId)) return NextResponse.json({ error: 'No support session.' }, { status: 409 })

  const body = await request.json().catch(() => ({}))

  try {
    await supportRpc('forge_support_access_log_view', {
      p_session: sessionId,
      p_staff: user.id,
      p_page: supportPageLabel(String(body?.page || ''))
    })

    return NextResponse.json({ ok: true })
  } catch (error) {
    // The session ended (revoked, expired or replaced): drop the cookie so writes elsewhere work again.
    if (error instanceof SupportAccessError) return clearSessionCookie(NextResponse.json({ ended: true }, { status: 409 }))

    return NextResponse.json({ error: 'Not logged.' }, { status: 500 })
  }
}
