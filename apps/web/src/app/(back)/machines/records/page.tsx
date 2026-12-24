import type { Metadata } from 'next'

import MachineTabs from '@/components/machines/MachineTabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { machineRights } from '@/lib/forgeMachineAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine records from Forge 1.0' }

/** Port slice 44: 1.0's records for this module, to read. */
const MachineRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList module='machines' organizationId={organizationId} grant={rights.view} searchParams={await searchParams} tabs={<MachineTabs active='records' canManage={Boolean(rights.manage)} />} />
  )
}

export default MachineRecordsPage
