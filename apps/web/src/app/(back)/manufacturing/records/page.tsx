import type { Metadata } from 'next'

import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { MfgTabs } from '@/components/manufacturing/MfgBadges'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { companyWide, mfgRights } from '@/lib/forgeManufacturingAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Manufacturing records from Forge 1.0' }

/** Port slice 45: 1.0's records for this module, to read. */
const ManufacturingRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('manufacturing.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('manufacturing', organizationId, context.user.id, context.access)
  const rights = await mfgRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module='manufacturing'
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<MfgTabs active='records' canManage={companyWide(rights.manage)} />}
    />
  )
}

export default ManufacturingRecordsPage
