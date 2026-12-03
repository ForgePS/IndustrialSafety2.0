import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { companyWide, viewGrant, WAREHOUSE_KEYS, warehouseRights } from '@/lib/forgeWarehouseAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

/**
 * Port slice 24: the signed-in person and their warehouse rights, for server actions and route handlers, or null
 * without any warehouse permission.
 */
export const warehouseSession = async () => {
  for (const key of Object.values(WAREHOUSE_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, organizationName: context.activeOrganization.name as string, rights: await warehouseRights(organizationId, userId, context.access) }
  }

  return null
}

export type WarehouseSession = NonNullable<Awaited<ReturnType<typeof warehouseSession>>>

/**
 * For the warehouse pages: the signed-in person (warehouse.view, which every role with a warehouse permission has),
 * their rights per location, the widest grant for lists and whether they may make QR codes. Redirects without it.
 */
export const warehousePage = async () => {
  const context = await requireTenantPermission('warehouse.view')
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string
  const rights = await warehouseRights(organizationId, userId, context.access)
  const can = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)

  return { organizationId, userId, rights, grant: viewGrant(rights), canCreateQr: can('qr_management.create'), canSettings: companyWide(rights.manage), organizationName: context.activeOrganization.name as string }
}

export type WarehousePage = Awaited<ReturnType<typeof warehousePage>>
