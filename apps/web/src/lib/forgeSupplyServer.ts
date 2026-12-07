import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { companyWide, SUPPLY_KEYS, supplyRights, viewGrant } from '@/lib/forgeSupplyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

/**
 * Port slice 28: the signed-in person and their Safety Supplies rights, for server actions and route handlers, or null
 * without any supplies permission.
 */
export const supplySession = async () => {
  for (const key of Object.values(SUPPLY_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return {
      organizationId,
      userId,
      organizationName: context.activeOrganization.name as string,
      rights: await supplyRights(organizationId, userId, context.access)
    }
  }

  return null
}

export type SupplySession = NonNullable<Awaited<ReturnType<typeof supplySession>>>

/**
 * For the Safety Supplies pages: the signed-in person (supplies.view, which every role with a supplies permission has),
 * their rights per location and the widest grant for lists. Redirects without it. The catalog and the settings are
 * company-wide, so only company-wide managers change them.
 */
export const supplyPage = async () => {
  const context = await requireTenantPermission('supplies.view')
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string
  const rights = await supplyRights(organizationId, userId, context.access)

  return {
    organizationId,
    userId,
    rights,
    grant: viewGrant(rights),
    canCatalog: companyWide(rights.manage),
    organizationName: context.activeOrganization.name as string
  }
}

export type SupplyPage = Awaited<ReturnType<typeof supplyPage>>
