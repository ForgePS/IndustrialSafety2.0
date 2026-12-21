import { cookies } from 'next/headers'

import { supportRpc } from '@/lib/forgeSupportAccess'
import { SUPPORT_SESSION_COOKIE } from '@/lib/forgeSupportAccessRules'
import { clearSessionCookie, redirectTo, sameOrigin } from '@/lib/forgeSupportHttp'
import { currentUser } from '@/lib/platform/identity'

export const dynamic = 'force-dynamic'

/** Ends the session named by this browser's cookie (if it is still open) and always clears the cookie. */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return redirectTo(request, '/dashboard')

  const user = await currentUser()
  const sessionId = (await cookies()).get(SUPPORT_SESSION_COOKIE)?.value || ''

  if (user && /^[0-9a-f-]{36}$/i.test(sessionId)) {
    try {
      await supportRpc('forge_support_access_end_session', { p_session: sessionId, p_staff: user.id })
    } catch (error) {
      console.error('[support-access] end session', error)
    }
  }

  return clearSessionCookie(redirectTo(request, '/admin/creator/support-access'))
}
