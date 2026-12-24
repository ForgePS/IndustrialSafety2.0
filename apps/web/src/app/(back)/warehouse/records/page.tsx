import type { Metadata } from 'next'

import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import { companyWide, warehouseRights } from '@/lib/forgeWarehouseAccess'

export const metadata: Metadata = { title: 'Warehouse records from Forge 1.0' }

/** Port slice 45: 1.0's records for this module, to read. */
const WarehouseRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('warehouse.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('warehouse', organizationId, context.user.id, context.access)
  const rights = await warehouseRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module='warehouse'
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<WarehouseTabs active='records' canManage={companyWide(rights.manage)} />}
    />
  )
}

export default WarehouseRecordsPage
