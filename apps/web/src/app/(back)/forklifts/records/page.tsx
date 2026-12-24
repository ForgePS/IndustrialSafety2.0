import type { Metadata } from 'next'

import ForkliftTabs from '@/components/forklifts/ForkliftTabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { forkliftRights } from '@/lib/forgeForkliftAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Forklift records from Forge 1.0' }

/** Port slice 44: 1.0's records for this module, to read. */
const ForkliftRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('forklifts.view')
  const organizationId = context.activeOrganization.id
  const rights = await forkliftRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList module='forklifts' organizationId={organizationId} grant={rights.view} searchParams={await searchParams} tabs={<ForkliftTabs active='records' canManage={Boolean(rights.manage)} />} />
  )
}

export default ForkliftRecordsPage
