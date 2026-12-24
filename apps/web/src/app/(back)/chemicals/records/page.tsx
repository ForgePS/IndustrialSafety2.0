import type { Metadata } from 'next'

import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { chemicalRights } from '@/lib/forgeChemicalAccess'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Chemical records from Forge 1.0' }

/** Port slice 45: 1.0's records for this module, to read. */
const ChemicalRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('chemicals', organizationId, context.user.id, context.access)
  const rights = await chemicalRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module='chemicals'
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<ChemicalTabs active='records' canManage={Boolean(rights.manage)} canMonitor={Boolean(rights.approve || rights.manage)} />}
    />
  )
}

export default ChemicalRecordsPage
