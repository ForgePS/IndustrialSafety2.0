import type { Metadata } from 'next'

import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import { environmentalTabs } from '@/components/environmental/fields'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Environmental records from Forge 1.0' }

/** Port slice 45: 1.0's records for this module, to read. */
const EnvironmentalRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('environmental.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('environmental', organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module='environmental'
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<EmergencyTabs tabs={environmentalTabs} current='records' label='Environmental Safety' />}
    />
  )
}

export default EnvironmentalRecordsPage
