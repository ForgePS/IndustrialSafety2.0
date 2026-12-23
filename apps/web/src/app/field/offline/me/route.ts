import { answer } from '@/lib/forgeFieldRequest'
import { fieldSession } from '@/lib/forgeField'

export const dynamic = 'force-dynamic'

/** Field slice F7a: who is signed in, for the phone to tell a sign-out from a lost connection. */
export async function GET() {
  const session = await fieldSession()

  if (!session) return answer({ code: 'signed_out' }, 401)
  if (!session.allowed) return answer({ code: 'no_access' }, 403)

  return answer({ organizationId: session.organizationId, userId: session.userId })
}
