import { cookies } from 'next/headers'
import { createServiceRoleClient } from '@repo/supabase/server'
import { currentUser } from '@/lib/platform/identity'
import { getCookieSupportSession, type SupportSession } from '@/lib/forgeSupportAccess'

export const ACTIVE_ORGANIZATION_COOKIE = 'forge-active-organization'

export type TenantContextOrganization = {
  id: string
  name: string
  slug: string
  membershipRole: string
}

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

  const supabase = createServiceRoleClient() as any
  const { data: memberships } = await supabase
    .from('organization_memberships')
    .select('organization_id, role, is_active, organizations(id, name, slug, status)')
    .eq('user_id', user.id)
    .eq('is_active', true)

  const organizations: TenantContextOrganization[] = (memberships || [])
    .filter((membership: any) => membership.organizations && membership.organizations.status === 'active')
    .map((membership: any) => ({
      id: membership.organizations.id,
      name: membership.organizations.name,
      slug: membership.organizations.slug,
      membershipRole: membership.role
    }))
    .sort((a: TenantContextOrganization, b: TenantContextOrganization) => a.name.localeCompare(b.name))

  const cookieStore = await cookies()
  const requestedId = cookieStore.get(ACTIVE_ORGANIZATION_COOKIE)?.value
  const activeOrganization =
    organizations.find(organization => organization.id === requestedId) ||
    organizations[0] ||
    null

  return {
    user,
    organizations,
    activeOrganization,
    supportSession: null as SupportSession | null
  }
}
