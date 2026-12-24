import type { Metadata } from 'next'

import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { processSafetyTabs } from '@/components/process-safety/tabs'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Process safety records from Forge 1.0' }

/** Port slice 45: 1.0's records for this module, to read. */
const ProcessSafetyRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('process_safety.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('process_safety', organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module='process_safety'
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<EmergencyTabs tabs={processSafetyTabs} current='records' label='Process Safety' />}
    />
  )
}

export default ProcessSafetyRecordsPage
