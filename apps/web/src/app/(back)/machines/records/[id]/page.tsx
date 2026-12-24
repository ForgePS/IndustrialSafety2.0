import type { Metadata } from 'next'

import MachineTabs from '@/components/machines/MachineTabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { machineRights } from '@/lib/forgeMachineAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine record from Forge 1.0' }

/** Port slice 44: one 1.0 record, as it was. */
const MachineRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)

  return <LegacyRecordView module='machines' organizationId={organizationId} grant={rights.view} id={(await params).id} tabs={<MachineTabs active='records' canManage={Boolean(rights.manage)} />} />
}

export default MachineRecordPage
