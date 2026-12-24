import type { Metadata } from 'next'

import CraneTabs from '@/components/cranes/CraneTabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { craneRights } from '@/lib/forgeCraneAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane record from Forge 1.0' }

/** Port slice 44: one 1.0 record, as it was. */
const CraneRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  return <LegacyRecordView module='cranes' organizationId={organizationId} grant={rights.view} id={(await params).id} tabs={<CraneTabs active='records' canManage={Boolean(rights.manage)} />} />
}

export default CraneRecordPage
