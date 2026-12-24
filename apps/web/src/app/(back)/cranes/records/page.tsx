import type { Metadata } from 'next'

import CraneTabs from '@/components/cranes/CraneTabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { craneRights } from '@/lib/forgeCraneAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane records from Forge 1.0' }

/** Port slice 44: 1.0's records for this module, to read. */
const CraneRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList module='cranes' organizationId={organizationId} grant={rights.view} searchParams={await searchParams} tabs={<CraneTabs active='records' canManage={Boolean(rights.manage)} />} />
  )
}

export default CraneRecordsPage
