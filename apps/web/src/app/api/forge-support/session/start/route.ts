import { getForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { SupportAccessError, supportRpc } from '@/lib/forgeSupportAccess'
import { isSupportStaffRole } from '@/lib/forgeSupportAccessRules'
import { clientAddress, redirectTo, sameOrigin, setSessionCookie } from '@/lib/forgeSupportHttp'
import { currentUser } from '@/lib/platform/identity'

export const dynamic = 'force-dynamic'

const CONSOLE = '/admin/creator/support-access'
const UUID = /^[0-9a-f-]{36}$/i

/**
 * Opens a read-only support session (form POST from the staff console) and moves this browser into the company.
 * The database function checks the staff role, the company's live grant and the view-as member again.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return redirectTo(request, CONSOLE)

  const user = await currentUser()

  if (!user) return redirectTo(request, '/auth/login')
  if (!isSupportStaffRole(await getForgePlatformRole(user.id))) return redirectTo(request, '/not-authorized')

  const form = await request.formData().catch(() => null)
  const organizationId = String(form?.get('organizationId') || '')
  const viewAs = String(form?.get('viewAsUserId') || '')

  if (!UUID.test(organizationId) || (viewAs && !UUID.test(viewAs))) return redirectTo(request, CONSOLE)

  try {
    const session = await supportRpc<any>('forge_support_access_start_session', {
      p_org: organizationId,
      p_staff: user.id,
      p_view_as: viewAs || null,
      p_ip: clientAddress(request),
      p_user_agent: request.headers.get('user-agent')
    })

    return setSessionCookie(redirectTo(request, '/dashboard'), session.id, session.expires_at)
  } catch (error) {
    const message = error instanceof SupportAccessError ? error.message : 'The session could not be started.'

    return redirectTo(request, `${CONSOLE}?error=${encodeURIComponent(message)}`)
  }
}
