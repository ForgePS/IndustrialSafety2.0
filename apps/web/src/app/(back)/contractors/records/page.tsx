import type { Metadata } from 'next'

import { contractorTabs } from '@/components/contractors/tabs'
import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { contractorRights } from '@/lib/forgeContractors'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Contractor records from Forge 1.0' }

/** Port slice 45: 1.0's records for this module, to read. */
const ContractorRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('contractor_safety.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('contractors', organizationId, context.user.id, context.access)
  const rights = await contractorRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module='contractors'
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<EmergencyTabs tabs={contractorTabs({ canSignIn: Boolean(rights.signIn), canSettings: rights.settings })} current='records' label='Contractor Safety' />}
    />
  )
}

export default ContractorRecordsPage
