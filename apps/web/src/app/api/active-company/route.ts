import { setActiveOrganization } from '@/app/(back)/actions/tenantContext'
import { answer, sameOrigin } from '@/lib/forgeFieldRequest'
import { getTenantContext } from '@/lib/forgeTenantContext'

export const dynamic = 'force-dynamic'

/** Which company is open for this browser, worked out as every page and save does. See components/layout/useCompanySwitch.tsx. */
export async function GET() {
  const { user, activeOrganization } = await getTenantContext()

  if (!user) return answer({ code: 'signed_out' }, 401)

  return answer({ id: activeOrganization?.id || null, name: activeOrganization?.name || null })
}

/** Changes the open company with the same check as the company box, for a page with a write waiting (CompanyGuard). */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return answer({ error: 'Invalid request origin.' }, 403)

  const input = await request.json().catch(() => null)
  const result = await setActiveOrganization(String(input?.id || ''))

  return 'error' in result ? answer({ error: result.error }, 403) : answer({ message: result.message })
}
