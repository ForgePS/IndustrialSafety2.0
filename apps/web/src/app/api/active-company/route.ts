import { answer } from '@/lib/forgeFieldRequest'
import { getTenantContext } from '@/lib/forgeTenantContext'

export const dynamic = 'force-dynamic'

/** Which company is open for this browser, worked out as every page and save does. See components/layout/useCompanySwitch.tsx. */
export async function GET() {
  const { user, activeOrganization } = await getTenantContext()

  if (!user) return answer({ code: 'signed_out' }, 401)

  return answer({ id: activeOrganization?.id || null, name: activeOrganization?.name || null })
}
