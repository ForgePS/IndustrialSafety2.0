import type { Metadata } from 'next'

import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import { companyWide, warehouseRights } from '@/lib/forgeWarehouseAccess'

export const metadata: Metadata = { title: 'Warehouse record from Forge 1.0' }

/** Port slice 45: one 1.0 record, as it was. */
const WarehouseRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('warehouse.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('warehouse', organizationId, context.user.id, context.access)
  const rights = await warehouseRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module='warehouse'
      organizationId={organizationId}
      grant={grant}
      id={(await params).id}
      tabs={<WarehouseTabs active='records' canManage={companyWide(rights.manage)} />}
    />
  )
}

export default WarehouseRecordPage
