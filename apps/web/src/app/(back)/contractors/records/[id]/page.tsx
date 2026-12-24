import type { Metadata } from 'next'

import { contractorTabs } from '@/components/contractors/tabs'
import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { contractorRights } from '@/lib/forgeContractors'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Contractor record from Forge 1.0' }

/** Port slice 45: one 1.0 record, as it was. */
const ContractorRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('contractor_safety.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('contractors', organizationId, context.user.id, context.access)
  const rights = await contractorRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module='contractors'
      organizationId={organizationId}
      grant={grant}
      id={(await params).id}
      tabs={<EmergencyTabs tabs={contractorTabs({ canSignIn: Boolean(rights.signIn), canSettings: rights.settings })} current='records' label='Contractor Safety' />}
    />
  )
}

export default ContractorRecordPage
