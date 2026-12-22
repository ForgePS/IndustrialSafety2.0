import { fieldSession } from '@/lib/forgeField'
import { loadOfflineData } from '@/lib/forgeFieldOfflineData'
import { answer } from '@/lib/forgeFieldRequest'

export const dynamic = 'force-dynamic'

/** Field slice F7a: what the person may read offline, for their own store on this phone. Never cached on the way. */
export async function GET() {
  const session = await fieldSession()

  if (!session) return answer({ code: 'signed_out' }, 401)
  if (!session.allowed) return answer({ code: 'no_access' }, 403)

  return answer(await loadOfflineData(session))
}
