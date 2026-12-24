import type { Metadata } from 'next'

import ForkliftTabs from '@/components/forklifts/ForkliftTabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { forkliftRights } from '@/lib/forgeForkliftAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Forklift record from Forge 1.0' }

/** Port slice 44: one 1.0 record, as it was. */
const ForkliftRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('forklifts.view')
  const organizationId = context.activeOrganization.id
  const rights = await forkliftRights(organizationId, context.user.id, context.access)

  return <LegacyRecordView module='forklifts' organizationId={organizationId} grant={rights.view} id={(await params).id} tabs={<ForkliftTabs active='records' canManage={Boolean(rights.manage)} />} />
}

export default ForkliftRecordPage
