import type { Metadata } from 'next'

import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { MfgTabs } from '@/components/manufacturing/MfgBadges'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { companyWide, mfgRights } from '@/lib/forgeManufacturingAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Manufacturing record from Forge 1.0' }

/** Port slice 45: one 1.0 record, as it was. */
const ManufacturingRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('manufacturing.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('manufacturing', organizationId, context.user.id, context.access)
  const rights = await mfgRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module='manufacturing'
      organizationId={organizationId}
      grant={grant}
      id={(await params).id}
      tabs={<MfgTabs active='records' canManage={companyWide(rights.manage)} />}
    />
  )
}

export default ManufacturingRecordPage
