import type { Metadata } from 'next'

import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import { PLAN_TABS } from '@/components/emergency/tabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Emergency response records from Forge 1.0' }

/** Port slice 45: 1.0's records for this module, to read. */
const EmergencyResponseRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('emergency_management.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('emergency_response', organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module='emergency_response'
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<EmergencyTabs tabs={PLAN_TABS} current='records' label='Emergency plans' />}
    />
  )
}

export default EmergencyResponseRecordsPage
