import { createServiceRoleClient } from '@repo/supabase/server'

export const ACTIVE_ORGANIZATION_COOKIE = 'forge-active-organization'

export type TenantContextOrganization = {
  id: string
  name: string
  slug: string
  membershipRole: string
}

/** A person's active companies, by name. */
export const loadTenantCompanies = async (userId: string) => {
  const supabase = createServiceRoleClient() as any

  const { data: memberships, error } = await supabase
    .from('organization_memberships')
    .select('organization_id, role, is_active, organizations(id, name, slug, status)')
    .eq('user_id', userId)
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

  return { organizations, error }
}

/** The open company: the one the cookie names while the person is in it, otherwise their first. */
export const pickOpenCompany = (organizations: TenantContextOrganization[], requestedId?: string | null) =>
  organizations.find(organization => organization.id === requestedId) || organizations[0] || null
