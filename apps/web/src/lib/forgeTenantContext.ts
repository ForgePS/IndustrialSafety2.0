import { cookies } from 'next/headers'

import { currentUser } from '@/lib/platform/identity'
import { getCookieSupportSession, type SupportSession } from '@/lib/forgeSupportAccess'
import { ACTIVE_ORGANIZATION_COOKIE, loadTenantCompanies, pickOpenCompany, type TenantContextOrganization } from '@/lib/forgeTenantCompanies'

export { ACTIVE_ORGANIZATION_COOKIE, type TenantContextOrganization }

export const getTenantContext = async () => {
  const user = await currentUser()

  if (!user) {
    return {
      user: null,
      organizations: [] as TenantContextOrganization[],
      activeOrganization: null as TenantContextOrganization | null,
      supportSession: null as SupportSession | null
    }
  }

  // Forge Support: a live session named by this browser's cookie puts the person in that company only (read-only;
  // see lib/forgeSupportAccess.ts). Switching companies is a write, which the middleware refuses during a session.
  const supportSession = await getCookieSupportSession(user.id)

  if (supportSession) {
    const organization: TenantContextOrganization = {
      id: supportSession.organizationId,
      name: supportSession.organizationName,
      slug: supportSession.organizationSlug,
      membershipRole: 'support'
    }

    return {
      user,
      organizations: [organization],
      activeOrganization: organization,
      supportSession: supportSession as SupportSession | null
    }
  }

  // The middleware's company write guard uses these too, so both always mean the same company.
  const { organizations } = await loadTenantCompanies(user.id)
  const activeOrganization = pickOpenCompany(organizations, (await cookies()).get(ACTIVE_ORGANIZATION_COOKIE)?.value)

  return {
    user,
    organizations,
    activeOrganization,
    supportSession: null as SupportSession | null
  }
}
