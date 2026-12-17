import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { companyWide, SANITATION_KEYS, sanitationRights, viewGrant } from '@/lib/forgeSanitation'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

/**
 * Port slice 30a: the signed-in person and their Sanitation rights, for server actions and route handlers, or null
 * without any sanitation permission.
 */
export const sanitationSession = async () => {
  for (const key of Object.values(SANITATION_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return {
      organizationId,
      userId,
      userName: (context.user as any).user_metadata?.name || (context.user as any).email || '',
      organizationName: context.activeOrganization.name as string,
      rights: await sanitationRights(organizationId, userId, context.access)
    }
  }

  return null
}

export type SanitationSession = NonNullable<Awaited<ReturnType<typeof sanitationSession>>>

/**
 * For the Sanitation pages: the signed-in person (sanitation.view, which every role with a sanitation permission has),
 * their rights per location and the widest grant for lists. Redirects without it. Company checklists are company-wide,
 * so only company-wide managers change them.
 */
export const sanitationPage = async () => {
  const context = await requireTenantPermission('sanitation.view')
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string
  const rights = await sanitationRights(organizationId, userId, context.access)

  return {
    organizationId,
    userId,
    rights,
    grant: viewGrant(rights),
    canTemplates: companyWide(rights.manage),
    organizationName: context.activeOrganization.name as string
  }
}

export type SanitationPage = Awaited<ReturnType<typeof sanitationPage>>
